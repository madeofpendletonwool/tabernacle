// A small FLAC encoder (no dependency, no licence to carry): lossless, about
// half the size of WAV for a guitar or a voice, played by every browser and
// DAW. 16 or 24 bits, mono or stereo, fixed 4096-sample blocks; each block
// takes the cheapest of the fixed predictors and an order-8 linear one, with
// partitioned Rice coding and mid/side stereo. Samples that only use the top
// 16 of 24 bits (many microphones deliver just that) are found and stored as
// 16 ("wasted bits"), so keeping 24 bits costs nothing when there's nothing
// there. Streams: a block in, a frame out, so a long take never sits in
// memory whole.
//
// Format: RFC 9639.

const BLOCK = 4096;
const LPC_ORDER = 8;
const LPC_BITS = 13;
const MAX_PARTITION = 6;

class Bits {
  buf = new Uint8Array(1 << 16);
  n = 0;
  private acc = 0;
  private free = 8;

  private grow(k: number) {
    if (this.n + k <= this.buf.length) return;
    const b = new Uint8Array(Math.max(this.buf.length * 2, this.n + k));
    b.set(this.buf);
    this.buf = b;
  }

  reset() {
    this.n = 0;
    this.acc = 0;
    this.free = 8;
  }

  /** The low `bits` (0..32) of v. */
  put(v: number, bits: number) {
    this.grow(8);
    while (bits > 0) {
      const take = Math.min(bits, this.free);
      const part = (v >>> (bits - take)) & ((1 << take) - 1);
      this.acc = (this.acc << take) | part;
      this.free -= take;
      bits -= take;
      if (!this.free) {
        this.buf[this.n++] = this.acc;
        this.acc = 0;
        this.free = 8;
      }
    }
  }

  /** q zeros, then a one. */
  unary(q: number) {
    while (q >= 24) {
      this.put(0, 24);
      q -= 24;
    }
    this.put(1, q + 1);
  }

  align() {
    if (this.free < 8) this.put(0, this.free);
  }
}

const CRC8 = new Uint8Array(256);
const CRC16 = new Uint16Array(256);
for (let i = 0; i < 256; i++) {
  let a = i;
  let b = i << 8;
  for (let k = 0; k < 8; k++) {
    a = a & 0x80 ? (a << 1) ^ 0x07 : a << 1;
    b = b & 0x8000 ? (b << 1) ^ 0x8005 : b << 1;
  }
  CRC8[i] = a;
  CRC16[i] = b;
}

export interface FlacFormat {
  sampleRate: number;
  channels: 1 | 2;
  bits: 16 | 24;
}

/** The file's header; `samples` a channel must be right (rewrite it at the end if it wasn't known). */
export function flacHeader(f: FlacFormat, samples: number): Uint8Array {
  const b = new Bits();
  for (const c of 'fLaC') b.put(c.charCodeAt(0), 8);
  b.put(0x80, 8); // the last metadata block: STREAMINFO
  b.put(34, 24);
  b.put(BLOCK, 16);
  b.put(BLOCK, 16);
  b.put(0, 24);
  b.put(0, 24);
  b.put(f.sampleRate, 20);
  b.put(f.channels - 1, 3);
  b.put(f.bits - 1, 5);
  b.put(Math.floor(samples / 2 ** 32), 4);
  b.put(samples >>> 0, 32);
  for (let i = 0; i < 4; i++) b.put(0, 32); // no MD5 (0 = not given); each frame has its CRC
  return b.buf.slice(0, b.n);
}

interface Coded {
  kind: 'constant' | 'verbatim' | 'fixed' | 'lpc';
  order: number;
  bits: number;
  residual: Int32Array;
  coefs: number[];
  shift: number;
  porder: number;
  params: number[];
}

export class FlacEncoder {
  readonly block = BLOCK;
  private frame = 0;
  private out = new Bits();
  private window = new Float64Array(0);

  constructor(private f: FlacFormat) {}

  /** One frame: up to BLOCK samples a channel (fewer only for the last). */
  encode(chans: Int32Array[]): Uint8Array {
    const n = chans[0].length;
    const { bits } = this.f;
    let mode = this.f.channels - 1;
    let subs: { x: Int32Array; bits: number }[] = chans.map((x) => ({ x, bits }));
    if (chans.length === 2) {
      const [l, r] = chans;
      const mid = new Int32Array(n);
      const side = new Int32Array(n);
      for (let i = 0; i < n; i++) {
        side[i] = l[i] - r[i];
        mid[i] = (l[i] + r[i]) >> 1;
      }
      const [cl, cr, cm, cs] = [l, r, mid, side].map(roughCost);
      const costs = [cl + cr, cl + cs, cs + cr, cm + cs];
      const best = costs.indexOf(Math.min(...costs));
      if (best) {
        mode = 7 + best; // 8 left/side, 9 side/right, 10 mid/side
        const s = { x: side, bits: bits + 1 };
        subs = best === 1 ? [{ x: l, bits }, s] : best === 2 ? [s, { x: r, bits }] : [{ x: mid, bits }, s];
      }
    }
    const b = this.out;
    b.reset();
    b.put(0xfff8, 16);
    b.put(n === BLOCK ? 0xc : 0x7, 4);
    b.put(0, 4); // sample rate: as the header says
    b.put(mode, 4);
    b.put(bits === 16 ? 4 : 6, 3);
    b.put(0, 1);
    utf8(b, this.frame++);
    if (n !== BLOCK) b.put(n - 1, 16);
    let c8 = 0;
    for (let i = 0; i < b.n; i++) c8 = CRC8[c8 ^ b.buf[i]];
    b.put(c8, 8);
    for (const s of subs) this.subframe(b, s.x, s.bits);
    b.align();
    let c16 = 0;
    for (let i = 0; i < b.n; i++) c16 = ((c16 << 8) ^ CRC16[(c16 >> 8) ^ b.buf[i]]) & 0xffff;
    b.put(c16, 16);
    return b.buf.slice(0, b.n);
  }

  private subframe(b: Bits, x: Int32Array, bps: number) {
    const n = x.length;
    // Low bits nobody uses.
    let or = 0;
    let same = true;
    for (let i = 0; i < n; i++) {
      or |= x[i];
      if (x[i] !== x[0]) same = false;
    }
    let wasted = 0;
    if (or && !(or & 1)) {
      wasted = 31 - Math.clz32(or & -or);
      const y = new Int32Array(n);
      for (let i = 0; i < n; i++) y[i] = x[i] >> wasted;
      x = y;
      bps -= wasted;
    }
    const c = same ? { kind: 'constant' as const, order: 0 } : this.best(x, bps);
    const type = c.kind === 'constant' ? 0 : c.kind === 'verbatim' ? 1 : c.kind === 'fixed' ? 8 | c.order : 32 | (c.order - 1);
    b.put(0, 1);
    b.put(type, 6);
    if (wasted) {
      b.put(1, 1);
      b.unary(wasted - 1);
    } else b.put(0, 1);
    if (c.kind === 'constant') return b.put(x[0], bps);
    if (c.kind === 'verbatim') {
      for (let i = 0; i < n; i++) b.put(x[i], bps);
      return;
    }
    const k = c as Coded;
    for (let i = 0; i < k.order; i++) b.put(x[i], bps);
    if (k.kind === 'lpc') {
      b.put(LPC_BITS - 1, 4);
      b.put(k.shift, 5);
      for (const q of k.coefs) b.put(q, LPC_BITS);
    }
    b.put(1, 2); // Rice with 5-bit parameters
    b.put(k.porder, 4);
    const size = n >> k.porder;
    let i = k.order;
    for (let p = 0; p < 1 << k.porder; p++) {
      const m = k.params[p];
      b.put(m, 5);
      const end = (p + 1) * size;
      for (; i < end; i++) {
        const v = k.residual[i];
        const u = v >= 0 ? v * 2 : -v * 2 - 1;
        b.unary(Math.floor(u / 2 ** m));
        if (m) b.put(u >>> 0, m);
      }
    }
  }

  private best(x: Int32Array, bps: number): Coded {
    const n = x.length;
    const verbatim: Coded = { kind: 'verbatim', order: 0, bits: n * bps, residual: x, coefs: [], shift: 0, porder: 0, params: [] };
    // The fixed predictor whose residual is smallest.
    let order = 0;
    let least = Infinity;
    const sums = [0, 0, 0, 0, 0];
    let [d1, d2, d3, d4] = [0, 0, 0, 0];
    for (let i = 0; i < n; i++) {
      const e0 = x[i];
      const e1 = e0 - d1;
      const e2 = e1 - d2;
      const e3 = e2 - d3;
      const e4 = e3 - d4;
      d1 = e0;
      d2 = e1;
      d3 = e2;
      d4 = e3;
      if (i < 4) continue;
      sums[0] += Math.abs(e0);
      sums[1] += Math.abs(e1);
      sums[2] += Math.abs(e2);
      sums[3] += Math.abs(e3);
      sums[4] += Math.abs(e4);
    }
    sums.forEach((s, k) => {
      if (s < least && k < n) {
        least = s;
        order = k;
      }
    });
    let res = x;
    for (let k = 0; k < order; k++) {
      const y = new Int32Array(n);
      for (let i = k + 1; i < n; i++) y[i] = res[i] - res[i - 1];
      res = y;
    }
    const cands: Coded[] = [verbatim, rice({ kind: 'fixed', order, bits: order * bps, residual: res, coefs: [], shift: 0, porder: 0, params: [] })];
    if (n > 64) {
      const l = this.lpc(x, bps);
      if (l) cands.push(l);
    }
    return cands.reduce((a, c) => (c.bits < a.bits ? c : a));
  }

  private lpc(x: Int32Array, bps: number): Coded | null {
    const n = x.length;
    if (this.window.length !== n) {
      // Tukey: flat, with cosine ends.
      const taper = Math.max(1, Math.floor(n / 8));
      this.window = Float64Array.from({ length: n }, (_, i) => {
        const e = Math.min(i, n - 1 - i);
        return e >= taper ? 1 : 0.5 - 0.5 * Math.cos((Math.PI * e) / taper);
      });
    }
    const w = new Float64Array(n);
    for (let i = 0; i < n; i++) w[i] = x[i] * this.window[i];
    const r = new Float64Array(LPC_ORDER + 1);
    for (let k = 0; k <= LPC_ORDER; k++) {
      let s = 0;
      for (let i = k; i < n; i++) s += w[i] * w[i - k];
      r[k] = s;
    }
    if (!(r[0] > 0)) return null;
    // Levinson–Durbin.
    const a = new Float64Array(LPC_ORDER);
    let err = r[0] * (1 + 1e-9);
    for (let i = 0; i < LPC_ORDER; i++) {
      let k = r[i + 1];
      for (let j = 0; j < i; j++) k -= a[j] * r[i - j];
      k /= err;
      const prev = a.slice(0, i);
      a[i] = k;
      for (let j = 0; j < i; j++) a[j] = prev[j] - k * prev[i - 1 - j];
      err *= 1 - k * k;
      if (!(err > 0)) return null;
    }
    const top = Math.max(...Array.from(a, Math.abs));
    if (!(top > 0) || !Number.isFinite(top)) return null;
    const lim = 2 ** (LPC_BITS - 1) - 1;
    let shift = Math.min(15, LPC_BITS - 2 - Math.floor(Math.log2(top)));
    if (shift < 0) return null;
    if (Math.round(top * 2 ** shift) > lim) shift--;
    if (shift < 0) return null;
    const q: number[] = [];
    let carry = 0;
    for (let i = 0; i < LPC_ORDER; i++) {
      const v = a[i] * 2 ** shift + carry;
      const t = Math.max(-lim - 1, Math.min(lim, Math.round(v)));
      carry = v - t;
      q.push(t);
    }
    const res = new Int32Array(n);
    const div = 2 ** shift;
    const [q0, q1, q2, q3, q4, q5, q6, q7] = q;
    for (let i = LPC_ORDER; i < n; i++) {
      // Up to 25 + 13 + 3 bits: exact in a double.
      const s = q0 * x[i - 1] + q1 * x[i - 2] + q2 * x[i - 3] + q3 * x[i - 4] + q4 * x[i - 5] + q5 * x[i - 6] + q6 * x[i - 7] + q7 * x[i - 8];
      const d = x[i] - Math.floor(s / div);
      if (d > 0x3fffffff || d < -0x3fffffff) return null;
      res[i] = d;
    }
    return rice({ kind: 'lpc', order: LPC_ORDER, bits: LPC_ORDER * (bps + LPC_BITS) + 9, residual: res, coefs: q, shift, porder: 0, params: [] });
  }
}

/** A quick guess at a channel's size: its second difference. */
function roughCost(x: Int32Array): number {
  let s = 0;
  for (let i = 2; i < x.length; i++) s += Math.abs(x[i] - 2 * x[i - 1] + x[i - 2]);
  return x.length * Math.log2(1 + s / x.length);
}

/** Picks the partitions and Rice parameters, and adds up the size. */
function rice(c: Coded): Coded {
  const n = c.residual.length;
  let top = 0;
  while (top < MAX_PARTITION && n % (1 << (top + 1)) === 0 && n >> (top + 1) > c.order) top++;
  // Sums of the folded residual in the finest partitions, joined for coarser ones.
  let sums = new Float64Array(1 << top);
  const size = n >> top;
  for (let i = c.order; i < n; i++) {
    const v = c.residual[i];
    sums[Math.floor(i / size)] += v >= 0 ? 2 * v : -2 * v - 1;
  }
  let best = Infinity;
  for (let p = top; p >= 0; p--) {
    const len = n >> p;
    let bits = 0;
    const params: number[] = [];
    for (let k = 0; k < sums.length; k++) {
      const m = len - (k ? 0 : c.order);
      const mean = sums[k] / Math.max(1, m);
      const k0 = Math.min(29, Math.max(0, Math.floor(Math.log2(mean + 1))));
      // bits ≈ m·(1 + k) + Σ u / 2^k
      let kb = k0;
      let cost = Infinity;
      for (let t = Math.max(0, k0 - 1); t <= k0 + 1; t++) {
        const b = m * (1 + t) + (sums[k] - (m * (2 ** t - 1)) / 2) / 2 ** t;
        if (b < cost) {
          cost = b;
          kb = t;
        }
      }
      params.push(kb);
      bits += 5 + Math.max(m * (1 + kb), cost);
    }
    if (bits < best) {
      best = bits;
      c.porder = p;
      c.params = params;
    }
    if (p) {
      const up = new Float64Array(sums.length / 2);
      for (let k = 0; k < up.length; k++) up[k] = sums[2 * k] + sums[2 * k + 1];
      sums = up;
    }
  }
  c.bits += best + 6;
  return c;
}

function utf8(b: Bits, v: number) {
  if (v < 0x80) return b.put(v, 8);
  let more = 1;
  while (v >= 2 ** (6 * more + (6 - more))) more++;
  b.put((0xff00 >> (more + 1)) & 0xff | Math.floor(v / 2 ** (6 * more)), 8);
  for (let k = more - 1; k >= 0; k--) b.put(0x80 | (Math.floor(v / 2 ** (6 * k)) & 0x3f), 8);
}

/** Float samples to whole numbers of `bits` bits: a 16-bit source comes back exactly. */
export function toInts(x: Float32Array, bits: 16 | 24, stride = 1, offset = 0): Int32Array {
  const n = Math.floor((x.length - offset + stride - 1) / stride);
  const out = new Int32Array(n);
  const s = 2 ** (bits - 1);
  for (let i = 0, k = offset; i < n; i++, k += stride) out[i] = Math.max(-s, Math.min(s - 1, Math.round(x[k] * s)));
  return out;
}

/** Encodes whole channels at once (exports, tests). */
export function encodeFlac(chans: Float32Array[], sampleRate: number, bits: 16 | 24 = 24): Uint8Array[] {
  const f: FlacFormat = { sampleRate, channels: chans.length as 1 | 2, bits };
  const enc = new FlacEncoder(f);
  const out = [flacHeader(f, chans[0].length)];
  for (let i = 0; i < chans[0].length; i += BLOCK) out.push(enc.encode(chans.map((c) => toInts(c.subarray(i, i + BLOCK), bits))));
  return out;
}
