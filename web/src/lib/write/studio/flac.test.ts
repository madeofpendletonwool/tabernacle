import { describe, expect, it } from 'vitest';
import { decodeFlac } from './flac.fixture';
import { encodeFlac, toInts } from './flac';

const join = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
let seed = 7;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1;
const pluck = (sec: number, hz: number, noise = 1e-4) =>
  Float32Array.from({ length: Math.round(48000 * sec) }, (_, i) => {
    const t = (i / 48000) % 0.5;
    let v = 0;
    for (let h = 1; h < 9; h++) v += Math.sin(2 * Math.PI * hz * h * t) * Math.exp(-t * (3 + h)) / h;
    return 0.3 * v + noise * rnd();
  });

function roundTrip(chans: Float32Array[], bits: 16 | 24) {
  const file = join(encodeFlac(chans, 48000, bits));
  const d = decodeFlac(file);
  expect([d.rate, d.bits, d.chans.length]).toEqual([48000, bits, chans.length]);
  chans.forEach((c, i) => expect(Buffer.compare(Buffer.from(d.chans[i].buffer), Buffer.from(toInts(c, bits).buffer))).toBe(0));
  return file.length / (chans.length * chans[0].length * (bits / 8));
}

describe('FLAC encoder', () => {
  it('comes back sample for sample: 24-bit mono, a partial last block, more than 128 frames', () => {
    const ratio = roundTrip([pluck(12.3, 110)], 24);
    expect(ratio).toBeLessThan(0.62);
  });
  it('stereo in every mode: the same, opposite, one side silent, unrelated', () => {
    const a = pluck(0.6, 196);
    const b = pluck(0.6, 330);
    expect(roundTrip([a, a], 24)).toBeLessThan(0.36);
    roundTrip([a, a.map((v) => -v)], 24);
    roundTrip([a, new Float32Array(a.length)], 24);
    roundTrip([new Float32Array(a.length), a], 16);
    roundTrip([a, b], 24);
    roundTrip([a, a.map((v, i) => 0.8 * v + 0.05 * b[i])], 24);
  });
  it('extremes: silence, full scale, noise, clipping, one sample', () => {
    roundTrip([new Float32Array(9000)], 24);
    roundTrip([Float32Array.from({ length: 9000 }, (_, i) => (i & 1 ? 1 : -1))], 24);
    roundTrip([Float32Array.from({ length: 9000 }, rnd), Float32Array.from({ length: 9000 }, rnd)], 24);
    roundTrip([Float32Array.from({ length: 5000 }, () => 4 * rnd())], 16);
    roundTrip([Float32Array.of(0.5)], 24);
    roundTrip([Float32Array.from({ length: 4100 }, (_, i) => (i === 4000 ? 1 : 0))], 24);
  });
  it('a 16-bit source kept at 24 bits costs about what 16 would', () => {
    const x = pluck(3, 146).map((v) => Math.round(v * 32768) / 32768);
    const at24 = join(encodeFlac([x], 48000, 24)).length;
    const at16 = join(encodeFlac([x], 48000, 16)).length;
    expect(at24 / at16).toBeLessThan(1.01);
    roundTrip([x], 24);
  });
});
