// The jam's drum kit and hand percussion, synthesised: each sound is a
// short Float32Array made from sine sweeps, filtered noise and inharmonic
// square partials, rendered once per sample rate. Nothing to download (a
// sampled kit would be megabytes); a few hundred kilobytes of memory once
// rendered. Deterministic noise, so a render sounds the same every time.

import type { DrumInst } from './grooves';

function noise(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return (s / 4294967296) * 2 - 1;
  };
}

/** One-pole filters, run over a buffer in place. */
function highpass(x: Float32Array, sr: number, hz: number) {
  const a = Math.exp((-2 * Math.PI * hz) / sr);
  let py = 0;
  let px = 0;
  for (let i = 0; i < x.length; i++) {
    const y = a * (py + x[i] - px);
    px = x[i];
    py = y;
    x[i] = y;
  }
}
function lowpass(x: Float32Array, sr: number, hz: number) {
  const a = 1 - Math.exp((-2 * Math.PI * hz) / sr);
  let y = 0;
  for (let i = 0; i < x.length; i++) {
    y += a * (x[i] - y);
    x[i] = y;
  }
}
/** A two-pole resonant band-pass (state-variable), in place. */
function bandpass(x: Float32Array, sr: number, hz: number, q: number) {
  const f = 2 * Math.sin((Math.PI * Math.min(hz, sr / 6)) / sr);
  const damp = 1 / q;
  let low = 0;
  let band = 0;
  for (let i = 0; i < x.length; i++) {
    const high = x[i] - low - damp * band;
    band += f * high;
    low += f * band;
    x[i] = band;
  }
}

function normalize(x: Float32Array, peak: number) {
  let m = 0;
  for (let i = 0; i < x.length; i++) m = Math.max(m, Math.abs(x[i]));
  if (m > 0) for (let i = 0; i < x.length; i++) x[i] *= peak / m;
}

function fade(x: Float32Array, sr: number, ms = 5) {
  const n = Math.min(x.length, Math.round((sr * ms) / 1000));
  for (let i = 0; i < n; i++) x[x.length - 1 - i] *= i / n;
}

const env = (t: number, tau: number) => Math.exp(-t / tau);

/** Six square waves at a cymbal's inharmonic ratios (the 808's recipe), summed. */
function metal(sr: number, len: number, base: number): Float32Array {
  const ratios = [2, 3, 4.16, 5.43, 6.79, 8.21];
  const out = new Float32Array(len);
  for (const r of ratios) {
    const f = base * r;
    for (let i = 0; i < len; i++) out[i] += Math.sin(2 * Math.PI * f * (i / sr)) > 0 ? 1 : -1;
  }
  return out;
}

const LENGTHS: Record<DrumInst, number> = {
  kick: 0.45,
  snare: 0.3,
  rim: 0.08,
  hat: 0.09,
  hatOpen: 0.45,
  ride: 1.2,
  crash: 1.8,
  tomHi: 0.45,
  tomMid: 0.5,
  tomLo: 0.6,
  shaker: 0.09,
  tambourine: 0.3,
  clap: 0.28,
  cowbell: 0.35,
};

/** The peak each sound is scaled to, so a kit sits together. */
const LEVELS: Record<DrumInst, number> = {
  kick: 0.95,
  snare: 0.8,
  rim: 0.6,
  hat: 0.35,
  hatOpen: 0.32,
  ride: 0.28,
  crash: 0.4,
  tomHi: 0.7,
  tomMid: 0.72,
  tomLo: 0.75,
  shaker: 0.3,
  tambourine: 0.38,
  clap: 0.6,
  cowbell: 0.35,
};

export function renderDrum(sr: number, inst: DrumInst): Float32Array {
  const len = Math.round(sr * LENGTHS[inst]);
  const x = new Float32Array(len);
  const rnd = noise(DRUM_SEED[inst]);
  const tom = (f0: number, f1: number, tau: number) => {
    let ph = 0;
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const f = f1 + (f0 - f1) * env(t, 0.05);
      ph += (2 * Math.PI * f) / sr;
      x[i] = Math.sin(ph) * env(t, tau) + 0.08 * rnd() * env(t, 0.01);
    }
  };
  switch (inst) {
    case 'kick': {
      let ph = 0;
      for (let i = 0; i < len; i++) {
        const t = i / sr;
        const f = 48 + 110 * env(t, 0.035);
        ph += (2 * Math.PI * f) / sr;
        x[i] = Math.sin(ph) * env(t, 0.16) + 0.35 * rnd() * env(t, 0.0025);
      }
      lowpass(x, sr, 4000);
      break;
    }
    case 'snare': {
      const n = new Float32Array(len);
      for (let i = 0; i < len; i++) n[i] = rnd();
      highpass(n, sr, 1200);
      let ph = 0;
      for (let i = 0; i < len; i++) {
        const t = i / sr;
        ph += (2 * Math.PI * (185 + 60 * env(t, 0.02))) / sr;
        x[i] = 0.55 * Math.sin(ph) * env(t, 0.05) + n[i] * env(t, 0.075);
      }
      break;
    }
    case 'rim': {
      for (let i = 0; i < len; i++) {
        const t = i / sr;
        x[i] = (Math.sin(2 * Math.PI * 1650 * t) * 0.8 + Math.sin(2 * Math.PI * 480 * t) * 0.6 + rnd() * 0.3) * env(t, 0.012);
      }
      break;
    }
    case 'hat':
    case 'hatOpen':
    case 'ride':
    case 'crash': {
      const m = metal(sr, len, inst === 'ride' ? 330 : 290);
      const tau = { hat: 0.022, hatOpen: 0.16, ride: 0.42, crash: 0.6 }[inst];
      const noiseMix = inst === 'crash' ? 0.9 : inst === 'ride' ? 0.25 : 0.55;
      for (let i = 0; i < len; i++) {
        const t = i / sr;
        x[i] = (m[i] * (1 - noiseMix) + rnd() * noiseMix) * env(t, tau) * (inst === 'ride' ? 1 + 1.6 * env(t, 0.004) : 1);
      }
      highpass(x, sr, inst === 'ride' ? 3000 : 6500);
      highpass(x, sr, inst === 'ride' ? 2000 : 5000);
      if (inst === 'crash') lowpass(x, sr, 12000);
      break;
    }
    case 'tomHi':
      tom(260, 190, 0.14);
      break;
    case 'tomMid':
      tom(200, 140, 0.17);
      break;
    case 'tomLo':
      tom(140, 95, 0.22);
      break;
    case 'shaker': {
      // Seeds in a tube: a quick swell and fall of bright noise.
      for (let i = 0; i < len; i++) {
        const t = i / sr;
        const shape = Math.min(1, t / 0.012) * env(Math.max(0, t - 0.012), 0.022);
        x[i] = rnd() * shape;
      }
      highpass(x, sr, 5000);
      bandpass(x, sr, 8000, 1.2);
      break;
    }
    case 'tambourine': {
      // Jingles: a few metallic bursts close together over a hand slap.
      const m = metal(sr, len, 690);
      for (let i = 0; i < len; i++) {
        const t = i / sr;
        let a = 0;
        for (const d of [0, 0.006, 0.013, 0.021]) if (t >= d) a += env(t - d, 0.05);
        x[i] = (0.5 * m[i] + 0.5 * rnd()) * a * env(t, 0.12);
      }
      highpass(x, sr, 6000);
      break;
    }
    case 'clap': {
      // Hands: three quick bursts, then a little room.
      for (let i = 0; i < len; i++) {
        const t = i / sr;
        let a = 0;
        for (const d of [0, 0.011, 0.022]) if (t >= d && t < d + 0.01) a = Math.max(a, env(t - d, 0.004));
        a = Math.max(a, t >= 0.03 ? 0.6 * env(t - 0.03, 0.06) : 0);
        x[i] = rnd() * a;
      }
      bandpass(x, sr, 1200, 2.2);
      break;
    }
    case 'cowbell': {
      for (let i = 0; i < len; i++) {
        const t = i / sr;
        const sq = (f: number) => (Math.sin(2 * Math.PI * f * t) > 0 ? 1 : -1);
        x[i] = (sq(540) + sq(800)) * (0.7 * env(t, 0.02) + 0.3 * env(t, 0.12));
      }
      bandpass(x, sr, 800, 3);
      break;
    }
  }
  normalize(x, LEVELS[inst]);
  fade(x, sr);
  return x;
}

const DRUM_SEED: Record<DrumInst, number> = {
  kick: 11,
  snare: 23,
  rim: 31,
  hat: 41,
  hatOpen: 43,
  ride: 47,
  crash: 53,
  tomHi: 59,
  tomMid: 61,
  tomLo: 67,
  shaker: 71,
  tambourine: 73,
  clap: 79,
  cowbell: 83,
};

/** Bytes the whole kit takes once rendered (32-bit floats), for the notes. */
export function kitBytes(sr: number): number {
  return Object.values(LENGTHS).reduce((s, l) => s + Math.round(sr * l) * 4, 0);
}
