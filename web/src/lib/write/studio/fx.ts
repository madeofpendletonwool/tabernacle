// The effects' numbers: defaults, presets, and what each setting means to
// the audio graph (graph.ts builds the nodes). No audio here, so it can be
// tested, and live playback and the bounce read the same values.

import type { AmpModel, MixSettings, TrackFX, TrackKind } from '../types';

export type Eq = NonNullable<TrackFX['eq']>;
export type Comp = NonNullable<TrackFX['comp']>;
export type Amp = NonNullable<TrackFX['amp']>;
export type Delay = NonNullable<TrackFX['delay']>;
export type Reverb = NonNullable<TrackFX['reverb']>;

export const EQ: Eq = { on: true, low: 0, mid: 0, high: 0, freq: 1200, cut: 0 };
export const COMP: Comp = { on: true, thresh: -20, ratio: 3, makeup: 4 };
export const DELAY: Delay = { on: true, note: '8d', fb: 0.3, mix: 0.2 };
export const REVERB: Reverb = { on: true, kind: 'room', mix: 0.2 };
export const MIX: MixSettings = { vol: 1, limiter: true };

export const AMPS: { id: AmpModel; label: string; note: string; set: Amp }[] = [
  { id: 'clean', label: 'Clean', note: 'Bright and open, breaks up a little when hit hard', set: { on: true, model: 'clean', drive: 0.35, bass: 0.5, mid: 0.45, treble: 0.6, level: 0.6, cab: true } },
  { id: 'crunch', label: 'Crunch', note: 'Rhythm: chords that still ring', set: { on: true, model: 'crunch', drive: 0.5, bass: 0.5, mid: 0.6, treble: 0.55, level: 0.55, cab: true } },
  { id: 'lead', label: 'Lead', note: 'Singing sustain', set: { on: true, model: 'lead', drive: 0.65, bass: 0.45, mid: 0.7, treble: 0.5, level: 0.5, cab: true } },
  { id: 'bass', label: 'Bass', note: 'Round, with some growl', set: { on: true, model: 'bass', drive: 0.35, bass: 0.65, mid: 0.5, treble: 0.4, level: 0.6, cab: true } },
];

/** Track presets: what a new track of a kind starts with, and the preset menu. */
export const TRACK_PRESETS: { id: string; label: string; kind: TrackKind; fx: TrackFX }[] = [
  { id: 'vocal', label: 'Vocal', kind: 'vocal', fx: { eq: { on: true, low: -2, mid: 1.5, high: 2.5, freq: 3000, cut: 90 }, comp: { on: true, thresh: -24, ratio: 3, makeup: 5 }, reverb: { on: true, kind: 'hall', mix: 0.18 } } },
  { id: 'acoustic', label: 'Acoustic', kind: 'acoustic', fx: { eq: { on: true, low: -2.5, mid: -1.5, high: 2, freq: 400, cut: 70 }, comp: { on: true, thresh: -20, ratio: 2.5, makeup: 3 }, reverb: { on: true, kind: 'room', mix: 0.22 } } },
  { id: 'di-clean', label: 'DI guitar, clean', kind: 'electric', fx: { amp: AMPS[0].set, comp: { on: true, thresh: -22, ratio: 3, makeup: 3 }, reverb: { on: true, kind: 'room', mix: 0.22 } } },
  { id: 'di-crunch', label: 'DI guitar, crunch', kind: 'electric', fx: { amp: AMPS[1].set, eq: { on: true, low: 0, mid: 0, high: 0, freq: 1200, cut: 80 }, reverb: { on: true, kind: 'room', mix: 0.12 } } },
  { id: 'di-lead', label: 'DI guitar, lead', kind: 'electric', fx: { amp: AMPS[2].set, delay: { on: true, note: '8d', fb: 0.32, mix: 0.2 }, reverb: { on: true, kind: 'hall', mix: 0.15 } } },
  { id: 'bass', label: 'Bass', kind: 'bass', fx: { amp: AMPS[3].set, comp: { on: true, thresh: -22, ratio: 4, makeup: 4 } } },
  { id: 'none', label: 'No effects', kind: 'other', fx: {} },
];

const db = (v: number) => 10 ** (v / 20);

/** A fader position (0..1.5) as gain: the jam's own curve, so the two sides of the mixer feel the same. */
export const faderGain = (v: number) => Math.max(0, v) ** 1.5;
export const gainDb = (g: number) => (g > 0 ? 20 * Math.log10(g) : -Infinity);

/**
 * The browser's compressor adds make-up gain of its own (the spec: the
 * full-scale reduction to the power 0.6). It's taken back out, so 0 dB of
 * make-up means none, and the ratio changes only what's over the threshold.
 */
export function compNode(c: Comp): { threshold: number; ratio: number; knee: number; attack: number; release: number; gain: number } {
  const knee = 6;
  const ratio = Math.max(1, c.ratio);
  // What comes out for 0 dBFS in, on the node's curve (past the knee).
  const over = -c.thresh;
  const out = over <= 0 ? 0 : over >= knee ? c.thresh + kneeOut(knee, ratio) + (over - knee) / ratio : c.thresh + kneeOut(over, ratio);
  const auto = -0.6 * out;
  return { threshold: c.thresh, ratio, knee, attack: 0.006, release: 0.18, gain: db(c.makeup - auto) };
}
/** dB over the threshold out for `x` dB over in, inside the knee: the slope going evenly from 1 to 1/ratio. */
const kneeOut = (x: number, ratio: number) => x - ((1 - 1 / ratio) * x * x) / (2 * 6);

/** Seconds between a delay's repeats. */
export function delaySeconds(note: Delay['note'], bpm: number): number {
  const beats = { '16': 0.25, '8': 0.5, '8d': 0.75, '4': 1 }[note];
  return Math.min(1.9, (60 / Math.max(20, bpm)) * beats);
}

export interface AmpStage {
  /** Before the first stage: tightens the low end. */
  hp: number;
  gain1: number;
  asym: number;
  /** Between the stages. */
  mid: { hp: number; lp: number };
  gain2: number;
  tone: { bass: number; mid: number; midHz: number; treble: number };
  /** After the cabinet: how loud, evened out between models and drives. */
  out: number;
  cab: 'open' | 'closed' | 'bass';
}

/** Knobs to stages. Drive runs exponentially, as a gain pot does. */
export function ampStage(a: Amp): AmpStage {
  const m = {
    clean: { hp: 70, g: [1.5, 14], g2: [0.8, 1.6], asym: 0.05, mid: { hp: 60, lp: 9000 }, midHz: 550, out: 1.15, cab: 'open' as const },
    crunch: { hp: 90, g: [5, 60], g2: [1.2, 4], asym: 0.16, mid: { hp: 110, lp: 7500 }, midHz: 700, out: 0.62, cab: 'closed' as const },
    lead: { hp: 110, g: [14, 220], g2: [2.5, 9], asym: 0.22, mid: { hp: 150, lp: 6500 }, midHz: 850, out: 0.5, cab: 'closed' as const },
    bass: { hp: 30, g: [1.5, 18], g2: [0.9, 2.2], asym: 0.08, mid: { hp: 25, lp: 5000 }, midHz: 600, out: 1, cab: 'bass' as const },
  }[a.model];
  const exp = ([lo, hi]: number[], k: number) => lo * (hi / lo) ** k;
  const knob = (k: number) => (k - 0.5) * 24;
  return {
    hp: m.hp,
    gain1: exp(m.g, a.drive),
    asym: m.asym,
    mid: m.mid,
    gain2: exp(m.g2, a.drive),
    tone: { bass: knob(a.bass), mid: knob(a.mid) * 0.75, midHz: m.midHz, treble: knob(a.treble) },
    // Quieter as the drive goes up: a distorted sound is dense.
    out: m.out * (1 - 0.35 * a.drive) * a.level ** 1.5 * 2,
    cab: m.cab,
  };
}

/** A valve-like curve: soft, a little lopsided (even harmonics), nothing at 0. Input -1..1. */
export function shaperCurve(asym: number, n = 4097): Float32Array<ArrayBuffer> {
  const out = new Float32Array(n);
  // The node's input stops at ±1; signals are brought down by CURVE_IN before it.
  const f = (x: number) => Math.tanh(x + asym) - Math.tanh(asym);
  for (let i = 0; i < n; i++) out[i] = f(((i / (n - 1)) * 2 - 1) * CURVE_IN);
  return out;
}
export const CURVE_IN = 6;

/** Biquads after the RBJ cookbook, run in place: for making impulse responses, and for mastering. */
export function biquad(x: Float32Array, sr: number, type: 'hp' | 'lp' | 'peak' | 'low' | 'high', hz: number, q: number, gain = 0) {
  const w = (2 * Math.PI * Math.min(hz, sr * 0.45)) / sr;
  const al = Math.sin(w) / (2 * q);
  const c = Math.cos(w);
  const A = 10 ** (gain / 40);
  // (The high shelf is the low one with the cosine turned round.)
  const k = type === 'high' ? -1 : 1;
  const r = 2 * Math.sqrt(A) * al;
  const shelf = [A * (A + 1 - k * (A - 1) * c + r), 2 * k * A * (A - 1 - k * (A + 1) * c), A * (A + 1 - k * (A - 1) * c - r), A + 1 + k * (A - 1) * c + r, -2 * k * (A - 1 + k * (A + 1) * c), A + 1 + k * (A - 1) * c - r];
  const [b0, b1, b2, a0, a1, a2] =
    type === 'low' || type === 'high' ? shelf : type === 'lp' ? [(1 - c) / 2, 1 - c, (1 - c) / 2, 1 + al, -2 * c, 1 - al] : type === 'hp' ? [(1 + c) / 2, -1 - c, (1 + c) / 2, 1 + al, -2 * c, 1 - al] : [1 + al * A, -2 * c, 1 - al * A, 1 + al / A, -2 * c, 1 - al / A];
  let [x1, x2, y1, y2] = [0, 0, 0, 0];
  for (let i = 0; i < x.length; i++) {
    const v = x[i];
    const y = (b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1;
    x1 = v;
    y2 = y1;
    y1 = y;
    x[i] = y;
  }
}

/**
 * A speaker cabinet's impulse response, made here (nothing sampled): the
 * box's low resonance, the cone's upper-mid rise and steep roll-off, and
 * a few early reflections off the baffle and floor. Unit gain around 1 kHz.
 */
export function cabImpulse(sr: number, cab: AmpStage['cab']): Float32Array<ArrayBuffer> {
  const x = new Float32Array(Math.round(sr * 0.04));
  x[0] = 1;
  const refl: [number, number][] = cab === 'open' ? [[0.00062, 0.22], [0.0017, -0.12], [0.0041, 0.08]] : cab === 'closed' ? [[0.00048, 0.18], [0.0012, -0.15], [0.0029, 0.07]] : [[0.0009, 0.12], [0.0034, 0.05]];
  for (const [t, g] of refl) x[Math.round(t * sr)] += g;
  if (cab === 'open') {
    biquad(x, sr, 'hp', 75, 0.8);
    biquad(x, sr, 'peak', 120, 1.1, 3);
    biquad(x, sr, 'peak', 450, 0.8, -3);
    biquad(x, sr, 'peak', 2800, 1, 5);
    biquad(x, sr, 'lp', 5600, 0.9);
    biquad(x, sr, 'lp', 6500, 0.7);
  } else if (cab === 'closed') {
    biquad(x, sr, 'hp', 80, 0.9);
    biquad(x, sr, 'peak', 115, 1.3, 4.5);
    biquad(x, sr, 'peak', 400, 0.9, -4);
    biquad(x, sr, 'peak', 2300, 1.1, 5.5);
    biquad(x, sr, 'lp', 4600, 0.95);
    biquad(x, sr, 'lp', 5400, 0.7);
  } else {
    biquad(x, sr, 'hp', 38, 0.9);
    biquad(x, sr, 'peak', 90, 0.9, 3);
    biquad(x, sr, 'peak', 420, 0.8, -3);
    biquad(x, sr, 'peak', 1700, 1, 3);
    biquad(x, sr, 'lp', 3600, 0.8);
  }
  // Fade the tail, and level it at 1 kHz.
  const n = x.length;
  let re = 0;
  let im = 0;
  for (let i = 0; i < n; i++) {
    x[i] *= i > n * 0.6 ? 0.5 + 0.5 * Math.cos((Math.PI * (i - n * 0.6)) / (n * 0.4)) : 1;
    re += x[i] * Math.cos((2 * Math.PI * 1000 * i) / sr);
    im += x[i] * Math.sin((2 * Math.PI * 1000 * i) / sr);
  }
  const g = 1 / Math.hypot(re, im);
  for (let i = 0; i < n; i++) x[i] *= g;
  return x;
}

/** What's built for a track (a change of this rebuilds its chain; anything else just turns knobs). */
export const chainKey = (fx: TrackFX | undefined): string =>
  [fx?.amp?.on ? `amp:${fx.amp.model}:${fx.amp.cab ? 1 : 0}` : '', fx?.eq?.on ? 'eq' : '', fx?.comp?.on ? 'comp' : ''].join('|');

/** Who's heard: with anything soloed, on either side of the mixer, only what's soloed is. */
export function audible(tracks: { mute?: boolean; solo?: boolean }[], partSolo: boolean): boolean[] {
  const solo = partSolo || tracks.some((t) => t.solo);
  return tracks.map((t) => (solo ? !!t.solo : !t.mute));
}
