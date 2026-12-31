// A zip of files that are already as small as they get (audio), stored as
// they are: made of the files on disk rather than of copies in memory, so an
// album's worth can be bigger than what a phone could hold.

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

export function crc32(b: Uint8Array, crc = 0): number {
  let c = ~crc;
  for (let i = 0; i < b.length; i++) c = TABLE[(c ^ b[i]) & 255] ^ (c >>> 8);
  return ~c >>> 0;
}

/** Read a piece at a time. */
export async function crcOf(blob: Blob, check?: () => void): Promise<number> {
  let c = 0;
  for (let at = 0; at < blob.size; at += 4 << 20) {
    check?.();
    c = crc32(new Uint8Array(await blob.slice(at, at + (4 << 20)).arrayBuffer()), c);
  }
  return c;
}

export interface ZipEntry {
  name: string;
  blob: Blob;
  crc: number;
}

const MOST = 0xffffffff;

/** Names are UTF-8. Up to 4 GB, the most a plain zip holds. */
export function zipOf(files: ZipEntry[], at: Date): Blob {
  const time = (at.getHours() << 11) | (at.getMinutes() << 5) | (at.getSeconds() >> 1);
  const date = ((Math.max(1980, at.getFullYear()) - 1980) << 9) | ((at.getMonth() + 1) << 5) | at.getDate();
  const parts: BlobPart[] = [];
  const list: Uint8Array<ArrayBuffer>[] = [];
  let pos = 0;
  for (const f of files) {
    const name = new TextEncoder().encode(f.name);
    if (pos + f.blob.size + 1e6 > MOST) throw new Error('That’s over 4 GB: export one format at a time.');
    const common = (v: DataView, o: number) => {
      v.setUint16(o, 20, true);
      v.setUint16(o + 2, 0x0800, true);
      v.setUint16(o + 4, 0, true);
      v.setUint16(o + 6, time, true);
      v.setUint16(o + 8, date, true);
      v.setUint32(o + 10, f.crc, true);
      v.setUint32(o + 14, f.blob.size, true);
      v.setUint32(o + 18, f.blob.size, true);
      v.setUint16(o + 22, name.length, true);
    };
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    common(lv, 4);
    local.set(name, 30);
    const central = new Uint8Array(46 + name.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    common(cv, 6);
    cv.setUint32(42, pos, true);
    central.set(name, 46);
    parts.push(local, f.blob);
    list.push(central);
    pos += local.length + f.blob.size;
  }
  const size = list.reduce((n, c) => n + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, size, true);
  ev.setUint32(16, pos, true);
  return new Blob([...parts, ...list, end], { type: 'application/zip' });
}
