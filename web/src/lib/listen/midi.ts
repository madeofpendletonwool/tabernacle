// A small Standard MIDI File writer (format 0, one track): tempo, time
// signature, the instrument, the notes. For exporting a riff (ticks on the
// jam's grid) or what Listen heard (seconds).

import { TPC } from '../write/jam/plan';

export interface MidiNote {
  /** In MIDI ticks. */
  start: number;
  dur: number;
  midi: number;
  vel: number;
}

export interface MidiOptions {
  bpm: number;
  /** Ticks per quarter note. */
  ppq?: number;
  num?: number;
  den?: number;
  /** General MIDI program (0-based): 25 steel guitar, 33 finger bass, 0 piano. */
  program?: number;
  channel?: number;
  name?: string;
}

/** Variable-length quantity. */
export function vlq(n: number): number[] {
  let v = Math.max(0, Math.floor(n));
  const out = [v & 0x7f];
  while ((v >>= 7)) out.unshift((v & 0x7f) | 0x80);
  return out;
}

const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u16 = (n: number) => [(n >>> 8) & 255, n & 255];

export function writeMidi(notes: MidiNote[], o: MidiOptions): Uint8Array {
  const ppq = o.ppq ?? 480;
  const ch = (o.channel ?? 0) & 15;
  const ev: { t: number; order: number; bytes: number[] }[] = [];
  const usPerQuarter = Math.round(60_000_000 / Math.max(1, o.bpm));
  if (o.name) {
    const name = [...new TextEncoder().encode(o.name.slice(0, 60))];
    ev.push({ t: 0, order: 0, bytes: [0xff, 0x03, ...vlq(name.length), ...name] });
  }
  ev.push({ t: 0, order: 0, bytes: [0xff, 0x51, 0x03, (usPerQuarter >> 16) & 255, (usPerQuarter >> 8) & 255, usPerQuarter & 255] });
  const den = o.den ?? 4;
  ev.push({ t: 0, order: 0, bytes: [0xff, 0x58, 0x04, o.num ?? 4, Math.round(Math.log2(den)), 24, 8] });
  ev.push({ t: 0, order: 0, bytes: [0xc0 | ch, (o.program ?? 25) & 127] });
  for (const n of notes) {
    const m = Math.max(0, Math.min(127, Math.round(n.midi)));
    const v = Math.max(1, Math.min(127, Math.round(n.vel)));
    const s = Math.max(0, Math.round(n.start));
    const e = Math.max(s + 1, Math.round(n.start + n.dur));
    ev.push({ t: s, order: 2, bytes: [0x90 | ch, m, v] });
    // Offs before ons at the same tick (a repeated note restarts cleanly).
    ev.push({ t: e, order: 1, bytes: [0x80 | ch, m, 0] });
  }
  ev.sort((a, b) => a.t - b.t || a.order - b.order);
  const track: number[] = [];
  let last = 0;
  for (const e of ev) {
    track.push(...vlq(e.t - last), ...e.bytes);
    last = e.t;
  }
  track.push(0, 0xff, 0x2f, 0x00);
  return new Uint8Array([...[0x4d, 0x54, 0x68, 0x64], ...u32(6), ...u16(0), ...u16(1), ...u16(ppq), ...[0x4d, 0x54, 0x72, 0x6b], ...u32(track.length), ...track]);
}

/** A riff's notes (12 ticks to a cell of 1/den) in MIDI ticks. */
export function riffMidiNotes(notes: { start: number; dur: number; midi: number; vel: number }[], den: number, ppq = 480): MidiNote[] {
  const k = (4 / den / TPC) * ppq;
  return notes.map((n) => ({ start: n.start * k, dur: n.dur * k, midi: n.midi, vel: n.vel }));
}

/** Notes in seconds at a tempo, in MIDI ticks. */
export function secondsMidiNotes(notes: { t: number; d: number; midi: number; vel: number }[], bpm: number, ppq = 480): MidiNote[] {
  const k = (bpm / 60) * ppq;
  return notes.map((n) => ({ start: n.t * k, dur: n.d * k, midi: n.midi, vel: n.vel <= 1 ? n.vel * 127 : n.vel }));
}
