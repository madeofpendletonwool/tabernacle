// A FLAC decoder for the tests (what the encoder writes and nothing more:
// constant, verbatim, fixed and LPC subframes, Rice coding), checking every
// CRC, so the round trip doesn't lean on the encoder's own arithmetic.

export function decodeFlac(b: Uint8Array): { rate: number; bits: number; chans: Int32Array[] } {
  let p = 0; // bit position
  const get = (n: number) => {
    let v = 0;
    for (let i = 0; i < n; i++, p++) v = v * 2 + ((b[p >> 3] >> (7 - (p & 7))) & 1);
    return v;
  };
  const signed = (n: number) => {
    const v = get(n);
    return v >= 2 ** (n - 1) ? v - 2 ** n : v;
  };
  const unary = () => {
    let q = 0;
    while (!get(1)) q++;
    return q;
  };
  const crc = (from: number, to: number, poly: number, width: number) => {
    let c = 0;
    const top = 2 ** (width - 1);
    for (let i = from; i < to; i++) {
      c ^= b[i] << (width - 8);
      for (let k = 0; k < 8; k++) c = c & top ? ((c << 1) ^ poly) & (2 ** width - 1) : (c << 1) & (2 ** width - 1);
    }
    return c;
  };
  if (String.fromCharCode(...b.slice(0, 4)) !== 'fLaC') throw new Error('not FLAC');
  p = 64 + 16 + 16 + 24 + 24;
  const rate = get(20);
  const nch = get(3) + 1;
  const bits = get(5) + 1;
  const total = get(36);
  p = (8 + 34) * 8;
  const chans = Array.from({ length: nch }, () => new Int32Array(total));
  let at = 0;
  let frame = 0;
  while (at < total) {
    const start = p >> 3;
    if (get(16) !== 0xfff8) throw new Error(`no sync in frame ${frame}`);
    const bs = get(4);
    get(4);
    const mode = get(4);
    const depth = get(3);
    if (depth !== (bits === 16 ? 4 : 6)) throw new Error('depth');
    get(1);
    // The frame number, UTF-8 style.
    const lead = get(8);
    let num = lead;
    if (lead >= 0x80) {
      const more = Math.clz32(~(lead << 24)) - 1;
      num = lead & (2 ** (6 - more) - 1);
      for (let k = 0; k < more; k++) num = num * 64 + (get(8) & 0x3f);
    }
    if (num !== frame) throw new Error(`frame ${frame} says ${num}`);
    const n = bs === 0xc ? 4096 : get(16) + 1;
    const c8 = crc(start, p >> 3, 0x07, 8);
    if (get(8) !== c8) throw new Error('header CRC');
    const count = mode >= 8 ? 2 : mode + 1;
    const sub: number[][] = [];
    for (let c = 0; c < count; c++) {
      let bps = bits + ((mode === 8 && c === 1) || (mode === 9 && c === 0) || (mode === 10 && c === 1) ? 1 : 0);
      get(1);
      const type = get(6);
      const wasted = get(1) ? unary() + 1 : 0;
      bps -= wasted;
      const x: number[] = new Array(n);
      if (type === 0) x.fill(signed(bps));
      else if (type === 1) for (let i = 0; i < n; i++) x[i] = signed(bps);
      else {
        const fixed = type < 32;
        const order = fixed ? type & 7 : (type & 31) + 1;
        for (let i = 0; i < order; i++) x[i] = signed(bps);
        let coefs = [[], [1], [2, -1], [3, -3, 1], [4, -6, 4, -1]][order] ?? [];
        let shift = 0;
        if (!fixed) {
          const prec = get(4) + 1;
          shift = signed(5);
          coefs = Array.from({ length: order }, () => signed(prec));
        }
        if (get(2) !== 1) throw new Error('Rice method');
        const po = get(4);
        let i = order;
        for (let part = 0; part < 1 << po; part++) {
          const m = get(5);
          for (const end = (part + 1) * (n >> po); i < end; i++) {
            const u = unary() * 2 ** m + get(m);
            const e = u % 2 ? -(u + 1) / 2 : u / 2;
            let s = 0;
            for (let k = 0; k < order; k++) s += coefs[k] * x[i - 1 - k];
            x[i] = e + Math.floor(s / 2 ** shift);
          }
        }
      }
      sub.push(wasted ? x.map((v) => v * 2 ** wasted) : x);
    }
    p = Math.ceil(p / 8) * 8;
    const c16 = crc(start, p >> 3, 0x8005, 16);
    if (get(16) !== c16) throw new Error(`CRC of frame ${frame}`);
    for (let i = 0; i < n; i++) {
      let l = sub[0][i];
      let r = sub[1]?.[i];
      if (mode === 8) r = l - r;
      else if (mode === 9) l = r + l;
      else if (mode === 10) {
        const m = l * 2 + (r & 1);
        l = (m + r) / 2;
        r = (m - r) / 2;
      }
      chans[0][at + i] = l;
      if (nch > 1) chans[1][at + i] = r;
    }
    at += n;
    frame++;
  }
  return { rate, bits, chans };
}
