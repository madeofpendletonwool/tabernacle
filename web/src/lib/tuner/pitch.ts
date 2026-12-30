// Pitch detection for the tuner: the McLeod Pitch Method (MPM). Pure
// functions over sample arrays, no Web Audio, so it can be tested with
// synthetic signals.
//
// For each window: the normalised square difference function (NSDF) is
// computed from the autocorrelation (via an FFT, so a 4096-sample window is
// cheap enough for phones), its "key maxima" are found between zero
// crossings, and the first one within `k` of the highest is the period. That
// rule is what keeps MPM from the classic octave-down errors of plain
// autocorrelation. The peak is refined by parabolic interpolation, then
// again by measuring the same peak several periods out (the error of the
// interpolation is divided by the number of periods), which is what gets
// high notes to within a cent.
//
// PitchTracker then smooths the readings: a short median, and a new note an
// octave (or more) away has to persist for a few windows before it's
// believed, so a pluck's attack or a harmonic never makes the needle jump.

export interface PitchOptions {
  /** Lowest pitch looked for, Hz. 30 covers a 5-string bass's low B. */
  minFreq?: number;
  /** Highest, Hz. 1600 covers the 24th fret of a guitar's high E. */
  maxFreq?: number;
  /** MPM's k: the first key maximum at least this fraction of the highest wins. */
  k?: number;
  /** Readings less periodic than this (0..1) are ignored: noise, or a note dying away. */
  minClarity?: number;
  /** Quieter than this RMS (full scale 1) is silence. */
  minRms?: number;
}

export interface Pitch {
  /** Hz. */
  freq: number;
  /** How periodic the window is, 0..1 (the NSDF's peak). */
  clarity: number;
  /** Loudness of the window (RMS). */
  rms: number;
}

const DEFAULTS: Required<PitchOptions> = {
  minFreq: 30,
  maxFreq: 1600,
  k: 0.9,
  minClarity: 0.8,
  minRms: 0.0025,
};

/** In-place iterative radix-2 FFT. re/im have a power-of-two length. */
function fft(re: Float64Array, im: Float64Array, inverse: boolean) {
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
    const ang = ((inverse ? 2 : -2) * Math.PI) / len;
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

/** Vertex of the parabola through (−1,a), (0,b), (1,c): [offset, height]. */
function parabola(a: number, b: number, c: number): [number, number] {
  const den = a - 2 * b + c;
  if (den >= 0) return [0, b]; // not a maximum: keep the sample
  const d = Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / den));
  return [d, b - 0.25 * (a - c) * d];
}

/**
 * A pitch detector for windows of a fixed size at one sample rate. Buffers
 * are allocated once, so it can run every animation frame without garbage.
 */
export class PitchDetector {
  readonly size: number;
  readonly sampleRate: number;
  private o: Required<PitchOptions>;
  private re: Float64Array;
  private im: Float64Array;
  private x: Float64Array;
  /** The NSDF of the last window (for tests and debugging). */
  readonly nsdf: Float64Array;
  private minLag: number;
  private maxLag: number;

  constructor(size: number, sampleRate: number, opts: PitchOptions = {}) {
    this.size = size;
    this.sampleRate = sampleRate;
    this.o = { ...DEFAULTS, ...opts };
    let m = 1;
    while (m < size * 2) m <<= 1;
    this.re = new Float64Array(m);
    this.im = new Float64Array(m);
    this.x = new Float64Array(size);
    this.minLag = Math.max(2, Math.floor(sampleRate / this.o.maxFreq));
    // At least two whole periods must fit in the window.
    this.maxLag = Math.min(Math.floor(size / 2), Math.ceil(sampleRate / this.o.minFreq));
    this.nsdf = new Float64Array(this.maxLag + 2);
  }

  /** The pitch of a window (its first `size` samples), or null for silence/noise. */
  detect(input: ArrayLike<number>): Pitch | null {
    const n = this.size;
    const x = this.x;
    let mean = 0;
    for (let i = 0; i < n; i++) mean += input[i] ?? 0;
    mean /= n;
    let energy = 0;
    for (let i = 0; i < n; i++) {
      const v = (input[i] ?? 0) - mean;
      x[i] = v;
      energy += v * v;
    }
    const rms = Math.sqrt(energy / n);
    if (!(rms >= this.o.minRms)) return null;

    // Autocorrelation r(τ) = IFFT(|FFT(x)|²), zero-padded so it doesn't wrap.
    const { re, im } = this;
    re.fill(0);
    im.fill(0);
    re.set(x);
    fft(re, im, false);
    for (let i = 0; i < re.length; i++) {
      re[i] = re[i] * re[i] + im[i] * im[i];
      im[i] = 0;
    }
    fft(re, im, true);
    const scale = 1 / re.length;

    // NSDF n(τ) = 2 r(τ) / m(τ), m(τ) = Σ x[j]² + x[j+τ]² over the overlap.
    const nsdf = this.nsdf;
    const top = Math.min(this.maxLag + 1, n - 1);
    let m = 2 * energy;
    for (let t = 0; t <= top; t++) {
      if (t > 0) m -= x[t - 1] * x[t - 1] + x[n - t] * x[n - t];
      nsdf[t] = m > 1e-12 ? (2 * re[t] * scale) / m : 0;
    }

    // Key maxima: the highest point between each upward and downward zero crossing.
    const peaks: number[] = [];
    let t = 1;
    while (t < top && nsdf[t] > 0) t++; // past the central lobe
    let best = -1;
    for (; t < top; t++) {
      if (nsdf[t] > 0 && nsdf[t - 1] <= 0) {
        let p = t;
        while (t < top && nsdf[t] > 0) {
          if (nsdf[t] > nsdf[p]) p = t;
          t++;
        }
        if (p >= this.minLag && p <= this.maxLag && p > 0 && p < top) {
          peaks.push(p);
          if (best < 0 || nsdf[p] > nsdf[best]) best = p;
        }
      }
    }
    if (best < 0) return null;
    const cutoff = this.o.k * nsdf[best];
    const tau = peaks.find((p) => nsdf[p] >= cutoff)!;
    const [d, clarity] = parabola(nsdf[tau - 1], nsdf[tau], nsdf[tau + 1]);
    if (clarity < this.o.minClarity) return null;
    let period = tau + d;

    // Refine: the same peak h periods out, divided by h. Only while it's
    // still a clear peak (a changing pitch smears the far ones).
    const limit = Math.min(top - 1, Math.floor(n * 0.55));
    for (let h = Math.floor(limit / period); h >= 2; h--) {
      const centre = Math.round(period * h);
      let p = centre;
      for (let j = centre - 2; j <= centre + 2; j++) if (j > 0 && j < top && nsdf[j] > nsdf[p]) p = j;
      if (p <= 0 || p >= top || nsdf[p] < clarity * 0.9 || nsdf[p] < nsdf[p - 1] || nsdf[p] < nsdf[p + 1]) continue;
      const [dh] = parabola(nsdf[p - 1], nsdf[p], nsdf[p + 1]);
      const refined = (p + dh) / h;
      if (Math.abs(refined - period) < 0.5) period = refined;
      break;
    }

    return { freq: this.sampleRate / period, clarity: Math.min(1, clarity), rms };
  }
}

// ---- notes and cents ----

export const NOTE_NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];

/** Hz of a MIDI note with A4 at `a4` Hz. */
export function midiFreq(midi: number, a4 = 440): number {
  return a4 * Math.pow(2, (midi - 69) / 12);
}

/** Fractional MIDI note number of a frequency. */
export function freqToMidi(freq: number, a4 = 440): number {
  return 69 + 12 * Math.log2(freq / a4);
}

/** Cents from `ref` to `freq` (positive: sharp). */
export function centsBetween(freq: number, ref: number): number {
  return 1200 * Math.log2(freq / ref);
}

export interface NoteReading {
  midi: number;
  /** "A", "C♯"… */
  name: string;
  octave: number;
  /** −50..+50 from that note. */
  cents: number;
}

/** The nearest equal-tempered note to a frequency. */
export function nearestNote(freq: number, a4 = 440): NoteReading {
  const f = freqToMidi(freq, a4);
  const midi = Math.round(f);
  return { midi, name: noteName(midi), octave: noteOctave(midi), cents: (f - midi) * 100 };
}

export const noteName = (midi: number) => NOTE_NAMES[((midi % 12) + 12) % 12];
export const noteOctave = (midi: number) => Math.floor(midi / 12) - 1;

function median(v: number[]): number {
  const s = [...v].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export interface TrackerOptions {
  /** Readings in the running median. */
  window?: number;
  /** Windows a big jump (another note, an octave) must last to be believed. */
  confirm?: number;
  /** Windows an octave jump must last (harmonics flicker; real octave changes are rare). */
  confirmOctave?: number;
  /** Missed windows (silence/noise) before the reading is dropped. */
  release?: number;
}

/**
 * Smooths detector readings into what the tuner shows. Works in cents (log
 * frequency), so a median of readings is a sensible average pitch.
 */
export class PitchTracker {
  private o: Required<TrackerOptions>;
  private hist: number[] = [];
  private cand: number[] = [];
  private misses = 0;

  constructor(opts: TrackerOptions = {}) {
    this.o = { window: 5, confirm: 2, confirmOctave: 4, release: 4, ...opts };
  }

  /** Feed one window's reading (null for none); returns the smoothed Hz, or null. */
  push(p: Pitch | null): number | null {
    if (!p) {
      if (++this.misses >= this.o.release) this.reset();
      return this.current();
    }
    this.misses = 0;
    const c = centsBetween(p.freq, 440);
    if (!this.hist.length) {
      this.hist.push(c);
      return this.current();
    }
    const ref = median(this.hist);
    const jump = Math.abs(c - ref);
    if (jump <= 60) {
      // Same note: drift and tuning changes are followed at once.
      this.cand = [];
      this.hist.push(c);
      if (this.hist.length > this.o.window) this.hist.shift();
      return this.current();
    }
    // A different note. Believe it once it's held for a few windows.
    if (this.cand.length && Math.abs(c - median(this.cand)) > 60) this.cand = [];
    this.cand.push(c);
    const octaveish = [1200, 2400, 1900].some((o) => Math.abs(jump - o) < 70);
    if (this.cand.length >= (octaveish ? this.o.confirmOctave : this.o.confirm)) {
      this.hist = this.cand;
      this.cand = [];
    }
    return this.current();
  }

  current(): number | null {
    return this.hist.length ? 440 * Math.pow(2, median(this.hist) / 1200) : null;
  }

  reset() {
    this.hist = [];
    this.cand = [];
    this.misses = 0;
  }
}
