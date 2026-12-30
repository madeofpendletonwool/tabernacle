// Test clips for the Listen evaluation, rendered with the app's own voices
// (lib/audio/synth.ts: Karplus–Strong guitar, bass, piano) plus a hummed
// voice (a sine-and-harmonics source through vowel formants, with vibrato
// and glides). Known notes in, audio out; the harness compares what Listen
// hears with what was played.

import { renderNote, type Timbre } from '../../audio/synth';
import type { HeardNote } from '../types';

export const SR = 22050;

export interface PlayedNote extends HeardNote {
  /** Slide into the next pitch over the last `slide` seconds (a few chromatic steps). */
  slideTo?: number;
  /** Bend up by this many semitones, starting `bendAt` seconds in, over 80 ms. */
  bend?: number;
  bendAt?: number;
  /** Palm-muted: choked after this long. */
  choke?: number;
}

/** A note's samples, stopped at `dur` with a short release (strings stop when the next note on them sounds). */
function voice(midi: number, timbre: Timbre, dur: number, cache: Map<string, Float32Array>): Float32Array {
  const k = `${timbre}:${midi}`;
  let full = cache.get(k);
  if (!full) {
    full = renderNote(SR, midi, timbre);
    cache.set(k, full);
  }
  const n = Math.min(full.length, Math.round((dur + 0.04) * SR));
  const out = full.slice(0, n);
  const rel = Math.min(n, Math.round(0.04 * SR));
  for (let i = 0; i < rel; i++) out[n - 1 - i] *= i / rel;
  return out;
}

/** Plays a buffer at a varying rate (pitch shift in semitones over time), for bends and slides. */
function warp(x: Float32Array, semis: (t: number) => number): Float32Array {
  const out = new Float32Array(x.length);
  let pos = 0;
  for (let i = 0; i < out.length; i++) {
    const a = Math.floor(pos);
    if (a + 1 >= x.length) break;
    const f = pos - a;
    out[i] = x[a] * (1 - f) + x[a + 1] * f;
    pos += 2 ** (semis(i / SR) / 12);
  }
  return out;
}

export function renderNotes(notes: PlayedNote[], timbre: Timbre, seconds: number, o: { drive?: number; noise?: number } = {}): Float32Array {
  const x = new Float32Array(Math.round(seconds * SR));
  const cache = new Map<string, Float32Array>();
  for (const n of notes) {
    let s = voice(n.midi, timbre, n.choke ?? n.d, cache);
    if (n.bend) {
      const at = n.bendAt ?? 0.1;
      s = warp(s, (t) => (t < at ? 0 : Math.min(1, (t - at) / 0.08) * n.bend!));
    }
    if (n.slideTo !== undefined) {
      const steps = n.slideTo - n.midi;
      const at = n.d - 0.07;
      s = warp(s, (t) => (t < at ? 0 : Math.round(Math.min(1, (t - at) / 0.07) * steps)));
    }
    if (n.choke) {
      const c = Math.round(n.choke * SR);
      for (let i = c; i < s.length; i++) s[i] *= Math.exp(-(i - c) / (0.012 * SR));
    }
    const a = Math.round(n.t * SR);
    for (let i = 0; i < s.length && a + i < x.length; i++) x[a + i] += s[i] * n.vel * 0.5;
  }
  if (o.drive) for (let i = 0; i < x.length; i++) x[i] = Math.tanh(x[i] * o.drive) / Math.tanh(o.drive);
  addNoise(x, o.noise ?? 0.0015);
  return normalize(x);
}

function addNoise(x: Float32Array, level: number) {
  let s = 12345;
  for (let i = 0; i < x.length; i++) {
    s = (s * 1103515245 + 12345) >>> 0;
    x[i] += ((s / 4294967296) * 2 - 1) * level;
  }
}

export function normalize(x: Float32Array, peak = 0.8): Float32Array {
  let m = 0;
  for (const v of x) m = Math.max(m, Math.abs(v));
  if (m > 0) for (let i = 0; i < x.length; i++) x[i] *= peak / m;
  return x;
}

/**
 * Humming: a glottal-ish source (harmonics falling off at 12 dB an octave)
 * through two vowel formants ("oo"/"mm": ~300 Hz and ~870 Hz), vibrato
 * (5.5 Hz, ±`vibrato` cents), notes joined by 60 ms glides, soft attacks.
 */
export function renderHum(notes: HeardNote[], seconds: number, vibrato = 30): Float32Array {
  const x = new Float32Array(Math.round(seconds * SR));
  const formants = [
    { f: 300, bw: 80, g: 1 },
    { f: 870, bw: 120, g: 0.35 },
  ];
  for (const [k, n] of notes.entries()) {
    const next = notes[k + 1];
    const legato = next && next.t - (n.t + n.d) < 0.02;
    const a = Math.round(n.t * SR);
    const len = Math.round((n.d + (legato ? 0.01 : 0)) * SR);
    const f0 = 440 * 2 ** ((n.midi - 69) / 12);
    const f1 = legato ? 440 * 2 ** ((next.midi - 69) / 12) : f0;
    let ph = 0;
    for (let i = 0; i < len && a + i < x.length; i++) {
      const t = i / SR;
      const glide = legato ? Math.max(0, (t - (n.d - 0.06)) / 0.06) : 0;
      let f = f0 * (f1 / f0) ** Math.min(1, glide);
      f *= 2 ** ((vibrato * Math.sin(2 * Math.PI * 5.5 * t) * Math.min(1, t / 0.25)) / 1200);
      ph += (2 * Math.PI * f) / SR;
      let v = 0;
      for (let h = 1; h * f < 4000; h++) {
        const hf = h * f;
        let amp = 1 / (h * h);
        let fg = 0;
        for (const fm of formants) fg += fm.g / (1 + ((hf - fm.f) / fm.bw) ** 2);
        amp *= 0.2 + fg;
        v += amp * Math.sin(h * ph);
      }
      const env = Math.min(1, t / 0.04) * Math.min(1, (len - i) / (0.03 * SR));
      x[a + i] += 0.3 * n.vel * env * v;
    }
  }
  addNoise(x, 0.002);
  return normalize(x);
}

/** A strummed chord: the strings a few ms apart (low to high going down, high to low going up), each ringing until the next strum. */
export function strum(shape: number[], t: number, until: number, vel: number, up: boolean, spread = 0.011): PlayedNote[] {
  const order = up ? [...shape].reverse().slice(0, Math.max(3, shape.length - 2)) : shape;
  return order.map((m, i) => ({ t: t + i * spread, d: until - t - i * spread, midi: m, vel: vel * (1 - i * 0.03) }));
}
