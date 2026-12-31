// What's in a recording, as numbers: how loud, how even, how its sound is
// spread from low to high, how much noise is under it, and whether it was
// recorded too loud. Pure; sound.worker.ts runs it off the page, the rough
// mix (roughmix.ts) and mastering (album/master.ts) decide with it.

import { fft } from '../../listen/dsp';
import { Loudness, lufsOf, toDb, truePeak, windows } from './loudness';

/** The middles of the octaves measured. */
export const BANDS = [63, 125, 250, 500, 1000, 2000, 4000, 8000] as const;

export interface Sound {
  /** LUFS (−Infinity: nothing to hear), and the true peak in dB. */
  lufs: number;
  peak: number;
  /** Power in each octave, dB, where the sound's going (the quiet between isn't counted). */
  bands: number[];
  /** dBFS: its level while it's playing loudly (RMS, the top tenth of moments). */
  loud: number;
  /** How far its loud moments are over its quiet ones, LU. */
  spread: number;
  /** What's left when it isn't playing, LUFS (−Infinity: digital silence, or it never stops). */
  noise: number;
  /** K-weighted energy of each tenth of a second. */
  tenths: Float32Array;
}

const rank = (sorted: ArrayLike<number>, p: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(p * (sorted.length - 1))))];

const SIZE = 4096;

/** The average spectrum in octaves, over the frames within 20 dB of the loudest tenth. */
export function octaves(chans: ArrayLike<number>[], rate: number): number[] {
  const len = chans[0].length;
  const hann = Float64Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / SIZE));
  // At most 1500 frames: plenty for an average, whatever the length.
  const hop = Math.max(SIZE, Math.floor(len / 1500));
  const frames: Float64Array[] = [];
  const total: number[] = [];
  const re = new Float64Array(SIZE);
  const im = new Float64Array(SIZE);
  for (let at = 0; at === 0 || at + SIZE <= len; at += hop) {
    let any = false;
    for (let i = 0; i < SIZE; i++) {
      let v = 0;
      for (const c of chans) v += c[at + i] ?? 0;
      re[i] = (v / chans.length) * hann[i];
      im[i] = 0;
      any ||= v !== 0;
    }
    if (!any) continue;
    fft(re, im);
    const b = new Float64Array(BANDS.length);
    for (let k = 1; k < SIZE / 2; k++) {
      const band = Math.round(Math.log2(((k * rate) / SIZE) / 1000)) + 4;
      if (band >= 0 && band < BANDS.length) b[band] += re[k] * re[k] + im[k] * im[k];
    }
    frames.push(b);
    total.push(b.reduce((x, y) => x + y, 0));
  }
  const floor = total.length ? rank([...total].sort((a, b) => a - b), 0.9) / 100 : 0;
  const sum = new Float64Array(BANDS.length);
  let n = 0;
  frames.forEach((b, i) => {
    if (total[i] < floor) return;
    n++;
    for (let k = 0; k < sum.length; k++) sum[k] += b[k];
  });
  const scale = (SIZE * SIZE * 3) / 16;
  return Array.from(sum, (v) => (n && v > 0 ? 10 * Math.log10(v / n / scale) : -120));
}

export function soundOf(chans: ArrayLike<number>[], rate: number): Sound {
  const l = new Loudness(rate, chans.length);
  l.add(chans);
  const lufs = l.integrated();
  const tenths = Float32Array.from(l.tenths);
  const out: Sound = { lufs, peak: toDb(truePeak(chans)), bands: BANDS.map(() => -120), loud: -Infinity, spread: 0, noise: -Infinity, tenths };
  if (!Number.isFinite(lufs)) return out;
  out.bands = octaves(chans, rate);
  // Moments of 0.4 s, unweighted: what a compressor would see.
  const step = Math.round(rate * 0.4);
  const rms: number[] = [];
  for (let at = 0; at < chans[0].length; at += step) {
    let sum = 0;
    const to = Math.min(chans[0].length, at + step);
    for (const c of chans) for (let i = at; i < to; i++) sum += c[i] * c[i];
    if (sum) rms.push(sum / (to - at));
  }
  rms.sort((a, b) => a - b);
  out.loud = 10 * Math.log10(rank(rms, 0.9) || 1e-12);
  const playing = Array.from(windows(tenths, 10), lufsOf)
    .filter((v) => v > lufs - 20)
    .sort((a, b) => a - b);
  if (playing.length) out.spread = rank(playing, 0.95) - rank(playing, 0.1);
  // The quietest twentieth of what isn't digital silence. Only the gaps count
  // (well under the playing), and only if they're all as loud as each other:
  // hiss and hum are steady, and a note dying away isn't.
  const some = Array.from(windows(tenths, 4), lufsOf)
    .filter((v) => v > -100)
    .sort((a, b) => a - b);
  const low = some.length > 20 ? rank(some, 0.05) : -Infinity;
  out.noise = low < lufs - 12 && rank(some, 0.1) - rank(some, 0.02) < 4 ? low : -Infinity;
  return out;
}

export interface Clipping {
  /** How many times the wave was cut flat, and the second of the first. */
  times: number;
  first: number;
}

/**
 * A recording made too loud: the tops of its waves are cut off flat, at one
 * height. Three samples or more at the very top count when the wave ran
 * straight into it; the round top of a slow wave doesn't.
 */
export function clipping(chans: ArrayLike<number>[], rate: number, from = 0, to = chans[0]?.length ?? 0): Clipping {
  let times = 0;
  let first = Infinity;
  for (const x of chans) {
    let top = 0;
    let bottom = 0;
    for (let i = from; i < to; i++) {
      if (x[i] > top) top = x[i];
      else if (x[i] < bottom) bottom = x[i];
    }
    // Both ways are cut at the same height as a rule, but not always (a preamp's own limit).
    for (const m of [top, bottom]) {
      const size = Math.abs(m);
      if (size < 0.05) continue;
      const flat = size * 0.9995;
      const s = Math.sign(m);
      for (let i = from; i < to; i++) {
        if (x[i] * s < flat) continue;
        const a = i;
        let least = size;
        while (i < to && x[i] * s >= flat) least = Math.min(least, x[i++] * s);
        if (i - a < 3 || a === from || i >= to) continue;
        const edge = 0.002 * size + 6 * (size - least);
        if (size - x[a - 1] * s > edge && size - x[i] * s > edge) {
          times++;
          first = Math.min(first, a / rate);
        }
      }
    }
  }
  return { times, first: times ? first : 0 };
}
