// The single-note path: the tuner's pitch detector (McLeod) run on every
// frame, then frames grouped into notes. Fast (a 20 s clip in well under a
// second) and good at what it's for: one note at a time, picked or hummed.
//
// Grouping: a frame is voiced when it's loud enough (within 45 dB of the
// loudest) and periodic (clarity ≥ 0.7). A note runs while the pitch stays
// within ~60 cents of where it settled; it ends on silence, on a new attack
// (the level jumps), or when the pitch moves to another note and stays
// there for a few frames (a slide or hammer-on: the passing frames of a
// slide are too short to count as notes). A note's pitch is the median of
// its frames after the attack, so vibrato and a hummed wobble don't split it.

import { PitchDetector } from '../tuner/pitch';
import type { HeardNote } from './types';

export interface PitchTrack {
  fps: number;
  hop: number;
  /** Fractional MIDI note per frame, NaN when unvoiced. */
  midi: Float32Array;
  clarity: Float32Array;
  /** dB per frame (RMS, full scale = 0 dB). */
  db: Float32Array;
}

export interface TrackOptions {
  size?: number;
  hop?: number;
  minHz?: number;
  maxHz?: number;
}

export function trackPitch(x: Float32Array, sr: number, o: TrackOptions = {}): PitchTrack {
  const size = o.size ?? 2048;
  const hop = o.hop ?? 256;
  const det = new PitchDetector(size, sr, { minFreq: o.minHz ?? 60, maxFreq: o.maxHz ?? 1500, minClarity: 0, minRms: 1e-4, k: 0.86 });
  const frames = Math.max(1, Math.floor(x.length / hop));
  const midi = new Float32Array(frames).fill(NaN);
  const clarity = new Float32Array(frames);
  const db = new Float32Array(frames).fill(-100);
  const buf = new Float32Array(size);
  // The level over a short window (512 samples, ~23 ms), so attacks show as jumps.
  const lw = Math.min(size, 512);
  for (let f = 0; f < frames; f++) {
    const start = f * hop - (size >> 1);
    let e = 0;
    for (let i = 0; i < size; i++) {
      const j = start + i;
      const v = j >= 0 && j < x.length ? x[j] : 0;
      buf[i] = v;
      if (i >= (size - lw) >> 1 && i < (size + lw) >> 1) e += v * v;
    }
    const r = Math.sqrt(e / lw);
    db[f] = r > 0 ? 20 * Math.log10(r) : -100;
    const p = det.detect(buf);
    if (p) {
      clarity[f] = p.clarity;
      midi[f] = 69 + 12 * Math.log2(p.freq / 440);
    }
  }
  return { fps: sr / hop, hop, midi, clarity, db };
}

/** How much of the sounding part is clearly one pitch at a time (0..1). */
export function mononess(t: PitchTrack): number {
  const floor = Math.max(...t.db) - 35;
  let loud = 0;
  let clear = 0;
  for (let i = 0; i < t.db.length; i++) {
    if (t.db[i] < floor) continue;
    loud++;
    if (t.clarity[i] >= 0.9 && !Number.isNaN(t.midi[i])) clear++;
  }
  return loud ? clear / loud : 0;
}

export interface SegmentOptions {
  /** Shortest note kept, seconds. */
  minDur?: number;
  /** Clarity a frame needs to count as a pitch. */
  minClarity?: number;
  /** Below the loudest frame by more than this (dB) is silence. */
  range?: number;
}

function median(v: number[]): number {
  const s = v.filter((x) => !Number.isNaN(x)).sort((a, b) => a - b);
  if (!s.length) return NaN;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function segmentNotes(t: PitchTrack, o: SegmentOptions = {}): HeardNote[] {
  const minDur = o.minDur ?? 0.06;
  const minClarity = o.minClarity ?? 0.7;
  const n = t.midi.length;
  const peak = Math.max(-100, ...t.db);
  const floor = Math.max(-70, peak - (o.range ?? 45));
  // Voiced pitch per frame, median-smoothed over 5 frames.
  const raw = new Float32Array(n).fill(NaN);
  for (let i = 0; i < n; i++) if (t.db[i] >= floor && t.clarity[i] >= minClarity) raw[i] = t.midi[i];
  const m = new Float32Array(n).fill(NaN);
  for (let i = 0; i < n; i++) {
    if (Number.isNaN(raw[i])) continue;
    const w: number[] = [];
    for (let k = -2; k <= 2; k++) if (i + k >= 0 && i + k < n) w.push(raw[i + k]);
    m[i] = median(w);
  }
  // Attacks: the level jumps by 6 dB or more over the last few frames.
  const attack = new Uint8Array(n);
  for (let i = 3; i < n; i++) {
    const lo = Math.min(t.db[i - 1], t.db[i - 2], t.db[i - 3]);
    if (t.db[i] - lo >= 6 && t.db[i] >= floor && !(attack[i - 1] || attack[i - 2])) attack[i] = 1;
  }
  const notes: HeardNote[] = [];
  const minFrames = Math.max(2, Math.round(minDur * t.fps));
  let start = -1;
  let ref = NaN;
  let off = 0; // frames in a row away from ref
  let gap = 0;
  let struck = true; // the note being read began with an attack (not a slide into it)
  const fresh = new Set<HeardNote>();
  const close = (end: number) => {
    if (start < 0) return;
    const len = end - start;
    if (len >= minFrames) {
      const body: number[] = [];
      for (let i = start + Math.min(2, len >> 2); i < end; i++) body.push(m[i]);
      const p = median(body);
      if (!Number.isNaN(p)) {
        // Back to where it really began: a soft start or a glide in is heard
        // (pitch near, sounding) before the detector is sure of it.
        const prevEnd = notes.length ? Math.round((notes[notes.length - 1].t + notes[notes.length - 1].d) * t.fps) : 0;
        let s0 = start;
        while (s0 > prevEnd && start - s0 < 6 && t.db[s0 - 1] >= floor && Math.abs(t.midi[s0 - 1] - p) < 0.75) s0--;
        if (s0 < start) {
          start = s0;
        }
        const len = end - start;
        let top = -100;
        for (let i = start; i < end; i++) top = Math.max(top, t.db[i]);
        const note = { t: start / t.fps, d: len / t.fps, midi: Math.round(p), vel: Math.max(0.08, Math.min(1, (top + 50) / 44)) };
        notes.push(note);
        if (struck) fresh.add(note);
      }
    }
    start = -1;
    ref = NaN;
    off = 0;
  };
  for (let i = 0; i < n; i++) {
    const v = m[i];
    if (Number.isNaN(v)) {
      if (start >= 0 && ++gap >= 3) close(i - gap + 1);
      continue;
    }
    gap = 0;
    if (start < 0) {
      start = i;
      ref = v;
      struck = true;
      continue;
    }
    if (attack[i] && i - start >= 2) {
      close(i);
      start = i;
      ref = v;
      struck = true;
      continue;
    }
    if (i - start < 3) ref = median([ref, v]); // settling after the attack
    if (Math.abs(v - ref) > 0.6) {
      if (++off >= 3) {
        // It moved to another note (a slide, hammer-on, or a bend held).
        close(i - off + 1);
        start = i - off + 1;
        ref = v;
        struck = false;
      }
    } else off = 0;
  }
  close(n - gap);
  return mergeNotes(notes, 0.05, (x) => fresh.has(x));
}

/** Joins a note to the next when they're the same pitch and almost touch (a flicker in the middle of one note). */
export function mergeNotes(ns: HeardNote[], gap: number, struck: (n: HeardNote) => boolean = () => false): HeardNote[] {
  const out: HeardNote[] = [];
  for (const n of [...ns].sort((a, b) => a.t - b.t)) {
    const last = out[out.length - 1];
    if (last && last.midi === n.midi && !struck(n) && n.t - (last.t + last.d) <= gap) {
      last.d = n.t + n.d - last.t;
      continue;
    }
    out.push({ ...n });
  }
  return out;
}
