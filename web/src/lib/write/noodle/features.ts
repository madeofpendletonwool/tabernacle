// What Noodle keeps of the sound to compare phrases by: level and onset
// strength 43 times a second, and which notes are ringing (a chroma, and
// one of the low notes alone) a quarter as often. Made as the audio comes
// in, a piece at a time, so an hour is a few megabytes. Pure.

import { fft } from '../../listen/dsp';

/** The audio is looked at in mono at this rate. */
export const RATE = 11025;
const HOP = 256;
/** Frames a second of `rms` and `flux`. */
export const FPS = RATE / HOP;
/** A chroma every so many frames: 24 numbers, the 12 notes over everything and over the bass alone. */
export const STEP = 4;
export const DIM = 24;

const SMALL = 1024;
const BIG = 4096;
const BASS_HZ = 200;

export interface Features {
  frames: number;
  rms: Float32Array;
  flux: Float32Array;
  chroma: Float32Array;
}

class Grow {
  a = new Float32Array(4096);
  n = 0;
  push(...v: number[]) {
    if (this.n + v.length > this.a.length) {
      const b = new Float32Array(this.a.length * 2);
      b.set(this.a);
      this.a = b;
    }
    this.a.set(v, this.n);
    this.n += v.length;
  }
  get = () => this.a.slice(0, this.n);
}

const hann = (n: number) => Float64Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));

export class FeatureStream {
  private rms = new Grow();
  private flux = new Grow();
  private chroma = new Grow();
  /** Audio still needed: from sample `base`. */
  private x = new Float32Array(0);
  private base = 0;
  private total = 0;
  private frames = 0;
  private wins = { s: hann(SMALL), b: hann(BIG) };
  private prev = new Float64Array(SMALL / 2);
  private re = { s: new Float64Array(SMALL), b: new Float64Array(BIG) };
  private im = { s: new Float64Array(SMALL), b: new Float64Array(BIG) };
  private mag = new Float64Array(BIG / 2);

  push(x: Float32Array) {
    const all = new Float32Array(this.x.length + x.length);
    all.set(this.x);
    all.set(x, this.x.length);
    this.x = all;
    this.total += x.length;
    this.run(this.total - BIG / 2);
  }

  private now = (): Features => ({ frames: this.frames, rms: this.rms.get(), flux: this.flux.get(), chroma: this.chroma.get() });

  /** What there is so far (all but the last moment, which needs the sound after it). More can be pushed. */
  peek(): Features {
    return this.now();
  }
  /** All of it, up to the last sample. That's the end. */
  finish(): Features {
    this.run(this.total);
    return this.now();
  }

  private run(until: number) {
    while (this.frames * HOP < until) {
      this.frame(this.frames * HOP);
      this.frames++;
    }
    const drop = Math.max(0, Math.min(this.x.length, this.frames * HOP - BIG / 2 - this.base));
    if (drop > RATE) {
      this.x = this.x.slice(drop);
      this.base += drop;
    }
  }

  private load(which: 's' | 'b', mid: number) {
    const win = this.wins[which];
    const [re, im] = [this.re[which], this.im[which]];
    const n = win.length;
    const from = mid - n / 2 - this.base;
    let e = 0;
    for (let i = 0; i < n; i++) {
      const v = this.x[from + i] ?? 0;
      e += v * v;
      re[i] = v * win[i];
      im[i] = 0;
    }
    fft(re, im);
    return Math.sqrt(e / n);
  }

  private frame(mid: number) {
    this.rms.push(this.load('s', mid));
    const { s: re } = this.re;
    const { s: im } = this.im;
    let f = 0;
    for (let k = 3; k < SMALL / 2; k++) {
      const m = Math.log1p(100 * Math.hypot(re[k], im[k]));
      if (m > this.prev[k]) f += m - this.prev[k];
      this.prev[k] = m;
    }
    this.flux.push(this.frames ? f : 0);
    if (this.frames % STEP === 0) this.notes(mid);
  }

  /** The spectrum's peaks, each on the note nearest to it. */
  private notes(mid: number) {
    this.load('b', mid);
    const { b: re } = this.re;
    const { b: im } = this.im;
    const { mag } = this;
    const hz = RATE / BIG;
    let top = 0;
    const [lo, hi] = [Math.floor(60 / hz), Math.ceil(1600 / hz)];
    for (let k = lo - 1; k <= hi + 1; k++) top = Math.max(top, (mag[k] = Math.hypot(re[k], im[k])));
    const out = new Array<number>(DIM).fill(0);
    const peaks: { f: number; m: number }[] = [];
    for (let k = lo; k <= hi; k++) {
      const m = mag[k];
      if (m < top * 0.02 || m < mag[k - 1] || m <= mag[k + 1]) continue;
      const [a, c] = [mag[k - 1], mag[k + 1]];
      peaks.push({ f: (k + (a - c) / (2 * (a - 2 * m + c) || 1)) * hz, m });
    }
    for (const { f, m } of peaks) {
      // A string's 3rd, 5th and 7th harmonics are other notes than the one played.
      const over = [3, 5, 6, 7].some((h) => peaks.some((p) => Math.abs((p.f * h) / f - 1) < 0.012 && p.m > m * 0.4));
      const pc = ((Math.round(12 * Math.log2(f / 440) + 69) % 12) + 12) % 12;
      const v = Math.sqrt(m / (top || 1)) * (over ? 0.15 : 1);
      out[pc] += v;
      if (f < BASS_HZ) out[12 + pc] += v;
    }
    this.chroma.push(...out);
  }
}

/** Features of a whole piece of audio at RATE. */
export function featuresOf(x: Float32Array): Features {
  const s = new FeatureStream();
  s.push(x);
  return s.finish();
}
