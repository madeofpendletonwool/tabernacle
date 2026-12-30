// The chord path: Spotify's Basic Pitch model (Apache-2.0) run with
// TensorFlow.js in the Listen worker. Loaded only when needed, the first
// time a recording with chords is heard (the model is ~900 KB, served from
// our own origin; the service worker keeps it). Inference is a port of the
// package's `BasicPitch.evaluateModel` (Copyright 2022 Spotify AB,
// Apache-2.0): the audio is cut into 2 s windows that overlap by 30
// frames, the model gives note/onset probabilities per window, the
// overlaps are trimmed and the windows joined.
//
// Backends, in order: WebAssembly with SIMD (measured in Chrome on an M1
// Pro: 2.4 s for a 22 s clip the first time, 2.1 s after, no warm-up
// surprises), then WebGL on an OffscreenCanvas (0.8 s once warm, but its
// first-ever shader compile was once 40 s), then plain JS. Whichever
// starts is used; `prefer` puts one first.

import * as tf from '@tensorflow/tfjs-core';
import { loadGraphModel, type GraphModel } from '@tensorflow/tfjs-converter';
import { BP_HOP, BP_KEYS, BP_SAMPLE_RATE } from './polynotes';

const WINDOW_SAMPLES = BP_SAMPLE_RATE * 2 - BP_HOP; // 43,844
const OVERLAP_FRAMES = 30;
const HALF_OVERLAP = OVERLAP_FRAMES / 2;
const OVERLAP_SAMPLES = OVERLAP_FRAMES * BP_HOP;
const HOP_SAMPLES = WINDOW_SAMPLES - OVERLAP_SAMPLES;

export type Backend = 'webgl' | 'wasm' | 'cpu';

export interface ModelUrls {
  model: string;
  /** The tfjs WebAssembly binaries (plain and SIMD), by file name. */
  wasm: Record<string, string>;
}

let model: GraphModel | null = null;
let backend: Backend | null = null;

async function tryBackend(b: Backend, urls: ModelUrls): Promise<boolean> {
  try {
    if (b === 'webgl') {
      if (typeof OffscreenCanvas === 'undefined') return false;
      const probe = new OffscreenCanvas(1, 1).getContext('webgl2');
      if (!probe) return false;
      await import('@tensorflow/tfjs-backend-webgl');
    } else if (b === 'wasm') {
      if (typeof WebAssembly === 'undefined') return false;
      const w = await import('@tensorflow/tfjs-backend-wasm');
      // No threads: they need cross-origin isolation, which the app doesn't have.
      tf.env().set('WASM_HAS_MULTITHREAD_SUPPORT', false);
      // It wants a path for the threaded build too, though it won't load it.
      w.setWasmPaths({ 'tfjs-backend-wasm-threaded-simd.wasm': urls.wasm['tfjs-backend-wasm-simd.wasm'], ...urls.wasm });
    } else await import('@tensorflow/tfjs-backend-cpu');
    if (!(await tf.setBackend(b))) return false;
    await tf.ready();
    return true;
  } catch (e) {
    console.warn(`Listen: the ${b} backend did not start`, e);
    return false;
  }
}

/** Loads the model (once). `prefer` puts one backend first (tests, measuring). */
export async function loadPolyModel(urls: ModelUrls, prefer?: Backend): Promise<{ backend: Backend; ms: number }> {
  const t0 = performance.now();
  if (!model) {
    const all: Backend[] = ['wasm', 'webgl', 'cpu'];
    const order: Backend[] = prefer ? [prefer, ...all.filter((b) => b !== prefer)] : all;
    for (const b of order) {
      if (await tryBackend(b, urls)) {
        backend = b;
        break;
      }
    }
    if (!backend) throw new Error('no TensorFlow.js backend would start');
    model = await loadGraphModel(urls.model);
    // Warm up (compiles the WebGL shaders once, so the first clip isn't slower).
    tf.tidy(() => {
      const out = model!.execute(tf.zeros([1, WINDOW_SAMPLES, 1]), ['Identity_1', 'Identity_2']) as tf.Tensor[];
      return out;
    }).forEach((t) => t.dispose());
  }
  return { backend: backend!, ms: Math.round(performance.now() - t0) };
}

/** Loads the model from in-memory files (Node: the evaluation harness). */
export async function loadPolyModelFrom(json: { modelTopology: unknown; weightsManifest: { weights: unknown[] }[]; format?: string }, weights: ArrayBuffer, b: Backend, wasmDir?: string): Promise<Backend> {
  if (!model) {
    if (b === 'wasm') {
      const w = await import('@tensorflow/tfjs-backend-wasm');
      tf.env().set('WASM_HAS_MULTITHREAD_SUPPORT', false);
      if (wasmDir) w.setWasmPaths(wasmDir);
    } else if (b === 'cpu') await import('@tensorflow/tfjs-backend-cpu');
    await tf.setBackend(b);
    await tf.ready();
    backend = b;
    model = await loadGraphModel({
      load: async () => ({
        modelTopology: json.modelTopology as never,
        weightSpecs: json.weightsManifest[0].weights as never,
        weightData: weights,
        format: json.format,
      }),
    });
  }
  return backend!;
}

export interface PolyOutput {
  frames: Float32Array;
  onsets: Float32Array;
  nFrames: number;
}

/**
 * Note and onset probabilities for mono 22,050 Hz audio: nFrames × 88 each.
 * Windows go through a few at a time; progress(0..1) after each batch.
 */
export async function inferPoly(audio: Float32Array, progress?: (p: number) => void, batch = 4): Promise<PolyOutput> {
  if (!model) throw new Error('the note model is not loaded');
  const m = model;
  const nOut = Math.floor(audio.length * (Math.floor(BP_SAMPLE_RATE / BP_HOP) / BP_SAMPLE_RATE));
  // Padded with half an overlap of silence at the start (as the original), framed into windows.
  const padded = new Float32Array(OVERLAP_SAMPLES / 2 + audio.length);
  padded.set(audio, OVERLAP_SAMPLES / 2);
  const nWin = Math.max(1, Math.ceil(Math.max(0, padded.length - WINDOW_SAMPLES) / HOP_SAMPLES) + 1);
  const per = 172 - 2 * HALF_OVERLAP; // frames kept per window
  const frames = new Float32Array(nWin * per * BP_KEYS);
  const onsets = new Float32Array(nWin * per * BP_KEYS);
  for (let w0 = 0; w0 < nWin; w0 += batch) {
    const n = Math.min(batch, nWin - w0);
    const input = new Float32Array(n * WINDOW_SAMPLES);
    for (let j = 0; j < n; j++) {
      const s = (w0 + j) * HOP_SAMPLES;
      input.set(padded.subarray(s, Math.min(padded.length, s + WINDOW_SAMPLES)), j * WINDOW_SAMPLES);
    }
    const x = tf.tensor3d(input, [n, WINDOW_SAMPLES, 1]);
    const [fr, on] = m.execute(x, ['Identity_1', 'Identity_2']) as tf.Tensor3D[];
    const [fd, od] = await Promise.all([fr.data(), on.data()]);
    x.dispose();
    fr.dispose();
    on.dispose();
    const rows = fr.shape[1];
    for (let j = 0; j < n; j++) {
      for (let r = HALF_OVERLAP; r < rows - HALF_OVERLAP; r++) {
        const src = (j * rows + r) * BP_KEYS;
        const dst = ((w0 + j) * per + (r - HALF_OVERLAP)) * BP_KEYS;
        frames.set(fd.subarray(src, src + BP_KEYS) as Float32Array, dst);
        onsets.set(od.subarray(src, src + BP_KEYS) as Float32Array, dst);
      }
    }
    progress?.(Math.min(1, (w0 + n) / nWin));
  }
  const nFrames = Math.min(nOut, nWin * per);
  return { frames: frames.subarray(0, nFrames * BP_KEYS), onsets: onsets.subarray(0, nFrames * BP_KEYS), nFrames };
}

export const polyBackend = () => backend;
