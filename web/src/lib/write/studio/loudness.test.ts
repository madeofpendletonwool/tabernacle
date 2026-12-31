import { describe, expect, it } from 'vitest';
import { fromDb, integrated, limit, Loudness, loudnessOf, toDb, truePeak } from './loudness';

const sine = (rate: number, seconds: number, hz: number, db: number, phase = 0) => Float32Array.from({ length: Math.round(rate * seconds) }, (_, i) => fromDb(db) * Math.sin((2 * Math.PI * hz * i) / rate + phase));
/** Faded in and out: a wave that starts out of nowhere really does overshoot between its samples. */
const eased = (x: Float32Array) => x.map((v, i) => v * Math.min(1, i / 2000, (x.length - i) / 2000));
const join = (...parts: Float32Array[]) => {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
const stereo = (x: Float32Array) => [x, x];

describe('loudness, on the reference signals of EBU Tech 3341', () => {
  // The document allows 0.1 LU either way.
  for (const rate of [44100, 48000, 96000]) {
    it(`a 1 kHz tone at −23 and −33 dB, at ${rate}`, () => {
      expect(loudnessOf(stereo(sine(rate, 20, 1000, -23)), rate)).toBeCloseTo(-23, 1);
      expect(loudnessOf(stereo(sine(rate, 20, 1000, -33)), rate)).toBeCloseTo(-33, 1);
    });
  }
  const rate = 48000;
  const run = (...p: [seconds: number, db: number][]) => loudnessOf(stereo(join(...p.map(([s, d]) => sine(rate, s, 1000, d)))), rate);
  it('leaves out what’s well under the rest', () => {
    expect(Math.abs(run([10, -36], [60, -23], [10, -36]) + 23)).toBeLessThan(0.1);
    expect(Math.abs(run([10, -72], [10, -36], [60, -23], [10, -36], [10, -72]) + 23)).toBeLessThan(0.1);
    expect(Math.abs(run([20, -26], [20.1, -20], [20, -26]) + 23)).toBeLessThan(0.1);
  });
  it('one speaker is 3 under two; −3.01 for a full tone in one (BS.1770)', () => {
    expect(loudnessOf([sine(rate, 5, 997, 0)], rate)).toBeCloseTo(-3.01, 1);
    expect(loudnessOf(stereo(sine(rate, 5, 997, 0)), rate)).toBeCloseTo(0, 1);
  });
  it('silence has none, and it comes out the same in pieces', () => {
    expect(loudnessOf(stereo(new Float32Array(rate * 3)), rate)).toBe(-Infinity);
    expect(integrated([])).toBe(-Infinity);
    const x = sine(rate, 7.3, 440, -12);
    const l = new Loudness(rate, 1);
    for (let i = 0; i < x.length; i += 1777) l.add([x], i, Math.min(x.length, i + 1777));
    expect(l.integrated()).toBeCloseTo(loudnessOf([x], rate), 9);
  });
});

describe('true peak', () => {
  const rate = 48000;
  it('finds the top of a wave between its samples (EBU Tech 3341, tests 15 to 19)', () => {
    // At a quarter of the sample rate, 45° in: every sample is 3 dB under the wave's top.
    const x = eased(sine(rate, 1, rate / 4, -6, Math.PI / 4));
    expect(toDb(x.reduce((m, v) => Math.max(m, Math.abs(v)), 0))).toBeCloseTo(-9.01, 1);
    const tp = toDb(truePeak([x]));
    expect(tp).toBeGreaterThan(-6.4);
    expect(tp).toBeLessThan(-5.8);
    for (const [div, phase] of [[4, 0], [6, 60], [8, 67.5]] as const) {
      const p = toDb(truePeak([eased(sine(rate, 1, rate / div, -6, (phase * Math.PI) / 180))]));
      expect(p).toBeGreaterThan(-6.4);
      expect(p).toBeLessThan(-5.8);
    }
  });
  it('is the sample peak for a slow wave, and 0 for nothing', () => {
    expect(toDb(truePeak([sine(rate, 1, 100, -3)]))).toBeCloseTo(-3, 1);
    expect(truePeak([new Float32Array(100)])).toBe(0);
  });
});

describe('the limiter', () => {
  const rate = 48000;
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 1073741824) - 1;
  it('holds the true peak, and leaves what’s under it alone', () => {
    const x = Float32Array.from({ length: rate * 4 }, (_, i) => rnd() * (i > rate && i < rate * 2 ? 1.6 : 0.3));
    const y = Float32Array.from(x, (v) => v * 0.7);
    const [a, b] = [x.slice(), y.slice()];
    const r = limit([a, b], rate, fromDb(-1));
    expect(toDb(truePeak([a, b]))).toBeLessThanOrEqual(-0.999);
    expect(toDb(truePeak([a, b]))).toBeGreaterThan(-1.6);
    expect(r.most).toBeGreaterThan(5);
    // Before the loud second it's as it was, bar the hair of it that's under the ceiling.
    for (let i = 0; i < rate * 0.9; i += 97) expect(a[i]).toBeCloseTo(x[i], 2);
    // The two channels move together.
    for (let i = rate; i < rate * 2; i += 97) if (Math.abs(a[i]) > 0.01) expect(b[i] / a[i]).toBeCloseTo(0.7, 3);
    const quiet = [sine(rate, 1, 200, -6)];
    const was = quiet[0].slice();
    expect(limit(quiet, rate, fromDb(-1))).toEqual({ most: 0, share: 0 });
    expect(quiet[0]).toEqual(was);
  });
  it('a peak in the very first sample too', () => {
    const x = new Float32Array(rate);
    x[0] = 1.5;
    x[1] = -1.4;
    limit([x], rate, 0.5);
    expect(truePeak([x])).toBeLessThanOrEqual(0.5001);
  });
});
