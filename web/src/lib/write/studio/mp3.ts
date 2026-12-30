// MP3 through lamejs (LAME in JavaScript, LGPL-3.0: used unmodified, as a
// file of its own that loads the first time something's exported as MP3;
// its licence is served next to it at /licenses/lamejs.txt).

export async function encodeMp3(chans: Float32Array[], rate: number, kbps: number, progress?: (x: number) => void): Promise<Uint8Array<ArrayBuffer>[]> {
  const { Mp3Encoder } = await import('@breezystack/lamejs');
  const enc = new Mp3Encoder(chans.length, rate, kbps);
  const out: Uint8Array<ArrayBuffer>[] = [];
  const n = chans[0].length;
  const block = 1152 * 40;
  const int = (x: Float32Array) => Int16Array.from(x, (v) => Math.max(-32768, Math.min(32767, Math.round(v * 32767))));
  for (let i = 0; i < n; i += block) {
    const part = chans.map((c) => int(c.subarray(i, i + block)));
    const b = enc.encodeBuffer(part[0], part[1]);
    if (b.length) out.push(Uint8Array.from(b));
    progress?.(Math.min(1, (i + block) / n));
  }
  const end = enc.flush();
  if (end.length) out.push(Uint8Array.from(end));
  return out;
}
