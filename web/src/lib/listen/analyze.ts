// What the Listen worker does with a clip: one pass over the spectrum
// (onsets, chroma), the single-note pitch track, then either the
// single-note notes or (chords, or Auto deciding it isn't one note at a
// time) the note model; and the tempo. The page does the rest (grid,
// chords, tab), quickly, as its controls move.

import { analyzeSpectrum } from './dsp';
import { mononess, segmentNotes, trackPitch } from './mono';
import { cleanPoly, decodeNotes } from './polynotes';
import { clickTempo, estimateTempo, tempoAt } from './tempo';
import type { Analysis, AnalyzeRequest } from './types';

/** Auto picks single notes when at least this much of the sounding audio is clearly one pitch. */
export const MONO_THRESHOLD = 0.62;

export interface PolyEngine {
  backend: string;
  infer(audio: Float32Array, progress: (p: number) => void): Promise<{ frames: Float32Array; onsets: Float32Array; nFrames: number }>;
}

export interface AnalyzeDeps {
  /** The note model, loaded on first need. */
  poly: () => Promise<PolyEngine>;
  progress?: (stage: string, p: number) => void;
}

export async function analyze(req: AnalyzeRequest, deps: AnalyzeDeps): Promise<Analysis> {
  const timings: Record<string, number> = {};
  const lap = (k: string, t0: number) => (timings[k] = Math.round(performance.now() - t0));
  const sr = req.sampleRate;
  const x = req.audio;
  let t = performance.now();
  deps.progress?.('Listening', 0.02);
  const spec = analyzeSpectrum(x, sr);
  lap('spectrum', t);
  t = performance.now();
  const track = trackPitch(x, sr, { minHz: req.minHz, maxHz: req.maxHz });
  const mono = mononess(track);
  lap('pitch', t);
  const mode = req.mode === 'auto' ? (mono >= MONO_THRESHOLD ? 'mono' : 'poly') : req.mode;
  let notes;
  let backend = '';
  if (mode === 'mono') {
    t = performance.now();
    notes = segmentNotes(track);
    lap('notes', t);
  } else {
    t = performance.now();
    deps.progress?.('Loading the note model', 0.05);
    const engine = await deps.poly();
    backend = engine.backend;
    lap('model', t);
    t = performance.now();
    const out = await engine.infer(x, (p) => deps.progress?.('Hearing the notes', 0.1 + 0.85 * p));
    lap('inference', t);
    t = performance.now();
    notes = cleanPoly(decodeNotes(out.frames, out.onsets, out.nFrames, { minHz: req.minHz, maxHz: req.maxHz }));
    lap('notes', t);
  }
  t = performance.now();
  let tempo = req.grid ? clickTempo(spec.flux, spec.fps, req.grid) : estimateTempo(spec.flux, spec.fps, { prior: req.bpmHint });
  // Too unsure: the draft's tempo, with the phase from the playing.
  if (!req.grid && req.bpmHint && tempo.confidence < 0.15) tempo = tempoAt(spec.flux, spec.fps, req.bpmHint, 'draft');
  lap('tempo', t);
  deps.progress?.('Done', 1);
  return {
    mode,
    mononess: mono,
    notes,
    duration: x.length / sr,
    tempo,
    onsets: spec.flux,
    fps: spec.fps,
    chroma: spec.chroma,
    chromaFps: spec.fps / spec.chromaStep,
    backend,
    timings,
  };
}
