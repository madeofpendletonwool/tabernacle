import { describe, expect, it } from 'vitest';
import { clipping, octaves, soundOf } from './sound';

const rate = 48000;
let seed = 11;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 1073741824) - 1;
const make = (seconds: number, f: (t: number) => number) => Float32Array.from({ length: Math.round(rate * seconds) }, (_, i) => f(i / rate));
const tone = (hz: number, g: number) => (t: number) => g * Math.sin(2 * Math.PI * hz * t);
const note = (t: number) => tone(196, 0.5)(t) + tone(392, 0.25)(t) + tone(1100, 0.1)(t);

describe('a recording made too loud', () => {
  const cut = (x: Float32Array, at: number) => x.map((v) => Math.max(-at, Math.min(at, v)));
  it('is found, wherever its ceiling was, and when it first happens', () => {
    const loud = make(4, (t) => note(t) * (t > 2 ? 2 : 0.5));
    const c = clipping([cut(loud, 1)], rate);
    expect(c.times).toBeGreaterThan(100);
    expect(c.first).toBeGreaterThanOrEqual(2);
    expect(c.first).toBeLessThan(2.05);
    // Turned down after it was cut, and through 16 bits.
    expect(clipping([cut(loud, 1).map((v) => Math.round(v * 0.4 * 32767) / 32768)], rate).times).toBeGreaterThan(100);
    // Only the part that's played counts.
    expect(clipping([cut(loud, 1)], rate, 0, rate * 1.9).times).toBe(0);
  });
  it('isn’t a wave with a round top, however slow or loud, nor noise', () => {
    for (const hz of [31, 41.2, 60, 110, 440, 3000]) {
      expect(clipping([make(2, tone(hz, 1))], rate).times, `${hz} Hz`).toBe(0);
      expect(clipping([make(2, tone(hz, 0.98)).map((v) => Math.round(v * 32767) / 32768)], rate).times, `${hz} Hz in 16 bits`).toBe(0);
    }
    expect(clipping([make(2, note)], rate).times).toBe(0);
    expect(clipping([make(2, () => rnd() * 0.9)], rate).times).toBe(0);
    expect(clipping([new Float32Array(1000)], rate).times).toBe(0);
  });
});

describe('what’s in a recording', () => {
  it('where its sound sits', () => {
    const b = octaves([make(3, (t) => tone(250, 0.5)(t) + tone(4000, 0.05)(t))], rate);
    expect(b[2]).toBeCloseTo(-9.03, 0);
    expect(b[2] - b[6]).toBeCloseTo(20, 0);
    expect(b[4]).toBeLessThan(-60);
  });
  it('the noise in its gaps, how even it is, and nothing made up for silence', () => {
    const s = soundOf([make(12, (t) => (t % 3 < 2 ? note(t) * (t < 6 ? 0.25 : 1) : 0) + rnd() * 0.002)], rate);
    expect(s.noise).toBeGreaterThan(-62);
    expect(s.noise).toBeLessThan(-52);
    expect(s.spread).toBeGreaterThan(8);
    expect(soundOf([make(6, note)], rate)).toMatchObject({ noise: -Infinity });
    expect(soundOf([make(6, note)], rate).spread).toBeLessThan(1);
    expect(soundOf([new Float32Array(rate)], rate).lufs).toBe(-Infinity);
  });
});
