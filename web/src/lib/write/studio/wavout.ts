// WAV at 16 or 24 bits, built in pieces so a long song isn't held twice.
// 16-bit gets triangular dither, or the quiet end of a fade would grain.

export function wavHeader(channels: number, rate: number, bits: 16 | 24, frames: number): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(44);
  const v = new DataView(b.buffer);
  const str = (o: number, s: string) => [...s].forEach((c, i) => (b[o + i] = c.charCodeAt(0)));
  const align = (channels * bits) / 8;
  str(0, 'RIFF');
  v.setUint32(4, 36 + frames * align, true);
  str(8, 'WAVEfmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, channels, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * align, true);
  v.setUint16(32, align, true);
  v.setUint16(34, bits, true);
  str(36, 'data');
  v.setUint32(40, frames * align, true);
  return b;
}

export function wavParts(chans: Float32Array[], rate: number, bits: 16 | 24, dither = bits === 16): Uint8Array<ArrayBuffer>[] {
  const n = chans[0].length;
  const ch = chans.length;
  const out = [wavHeader(ch, rate, bits, n)];
  const step = 65536;
  const full = bits === 16 ? 32768 : 8388608;
  for (let from = 0; from < n; from += step) {
    const to = Math.min(n, from + step);
    const b = new Uint8Array((to - from) * ch * (bits / 8));
    let o = 0;
    for (let i = from; i < to; i++)
      for (let c = 0; c < ch; c++) {
        const x = chans[c][i] * full;
        const s = Math.max(-full, Math.min(full - 1, Math.round(x + (dither && x ? Math.random() - Math.random() : 0))));
        b[o++] = s & 0xff;
        b[o++] = (s >> 8) & 0xff;
        if (bits === 24) b[o++] = (s >> 16) & 0xff;
      }
    out.push(b);
  }
  return out;
}
