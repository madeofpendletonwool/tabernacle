// A take's waveform: the loudest sample of every 20 ms (longer steps for a
// very long take), one byte each on a square-root scale so quiet playing
// still shows.

export const PEAK_RATE = 50;
/** takes.go maxPeaks. */
const MAX_PEAKS = 120_000;

export class Peaks {
  private out: number[] = [];
  private top = 0;
  private n = 0;
  constructor(private step: number) {}

  /** Interleaved samples (channels don't matter to a peak). `stride` = channels. */
  add(x: Float32Array, stride = 1) {
    const per = this.step * stride;
    for (let i = 0; i < x.length; i++) {
      const v = x[i] < 0 ? -x[i] : x[i];
      if (v > this.top) this.top = v;
      if (++this.n >= per) this.push();
    }
  }
  private push() {
    this.out.push(Math.min(255, Math.round(255 * Math.sqrt(Math.min(1, this.top)))));
    this.top = 0;
    this.n = 0;
  }
  /** What's new since the last call to take(). */
  private taken = 0;
  take(): Uint8Array {
    const p = Uint8Array.from(this.out.slice(this.taken));
    this.taken = this.out.length;
    return p;
  }
  all(): Uint8Array {
    if (this.n) this.push();
    return Uint8Array.from(this.out);
  }
}

export const peakStep = (frames: number, rate: number) => Math.max(Math.round(rate / PEAK_RATE), Math.ceil(frames / MAX_PEAKS));

export function peaksOf(chans: Float32Array[], rate: number): Uint8Array {
  const n = chans[0]?.length ?? 0;
  const step = peakStep(n, rate);
  const out = new Uint8Array(Math.ceil(n / step));
  for (let i = 0; i < out.length; i++) {
    let top = 0;
    for (const c of chans) for (let k = i * step; k < Math.min(n, (i + 1) * step); k++) top = Math.max(top, Math.abs(c[k]));
    out[i] = Math.min(255, Math.round(255 * Math.sqrt(Math.min(1, top))));
  }
  return out;
}

export function toBase64(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return btoa(s);
}
export const fromBase64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
