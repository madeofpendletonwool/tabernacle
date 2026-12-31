// How loud audio is to a listener, and how high it really peaks: loudness by
// ITU-R BS.1770-4 with the two gates of EBU R128, true peak by oversampling
// four times, and a limiter that holds a true-peak ceiling. Pure functions
// over sample arrays (loudness.test.ts has the reference signals), used by
// the rough mix and by mastering.

export const toDb = (g: number) => (g > 0 ? 20 * Math.log10(g) : -Infinity);
export const fromDb = (d: number) => 10 ** (d / 20);

interface Section {
  b: [number, number, number];
  a: [number, number];
}

/** The two filters of BS.1770 (a head's shelf, then a low cut), worked out for any sample rate. */
export function kFilters(rate: number): [Section, Section] {
  const shelf = (): Section => {
    const K = Math.tan((Math.PI * 1681.974450955533) / rate);
    const Q = 0.7071752369554196;
    const Vh = 10 ** (3.999843853973347 / 20);
    const Vb = Vh ** 0.4996667741545416;
    const a0 = 1 + K / Q + K * K;
    return { b: [(Vh + (Vb * K) / Q + K * K) / a0, (2 * (K * K - Vh)) / a0, (Vh - (Vb * K) / Q + K * K) / a0], a: [(2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0] };
  };
  const cut = (): Section => {
    const K = Math.tan((Math.PI * 38.13547087602444) / rate);
    const Q = 0.5003270373238773;
    const a0 = 1 + K / Q + K * K;
    return { b: [1, -2, 1], a: [(2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0] };
  };
  return [shelf(), cut()];
}

/** Mean square (all channels together, K-weighted) as loudness, and back. */
export const lufsOf = (ms: number) => (ms > 0 ? -0.691 + 10 * Math.log10(ms) : -Infinity);
export const energyOf = (lufs: number) => 10 ** ((lufs + 0.691) / 10);

const ABSOLUTE = energyOf(-70);

/** Loudness as the audio goes by, any amount at a time. */
export class Loudness {
  /** The K-weighted mean square of each whole tenth of a second. */
  readonly tenths: number[] = [];
  private readonly step: number;
  private readonly f: [Section, Section];
  private readonly z: Float64Array[];
  private sum = 0;
  private n = 0;

  constructor(
    rate: number,
    private channels: number,
  ) {
    this.step = Math.round(rate / 10);
    this.f = kFilters(rate);
    this.z = Array.from({ length: channels }, () => new Float64Array(4));
  }

  /** `chans` from sample `from` to `to`. A mono signal counts as it stands (one speaker). */
  add(chans: ArrayLike<number>[], from = 0, to = chans[0].length) {
    const [{ b: b1, a: a1 }, { b: b2, a: a2 }] = this.f;
    let at = from;
    while (at < to) {
      const end = Math.min(to, at + this.step - this.n);
      for (let c = 0; c < this.channels; c++) {
        const x = chans[c];
        const z = this.z[c];
        let [p, q, r, s] = z;
        let sum = 0;
        for (let i = at; i < end; i++) {
          const v = x[i];
          const y = b1[0] * v + p;
          p = b1[1] * v - a1[0] * y + q;
          q = b1[2] * v - a1[1] * y;
          const w = b2[0] * y + r;
          r = b2[1] * y - a2[0] * w + s;
          s = b2[2] * y - a2[1] * w;
          sum += w * w;
        }
        // Silence must not leave numbers too small for the processor to be quick with.
        z[0] = Math.abs(p) < 1e-20 ? 0 : p;
        z[1] = Math.abs(q) < 1e-20 ? 0 : q;
        z[2] = Math.abs(r) < 1e-20 ? 0 : r;
        z[3] = Math.abs(s) < 1e-20 ? 0 : s;
        this.sum += sum;
      }
      this.n += end - at;
      at = end;
      if (this.n === this.step) {
        this.tenths.push(this.sum / this.step);
        this.sum = this.n = 0;
      }
    }
  }

  integrated = () => integrated(this.tenths);
}

/** Mean squares over `len` tenths, moved on one tenth at a time. */
export function windows(tenths: ArrayLike<number>, len: number): Float64Array {
  const out = new Float64Array(Math.max(0, tenths.length - len + 1));
  let sum = 0;
  for (let i = 0; i < tenths.length; i++) {
    sum += tenths[i];
    if (i >= len) sum -= tenths[i - len];
    if (i >= len - 1) out[i - len + 1] = Math.max(0, sum) / len;
  }
  return out;
}

/** A programme's loudness: 0.4 s blocks, leaving out what's under −70 and then what's 10 under the rest. */
export function integrated(tenths: ArrayLike<number>): number {
  const blocks = windows(tenths, 4);
  const mean = (over: number) => {
    let sum = 0;
    let n = 0;
    for (const b of blocks)
      if (b > over) {
        sum += b;
        n++;
      }
    return n ? sum / n : 0;
  };
  const first = mean(ABSOLUTE);
  return first ? lufsOf(mean(Math.max(ABSOLUTE, first / 10))) : -Infinity;
}

export function loudnessOf(chans: ArrayLike<number>[], rate: number): number {
  const l = new Loudness(rate, chans.length);
  l.add(chans);
  return l.integrated();
}

// ---- true peak ----

const TAPS = 16; // a phase, 8 either side
const PHASES = 4;
/** A windowed sinc: the three points between samples, each from the 16 samples around it. */
const FIR = Array.from({ length: PHASES - 1 }, (_, p) => {
  const frac = (p + 1) / PHASES;
  const h = Float64Array.from({ length: TAPS }, (_, k) => {
    const x = k - (TAPS / 2 - 1) - frac;
    const w = 0.5 + 0.5 * Math.cos((Math.PI * x) / (TAPS / 2));
    return (Math.sin(Math.PI * x) / (Math.PI * x)) * w;
  });
  const sum = h.reduce((a, b) => a + b, 0);
  return h.map((v) => v / sum);
});
/** The most the filter can make of samples no higher than 1. */
const WORST = Math.max(...FIR.map((h) => h.reduce((a, b) => a + Math.abs(b), 0)));

/** The highest point of the wave between sample `i` and the next (both included). */
function between(x: ArrayLike<number>, i: number): number {
  const n = x.length;
  let top = Math.max(Math.abs(x[i]), i + 1 < n ? Math.abs(x[i + 1]) : 0);
  const from = i - TAPS / 2 + 1;
  const whole = from >= 0 && from + TAPS <= n;
  for (const h of FIR) {
    let v = 0;
    if (whole) for (let k = 0; k < TAPS; k++) v += h[k] * x[from + k];
    else for (let k = 0; k < TAPS; k++) if (from + k >= 0 && from + k < n) v += h[k] * x[from + k];
    top = Math.max(top, Math.abs(v));
  }
  return top;
}

const CHUNK = 32;
/** The highest sample of each chunk and the taps either side of it: where it can't matter, nothing's interpolated. */
function around(x: ArrayLike<number>, c: number): number {
  let top = 0;
  const to = Math.min(x.length, (c + 1) * CHUNK + TAPS / 2);
  for (let i = Math.max(0, c * CHUNK - TAPS / 2); i < to; i++) {
    const v = Math.abs(x[i]);
    if (v > top) top = v;
  }
  return top;
}

/** The true peak (1 = full scale) of all channels. */
export function truePeak(chans: ArrayLike<number>[]): number {
  let top = 0;
  for (const x of chans) {
    for (let c = 0; c * CHUNK < x.length; c++) {
      if (around(x, c) * WORST <= top) continue;
      const to = Math.min(x.length, (c + 1) * CHUNK);
      for (let i = c * CHUNK; i < to; i++) top = Math.max(top, between(x, i));
    }
  }
  return top;
}

// ---- the limiter ----

export interface Limited {
  /** The most it turned anything down, in dB, and how much of the time it did by more than half a dB. */
  most: number;
  share: number;
}

/**
 * Holds the true peak under `ceiling` (1 = full scale), in place. The gain a
 * peak needs is there before it arrives (5 ms), is let go of slowly, and is
 * the same for both channels, so nothing moves sideways.
 */
export function limit(chans: Float32Array[], rate: number, ceiling: number): Limited {
  const len = chans[0].length;
  const n = Math.max(1, Math.round(rate * 0.005));
  // A little under: the gain moves between the points it was worked out for.
  const aim = ceiling * 0.995;
  const gain = new Float32Array(len).fill(1);
  let any = false;
  for (const x of chans)
    for (let c = 0; c * CHUNK < len; c++) {
      if (around(x, c) * WORST <= aim) continue;
      const to = Math.min(len, (c + 1) * CHUNK);
      for (let i = c * CHUNK; i < to; i++) {
        const top = between(x, i);
        if (top <= aim) continue;
        any = true;
        const g = aim / top;
        if (g < gain[i]) gain[i] = g;
        if (i + 1 < len && g < gain[i + 1]) gain[i + 1] = g;
      }
    }
  if (!any) return { most: 0, share: 0 };
  // The least over the 5 ms ahead, let go over a tenth of a second or so, then averaged over the same 5 ms.
  const qi = new Int32Array(n + 2);
  const cap = n + 2;
  let head = 0;
  let held = 0;
  const fast = 1 - Math.exp(-1 / (0.06 * rate));
  const slow = 1 - Math.exp(-1 / (0.4 * rate));
  const box = new Float32Array(n).fill(1);
  let total = n;
  let at = 0;
  let g = 1;
  let lasting = 1;
  let most = 1;
  let over = 0;
  let next = 0;
  for (let i = 0; i < len; i++) {
    for (; next < Math.min(len, i + n); next++) {
      while (held && gain[qi[(head + held - 1) % cap]] >= gain[next]) held--;
      qi[(head + held) % cap] = next;
      held++;
    }
    while (qi[head] < i) {
      head = (head + 1) % cap;
      held--;
    }
    const need = gain[qi[head]];
    if (!i) {
      box.fill(need);
      total = n * need;
      g = lasting = need;
    }
    // What's been turned down for a while comes back slowly: loud passages don't pump.
    lasting += (need - lasting) * slow;
    const back = Math.min(1, Math.max(need, lasting));
    g = need < g ? need : g + (Math.max(back, g) - g) * fast;
    if (g > need) g = need;
    total += g - box[at];
    box[at] = g;
    at = (at + 1) % n;
    const now = Math.min(1, total / n);
    if (now < most) most = now;
    if (now < 0.944) over++;
    for (const x of chans) x[i] *= now;
  }
  // What the moving gain let through between samples, if anything.
  const top = truePeak(chans);
  if (top > ceiling) for (const x of chans) for (let i = 0; i < len; i++) x[i] *= ceiling / top;
  return { most: Math.max(0, -toDb(most)), share: over / len };
}
