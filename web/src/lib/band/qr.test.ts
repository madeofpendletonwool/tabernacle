import { describe, expect, it } from 'vitest';
import { encodeQR, qrPath } from './qr';

// Read the 15-bit format field back from around the top-left finder.
function formatBits(m: boolean[][]): number {
  const coords: [number, number][] = [];
  for (let i = 0; i <= 5; i++) coords.push([8, i]);
  coords.push([8, 7], [8, 8], [7, 8]);
  for (let i = 9; i < 15; i++) coords.push([14 - i, 8]);
  let v = 0;
  coords.forEach(([x, y], i) => (v |= (m[y][x] ? 1 : 0) << i));
  return v;
}

function bch(data: number): number {
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | rem) ^ 0x5412;
}

describe('QR encoder', () => {
  it('picks the smallest version that fits', () => {
    expect(encodeQR('hi').length).toBe(21); // version 1
    expect(encodeQR('https://tabernacle.example.com/join/ABC234').length).toBe(29); // version 3 (42 bytes fills it at level M)
    expect(encodeQR('x'.repeat(150)).length).toBe(49); // version 8
    expect(encodeQR('x'.repeat(200)).length).toBe(57); // version 10, with version info
    expect(() => encodeQR('x'.repeat(400))).toThrow();
  });

  it('draws finders, timing and a valid format field (level M)', () => {
    for (const text of ['hi', 'https://tabernacle.example.com/join/ABC234', 'x'.repeat(150), 'x'.repeat(200)]) {
      const m = encodeQR(text);
      const n = m.length;
      for (const [cx, cy] of [
        [3, 3],
        [n - 4, 3],
        [3, n - 4],
      ]) {
        expect(m[cy][cx]).toBe(true); // centre
        expect(m[cy][cx - 2]).toBe(false); // white ring
        expect(m[cy][cx - 3]).toBe(true); // outer ring
      }
      for (let i = 8; i < n - 8; i++) {
        expect(m[6][i]).toBe(i % 2 === 0);
        expect(m[i][6]).toBe(i % 2 === 0);
      }
      const f = formatBits(m);
      const mask = [...Array(8).keys()].find((k) => bch(k) === f); // M = 00, then the mask
      expect(mask).toBeDefined();
      expect(m[n - 8][8]).toBe(true); // the dark module
    }
  });

  it('renders as one path of runs', () => {
    const p = qrPath([
      [true, true, false],
      [false, true, false],
      [false, false, false],
    ]);
    expect(p).toBe('M0 0h2v1h-2zM1 1h1v1h-1z');
  });
});
