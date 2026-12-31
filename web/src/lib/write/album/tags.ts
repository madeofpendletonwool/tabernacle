// The labels in an exported file: title, artist, album, track number, year
// and cover, the way each format keeps them. MP3 has ID3 (version 2.3, which
// everything reads), FLAC its own comments and picture, WAV a list of its
// own plus the same ID3 for players that look there. Pure; the audio itself
// passes through untouched, so changing a title never means encoding again.

export interface Tags {
  title: string;
  artist: string;
  album: string;
  /** From 1. */
  track: number;
  of: number;
  year?: number;
  /** A JPEG. */
  cover?: Uint8Array<ArrayBuffer>;
  /** Its size in pixels. */
  coverSize?: [number, number];
}

type Bytes = Uint8Array<ArrayBuffer>;

export function concat(parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const utf8 = (s: string) => new TextEncoder().encode(s);
const be32 = (n: number) => Uint8Array.of(n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
const le32 = (n: number) => Uint8Array.of(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, n >>> 24);

/** UTF-16 with its mark, as ID3v2.3 wants anything past plain letters. */
function utf16(s: string): Bytes {
  const out = new Uint8Array(2 + s.length * 2);
  out[0] = 0xff;
  out[1] = 0xfe;
  for (let i = 0; i < s.length; i++) {
    out[2 + i * 2] = s.charCodeAt(i) & 255;
    out[3 + i * 2] = s.charCodeAt(i) >> 8;
  }
  return out;
}

export function id3(t: Tags): Bytes {
  const frame = (id: string, body: Uint8Array[]) => {
    const b = concat(body);
    return concat([ascii(id), be32(b.length), Uint8Array.of(0, 0), b]);
  };
  const text = (id: string, v: string) => (v ? [frame(id, /^[\x20-\x7e]*$/.test(v) ? [Uint8Array.of(0), ascii(v)] : [Uint8Array.of(1), utf16(v)])] : []);
  const frames = concat([
    ...text('TIT2', t.title),
    ...text('TPE1', t.artist),
    ...text('TPE2', t.artist),
    ...text('TALB', t.album),
    ...text('TRCK', `${t.track}/${t.of}`),
    ...text('TYER', t.year ? String(t.year) : ''),
    ...(t.cover ? [frame('APIC', [Uint8Array.of(0), ascii('image/jpeg'), Uint8Array.of(0, 3, 0), t.cover])] : []),
  ]);
  const n = frames.length;
  return concat([ascii('ID3'), Uint8Array.of(3, 0, 0, (n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127), frames]);
}

/** A FLAC file's start, labelled: `head` is flacHeader's 42 bytes. */
export function flacTagged(head: Uint8Array, t: Tags): Bytes {
  const info = Uint8Array.from(head);
  info[4] = 0; // more follows
  const entry = (s: string) => {
    const b = utf8(s);
    return concat([le32(b.length), b]);
  };
  const list = [
    ['TITLE', t.title],
    ['ARTIST', t.artist],
    ['ALBUMARTIST', t.artist],
    ['ALBUM', t.album],
    ['TRACKNUMBER', String(t.track)],
    ['TRACKTOTAL', String(t.of)],
    ['DATE', t.year ? String(t.year) : ''],
  ].filter(([, v]) => v);
  const comments = concat([entry('Tabernacle'), le32(list.length), ...list.map(([k, v]) => entry(`${k}=${v}`))]);
  const block = (type: number, body: Uint8Array, last: boolean) => concat([Uint8Array.of(type | (last ? 0x80 : 0), body.length >> 16, (body.length >> 8) & 255, body.length & 255), body]);
  const out = [info, block(4, comments, !t.cover)];
  if (t.cover) {
    const mime = ascii('image/jpeg');
    const [w, h] = t.coverSize ?? [0, 0];
    out.push(block(6, concat([be32(3), be32(mime.length), mime, be32(0), be32(w), be32(h), be32(w || h ? 24 : 0), be32(0), be32(t.cover.length), t.cover]), true));
  }
  return concat(out);
}

/** What goes after a WAV file's samples: its own list, then ID3. (Add its length to the size in the header.) */
export function wavTail(t: Tags): Bytes {
  const chunk = (id: string, body: Uint8Array) => concat([ascii(id), le32(body.length), body, new Uint8Array(body.length % 2)]);
  const z = (s: string) => concat([utf8(s), new Uint8Array(1)]);
  const info = [
    ['INAM', t.title],
    ['IART', t.artist],
    ['IPRD', t.album],
    ['ITRK', String(t.track)],
    ['ICRD', t.year ? String(t.year) : ''],
  ].filter(([, v]) => v);
  return concat([chunk('LIST', concat([ascii('INFO'), ...info.map(([k, v]) => chunk(k, z(v)))])), chunk('id3 ', id3(t))]);
}

/** The header again, with what follows the samples counted in. */
export function wavHead(head: Uint8Array, tail: number): Bytes {
  const out = Uint8Array.from(head);
  const v = new DataView(out.buffer);
  v.setUint32(4, v.getUint32(4, true) + tail, true);
  return out;
}
