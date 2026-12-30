// The arrangement as a Standard MIDI File (format 1): a conductor track
// (tempo map, time signatures, section markers, the song's name), then a
// track per part: guitar, each riff lane, bass, keys (General MIDI programs),
// drums and percussion on channel 10 (GM drum notes). Lyrics go on the
// first track as lyric meta events (one a word or group of words, where the
// draft's lines land). The tempo comes from the tempo map, a cell at a time
// in gradual changes and held bars, so a sequencer plays it in the same
// time as the jam. A small reader (readMidi) is here too, for the tests.

import { vlq } from '../../listen/midi';
import type { XSong } from './song';

export const PPQ = 480;

const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u16 = (n: number) => [(n >>> 8) & 255, n & 255];
const text = (s: string) => [...new TextEncoder().encode(s)];
const meta = (type: number, data: number[]) => [0xff, type, ...vlq(data.length), ...data];

interface Ev {
  t: number;
  order: number;
  bytes: number[];
}

function chunk(ev: Ev[]): number[] {
  ev.sort((a, b) => a.t - b.t || a.order - b.order);
  const out: number[] = [];
  let last = 0;
  for (const e of ev) {
    out.push(...vlq(e.t - last), ...e.bytes);
    last = e.t;
  }
  out.push(0, 0xff, 0x2f, 0x00);
  return [0x4d, 0x54, 0x72, 0x6b, ...u32(out.length), ...out];
}

/** MIDI ticks in one of a bar's grid ticks (12 a cell, a cell = 1/den). */
const scale = (den: number) => (PPQ * 4) / den / 12;

/** Where each bar starts in MIDI ticks (time signatures change the cell's length). */
export function barStarts(song: XSong): number[] {
  const out: number[] = [];
  let at = 0;
  for (const b of song.bars) {
    out.push(at);
    at += Math.round(b.ticks * scale(b.ts.den));
  }
  out.push(at);
  return out;
}

const usPerQuarter = (secPerCell: number, den: number) => Math.max(1, Math.min(0xffffff, Math.round((secPerCell * 1e6 * den) / 4)));

export function writeSongMidi(song: XSong): Uint8Array {
  const starts = barStarts(song);
  const conductor: Ev[] = [{ t: 0, order: 0, bytes: meta(0x03, text(song.title.slice(0, 80))) }];
  if (song.artist) conductor.push({ t: 0, order: 0, bytes: meta(0x02, text(song.artist.slice(0, 80))) });
  let lastTempo = -1;
  let lastTs = '';
  song.bars.forEach((b, bi) => {
    const t0 = starts[bi];
    const k = scale(b.ts.den);
    const ts = `${b.ts.num}/${b.ts.den}`;
    if (ts !== lastTs) {
      // Clocks per click: a quarter's 24, a dotted quarter in compound time.
      const cpc = b.ts.den === 8 && b.ts.num % 3 === 0 ? 36 : b.ts.den === 8 ? 12 : 24;
      conductor.push({ t: t0, order: 1, bytes: meta(0x58, [b.ts.num, Math.round(Math.log2(b.ts.den)), cpc, 8]) });
      lastTs = ts;
    }
    const steady = Math.abs(b.bpm1 - b.bpm0) < 1e-9 && b.stretch === 1;
    for (let c = 0; c < b.cells; c++) {
      if (steady && c > 0) break;
      const us = usPerQuarter(song.map.cellDur(bi, c), b.ts.den);
      if (us !== lastTempo) {
        conductor.push({ t: t0 + Math.round(c * 12 * k), order: 2, bytes: meta(0x51, [(us >> 16) & 255, (us >> 8) & 255, us & 255]) });
        lastTempo = us;
      }
    }
    if (b.marker) conductor.push({ t: t0, order: 3, bytes: meta(0x06, text(b.marker)) });
  });
  const tracks = song.tracks.map((tr, ti) => {
    const ch = tr.channel & 15;
    const ev: Ev[] = [{ t: 0, order: 0, bytes: meta(0x03, text(tr.name)) }];
    if (tr.kind !== 'drums') ev.push({ t: 0, order: 0, bytes: [0xc0 | ch, tr.program & 127] });
    // A tie lengthens the note before it on the string (across bar lines too).
    const sounding = new Map<number, Ev>();
    tr.bars.forEach((notes, bi) => {
      const t0 = starts[bi];
      const k = scale(song.bars[bi].ts.den);
      for (const n of [...notes].sort((a, b) => a.start - b.start)) {
        const s = t0 + Math.round(n.start * k);
        const e = Math.max(s + 1, t0 + Math.round((n.start + n.dur) * k));
        const m = Math.max(0, Math.min(127, Math.round(n.midi)));
        if (n.tie && n.string !== undefined) {
          const prev = sounding.get(n.string);
          if (prev) {
            prev.t = e;
            continue;
          }
        }
        const on: Ev = { t: s, order: 2, bytes: [0x90 | ch, m, Math.max(1, Math.min(127, Math.round(n.vel)))] };
        // Offs before ons at the same tick (a repeated note restarts cleanly).
        const off: Ev = { t: e, order: 1, bytes: [0x80 | ch, m, 0] };
        ev.push(on, off);
        if (n.string !== undefined) sounding.set(n.string, off);
      }
      if (ti === 0) for (const l of song.bars[bi].lyrics) ev.push({ t: t0 + Math.round(l.tick * k), order: 1.5, bytes: meta(0x05, text(l.text)) });
    });
    return chunk(ev);
  });
  const header = [0x4d, 0x54, 0x68, 0x64, ...u32(6), ...u16(1), ...u16(1 + tracks.length), ...u16(PPQ)];
  return new Uint8Array([...header, ...chunk(conductor), ...tracks.flat()]);
}

// ---- reading (for the tests, and a sanity check) ----

export interface ReadEvent {
  t: number;
  type: 'on' | 'off' | 'tempo' | 'ts' | 'marker' | 'lyric' | 'name' | 'program';
  ch?: number;
  note?: number;
  vel?: number;
  us?: number;
  num?: number;
  den?: number;
  text?: string;
  program?: number;
}

export interface ReadMidi {
  format: number;
  ppq: number;
  tracks: ReadEvent[][];
}

export function readMidi(data: Uint8Array): ReadMidi {
  let p = 0;
  const rd32 = () => ((data[p++] << 24) | (data[p++] << 16) | (data[p++] << 8) | data[p++]) >>> 0;
  const rd16 = () => (data[p++] << 8) | data[p++];
  const rdv = () => {
    let v = 0;
    let b;
    do {
      b = data[p++];
      v = (v << 7) | (b & 0x7f);
    } while (b & 0x80);
    return v;
  };
  const tag = () => String.fromCharCode(data[p++], data[p++], data[p++], data[p++]);
  if (tag() !== 'MThd') throw new Error('not a MIDI file');
  rd32();
  const format = rd16();
  const ntr = rd16();
  const ppq = rd16();
  const tracks: ReadEvent[][] = [];
  const dec = new TextDecoder();
  for (let i = 0; i < ntr; i++) {
    if (tag() !== 'MTrk') throw new Error('bad track');
    const len = rd32();
    const end = p + len;
    const out: ReadEvent[] = [];
    let t = 0;
    let status = 0;
    while (p < end) {
      t += rdv();
      let s = data[p];
      if (s & 0x80) p++;
      else s = status;
      status = s;
      if (s === 0xff) {
        const type = data[p++];
        const n = rdv();
        const d = data.subarray(p, p + n);
        p += n;
        if (type === 0x51) out.push({ t, type: 'tempo', us: (d[0] << 16) | (d[1] << 8) | d[2] });
        else if (type === 0x58) out.push({ t, type: 'ts', num: d[0], den: 1 << d[1] });
        else if (type === 0x06) out.push({ t, type: 'marker', text: dec.decode(d) });
        else if (type === 0x05) out.push({ t, type: 'lyric', text: dec.decode(d) });
        else if (type === 0x03) out.push({ t, type: 'name', text: dec.decode(d) });
        else if (type === 0x2f) break;
      } else if (s === 0xf0 || s === 0xf7) {
        p += rdv();
      } else {
        const hi = s & 0xf0;
        const ch = s & 15;
        if (hi === 0x90 || hi === 0x80) {
          const note = data[p++];
          const vel = data[p++];
          out.push({ t, type: hi === 0x90 && vel > 0 ? 'on' : 'off', ch, note, vel });
        } else if (hi === 0xc0) out.push({ t, type: 'program', ch, program: data[p++] });
        else if (hi === 0xd0) p++;
        else p += 2;
      }
    }
    p = end;
    tracks.push(out);
  }
  return { format, ppq, tracks };
}

/** Seconds at a MIDI tick, from a read file's tempo events (first track). */
export function midiSeconds(m: ReadMidi, tick: number): number {
  const tempos = m.tracks[0].filter((e) => e.type === 'tempo').sort((a, b) => a.t - b.t);
  let sec = 0;
  let at = 0;
  let us = 500000;
  for (const e of tempos) {
    if (e.t >= tick) break;
    sec += ((e.t - at) * us) / 1e6 / m.ppq;
    at = e.t;
    us = e.us!;
  }
  return sec + ((tick - at) * us) / 1e6 / m.ppq;
}
