// Basic Pitch's note decoding: from the model's per-frame note and onset
// probabilities (88 keys, ~86 frames a second) to note events. A port of
// `outputToNotesPoly` and `noteFramesToTime` from @spotify/basic-pitch
// (Copyright 2022 Spotify AB, Apache-2.0), reworked over flat typed
// arrays (the original's nested arrays and whole-matrix scans per note are
// slow on a 20 s clip). Same rules:
//
//  - Onsets are the model's onsets, or (inferred) where a note's frame
//    probability jumps, whichever is higher.
//  - A note starts at a local peak of onset probability over the onset
//    threshold and lasts until its frame probability stays under the frame
//    threshold for `tolerance` frames. Its energy (and its neighbours') is
//    used up, so the same note isn't found twice.
//  - "Melodia trick": what's left that's still above the frame threshold
//    becomes notes too (sustained notes with a soft attack), grown both ways
//    from the strongest remaining frame.

import type { HeardNote } from './types';

export const BP_SAMPLE_RATE = 22050;
export const BP_HOP = 256;
export const BP_FPS = Math.floor(BP_SAMPLE_RATE / BP_HOP); // 86
export const BP_KEYS = 88;
export const BP_MIDI_OFFSET = 21;
const WINDOW_FRAMES = BP_FPS * 2;
const WINDOW_SAMPLES = BP_SAMPLE_RATE * 2 - BP_HOP;
const WINDOW_OFFSET = (BP_HOP / BP_SAMPLE_RATE) * (WINDOW_FRAMES - WINDOW_SAMPLES / BP_HOP) + 0.0018;

/** Seconds of a model frame (the model's windows overlap: a small correction per window). */
export const frameTime = (f: number) => (f * BP_HOP) / BP_SAMPLE_RATE - WINDOW_OFFSET * Math.floor(f / WINDOW_FRAMES);

export interface DecodeOptions {
  onsetThresh?: number;
  frameThresh?: number;
  /** Shortest note, frames. */
  minNoteLen?: number;
  inferOnsets?: boolean;
  minHz?: number;
  maxHz?: number;
  melodia?: boolean;
  tolerance?: number;
}

const hzToKey = (hz: number) => 12 * (Math.log2(hz) - Math.log2(440)) + 69 - BP_MIDI_OFFSET;

/**
 * frames/onsets: nFrames × 88 probabilities, row-major. Both are used as
 * scratch (constrained in place); pass copies to keep them.
 */
export function decodeNotes(frames: Float32Array, onsets: Float32Array, nFrames: number, o: DecodeOptions = {}): HeardNote[] {
  const K = BP_KEYS;
  const onsetThresh = o.onsetThresh ?? 0.5;
  const frameThresh = o.frameThresh ?? 0.3;
  const minLen = o.minNoteLen ?? 6;
  const tol = o.tolerance ?? 11;
  if (nFrames < 2) return [];
  const lo = o.minHz ? Math.max(0, Math.floor(hzToKey(o.minHz))) : 0;
  const hi = o.maxHz ? Math.min(K, Math.ceil(hzToKey(o.maxHz))) : K;
  for (let f = 0; f < nFrames; f++) {
    const r = f * K;
    for (let k = 0; k < lo; k++) frames[r + k] = onsets[r + k] = 0;
    for (let k = hi; k < K; k++) frames[r + k] = onsets[r + k] = 0;
  }

  // Inferred onsets: the smaller of the 1- and 2-frame rises in frame probability, scaled to the onsets' peak.
  let on = onsets;
  if (o.inferOnsets ?? true) {
    const diff = new Float32Array(nFrames * K);
    let dMax = 0;
    let oMax = 0;
    for (let i = 0; i < onsets.length; i++) if (onsets[i] > oMax) oMax = onsets[i];
    for (let f = 2; f < nFrames; f++) {
      for (let k = 0; k < K; k++) {
        const v = frames[f * K + k];
        const d1 = v - frames[(f - 1) * K + k];
        const d2 = v - frames[(f - 2) * K + k];
        const d = Math.max(0, Math.min(d1, d2));
        diff[f * K + k] = d;
        if (d > dMax) dMax = d;
      }
    }
    // The original pads with zeros before differencing: the first frames' rises count from silence.
    for (let f = 0; f < Math.min(2, nFrames); f++) for (let k = 0; k < K; k++) diff[f * K + k] = 0;
    on = new Float32Array(nFrames * K);
    const scale = dMax > 0 ? oMax / dMax : 0;
    for (let i = 0; i < on.length; i++) on[i] = Math.max(onsets[i], diff[i] * scale);
  }

  // Note starts: local maxima in time (per key) over the threshold, latest first (as the original).
  const starts: [number, number][] = [];
  for (let k = 0; k < K; k++) {
    for (let f = 0; f < nFrames; f++) {
      const v = on[f * K + k];
      if (v <= onsetThresh) continue;
      const prev = f > 0 ? on[(f - 1) * K + k] : -Infinity;
      const next = f < nFrames - 1 ? on[(f + 1) * K + k] : -Infinity;
      if (v > prev && v > next) starts.push([f, k]);
    }
  }
  starts.sort((a, b) => b[0] - a[0] || b[1] - a[1]);

  const energy = Float32Array.from(frames);
  const notes: { s: number; e: number; k: number; amp: number; on: number }[] = [];
  const clear = (f: number, k: number) => {
    energy[f * K + k] = 0;
    if (k < K - 1) energy[f * K + k + 1] = 0;
    if (k > 0) energy[f * K + k - 1] = 0;
  };
  const amp = (s: number, e: number, k: number) => {
    let sum = 0;
    for (let f = s; f < e; f++) sum += frames[f * K + k];
    return e > s ? sum / (e - s) : 0;
  };
  for (const [s, k] of starts) {
    if (s >= nFrames - 1) continue;
    let i = s + 1;
    let gap = 0;
    while (i < nFrames - 1 && gap < tol) {
      if (energy[i * K + k] < frameThresh) gap++;
      else gap = 0;
      i++;
    }
    i -= gap;
    if (i - s <= minLen) continue;
    for (let f = s; f < i; f++) clear(f, k);
    notes.push({ s, e: i, k, amp: amp(s, i, k), on: onsets[s * K + k] });
  }

  if (o.melodia ?? true) {
    // Repeatedly take the strongest frame left (a max-heap would be faster; a sorted list of candidates is plenty).
    const cand: number[] = [];
    for (let i = 0; i < energy.length; i++) if (energy[i] > frameThresh) cand.push(i);
    cand.sort((a, b) => energy[b] - energy[a]);
    for (const idx of cand) {
      if (energy[idx] <= frameThresh) continue; // used up by an earlier note
      const mid = Math.floor(idx / K);
      const k = idx % K;
      energy[idx] = 0;
      let i = mid + 1;
      let gap = 0;
      while (i < nFrames - 1 && gap < tol) {
        if (energy[i * K + k] < frameThresh) gap++;
        else gap = 0;
        clear(i, k);
        i++;
      }
      const end = i - 1 - gap;
      i = mid - 1;
      gap = 0;
      while (i > 0 && gap < tol) {
        if (energy[i * K + k] < frameThresh) gap++;
        else gap = 0;
        clear(i, k);
        i--;
      }
      const start = i + 1 + gap;
      if (end - start <= minLen) continue;
      notes.push({ s: start, e: end, k, amp: amp(start, end, k), on: 0 });
    }
  }

  return notes
    .map((n) => {
      const t = frameTime(n.s);
      return { t, d: frameTime(n.e) - t, midi: n.k + BP_MIDI_OFFSET, vel: Math.max(0.05, Math.min(1, n.amp)), onset: n.on };
    })
    .sort((a, b) => a.t - b.t || a.midi - b.midi);
}

/**
 * Tidies the model's notes:
 *  - a note that carries on one already sounding at the same pitch, without
 *    a clear attack of its own (the model's onset is weak), is the same note:
 *    a ringing string the model re-heard when another string was picked;
 *  - a quiet note an octave, an octave and a fifth, or two octaves above a
 *    louder one sounding then is that note's harmonic, not a note;
 *  - ghost notes far quieter than what starts with them, and blips, go.
 */
export function cleanPoly(ns: (HeardNote & { onset?: number })[], o: { minDur?: number; ghost?: number; weakOnset?: number } = {}): HeardNote[] {
  const minDur = o.minDur ?? 0.05;
  const ghost = o.ghost ?? 0.28;
  const weak = o.weakOnset ?? 0.5;
  const sorted = [...ns].sort((a, b) => a.t - b.t || a.midi - b.midi).map((n) => ({ ...n }));
  // Same pitch carrying on.
  const byPitch = new Map<number, (typeof sorted)[number]>();
  const joined: typeof sorted = [];
  for (const n of sorted) {
    const prev = byPitch.get(n.midi);
    if (prev && n.t <= prev.t + prev.d + 0.03 && (n.onset ?? 0) < weak && n.vel <= prev.vel * 1.25) {
      prev.d = Math.max(prev.d, n.t + n.d - prev.t);
      continue;
    }
    byPitch.set(n.midi, n);
    joined.push(n);
  }
  const out: HeardNote[] = [];
  for (const n of joined) {
    if (n.d < minDur) continue;
    const with_ = joined.filter((m) => m !== n && Math.abs(m.t - n.t) < 0.04);
    const loudest = Math.max(n.vel, ...with_.map((m) => m.vel));
    if (n.vel < loudest * ghost) continue;
    const harmonic = joined.some(
      (m) =>
        m !== n &&
        [12, 19, 24, 28].includes(n.midi - m.midi) &&
        m.t <= n.t + 0.04 &&
        m.t + m.d >= n.t &&
        // Struck with it (a strum's octave strings are real): only when far quieter.
        // Heard later, while it rings: a quiet upper partial the model picked out.
        (Math.abs(m.t - n.t) < 0.04 ? m.vel >= n.vel * 2 : m.vel >= n.vel * 1.25 && n.vel < 0.45),
    );
    if (harmonic) continue;
    out.push({ t: n.t, d: n.d, midi: n.midi, vel: n.vel });
  }
  return out;
}
