// Signal helpers for Listen: an FFT, a short-time spectrum walk that gives
// an onset-strength envelope (spectral flux) and a chroma per frame, and a
// waveform overview for drawing. Pure functions over sample arrays, so the
// worker and the tests share them.

/** In-place iterative radix-2 FFT (re/im of a power-of-two length). */
export function fft(re: Float64Array, im: Float64Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i];
      re[i] = re[j];
      re[j] = t;
      t = im[i];
      im[i] = im[j];
      im[j] = t;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    const half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let j = 0; j < half; j++) {
        const a = i + j;
        const b = a + half;
        const xr = re[b] * cr - im[b] * ci;
        const xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr;
        im[b] = im[a] - xi;
        re[a] += xr;
        im[a] += xi;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
}

export interface Spectral {
  /** Frames per second of `flux` and `rms`. */
  fps: number;
  /** Onset strength per frame (half-wave rectified log-spectral flux), ≥ 0. */
  flux: Float32Array;
  /** RMS per frame. */
  rms: Float32Array;
  /** Chroma, 12 per frame, every `chromaStep` frames (fps / chromaStep a second). */
  chroma: Float32Array;
  chromaStep: number;
}

/**
 * One pass over the audio: Hann-windowed spectra `size` long every `hop`
 * samples. Flux is summed over 30 Hz – 5 kHz on a log-magnitude scale (so
 * a quiet pluck counts like a loud one); chroma maps 55 Hz – 2 kHz bins to
 * pitch classes, log-compressed.
 */
export function analyzeSpectrum(x: Float32Array, sr: number, size = 2048, hop = 256, chromaStep = 4): Spectral {
  const frames = Math.max(1, Math.floor(x.length / hop));
  const flux = new Float32Array(frames);
  const rms = new Float32Array(frames);
  const nChroma = Math.ceil(frames / chromaStep);
  const chroma = new Float32Array(nChroma * 12);
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  const win = new Float64Array(size);
  for (let i = 0; i < size; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size);
  const half = size >> 1;
  const binHz = sr / size;
  const lo = Math.max(1, Math.floor(30 / binHz));
  const hi = Math.min(half - 1, Math.ceil(5000 / binHz));
  // Each chroma bin's pitch class (or -1 outside the range).
  const pcOf = new Int8Array(half);
  for (let k = 0; k < half; k++) {
    const f = k * binHz;
    pcOf[k] = f < 55 || f > 2000 ? -1 : ((Math.round(12 * Math.log2(f / 440) + 69) % 12) + 12) % 12;
  }
  let prev = new Float64Array(half);
  let cur = new Float64Array(half);
  for (let fr = 0; fr < frames; fr++) {
    const start = fr * hop - half; // frames centred on their time
    let e = 0;
    for (let i = 0; i < size; i++) {
      const j = start + i;
      const v = j >= 0 && j < x.length ? x[j] : 0;
      e += v * v;
      re[i] = v * win[i];
      im[i] = 0;
    }
    rms[fr] = Math.sqrt(e / size);
    fft(re, im);
    let f = 0;
    for (let k = 0; k < half; k++) {
      const mag = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
      const lm = Math.log1p(100 * mag);
      cur[k] = lm;
      if (k >= lo && k <= hi) {
        const d = lm - prev[k];
        if (d > 0) f += d;
      }
    }
    flux[fr] = fr === 0 ? 0 : f;
    if (fr % chromaStep === 0) {
      const c = (fr / chromaStep) * 12;
      for (let k = 0; k < half; k++) if (pcOf[k] >= 0) chroma[c + pcOf[k]] += cur[k];
    }
    const t = prev;
    prev = cur;
    cur = t;
  }
  return { fps: sr / hop, flux, rms, chroma, chromaStep };
}

/** A waveform overview: the peak level in each of `n` slices, 0..1. */
export function peaks(x: Float32Array, n: number): Float32Array {
  const out = new Float32Array(Math.max(1, n));
  const per = x.length / out.length;
  let max = 1e-9;
  for (let i = 0; i < out.length; i++) {
    let p = 0;
    const a = Math.floor(i * per);
    const b = Math.min(x.length, Math.floor((i + 1) * per));
    for (let j = a; j < b; j++) {
      const v = Math.abs(x[j]);
      if (v > p) p = v;
    }
    out[i] = p;
    if (p > max) max = p;
  }
  for (let i = 0; i < out.length; i++) out[i] /= max;
  return out;
}

/** Linear-interpolated value of a series at a fractional index (0 outside). */
export function at(series: ArrayLike<number>, i: number): number {
  if (i < 0 || i > series.length - 1) return 0;
  const a = Math.floor(i);
  const f = i - a;
  return f ? series[a] * (1 - f) + series[Math.min(series.length - 1, a + 1)] * f : series[a];
}

/** Mixes channels to one, and resamples by linear interpolation (only for tests and fallbacks: the page uses the browser's resampler). */
export function resampleLinear(x: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return x;
  const n = Math.floor((x.length * to) / from);
  const out = new Float32Array(n);
  const r = from / to;
  for (let i = 0; i < n; i++) out[i] = at(x, i * r);
  return out;
}
