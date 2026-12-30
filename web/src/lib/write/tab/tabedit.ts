// The tab editor's operations, pure: each takes a riff (and where the
// cursor is) and returns a new riff. The riff's notes sit on the jam's tick
// grid (12 ticks a cell, a cell = 1/den), each with a string and fret; a
// chord is notes starting on the same tick on different strings; rests are
// gaps; a tie carries the note before it on the string on; techniques are
// the tab markup (h p / \ b r ~ x pm <>). A string plays one note at a time:
// a new note cuts short the one ringing into it.

import { alternatives, fitRange, positionsFor, type Fretboard } from '../../listen/fingering';
import { TPC } from '../arrange/tempo';
import type { Riff, RiffNote, Tech } from '../types';

export const MAX_FRET = 24;

/** A note value: 1 whole … 16 sixteenth, 32; dotted; triplet. */
export interface NoteValue {
  value: 1 | 2 | 4 | 8 | 16 | 32;
  dot?: boolean;
  triplet?: boolean;
}

/** Duration keys, as Guitar Pro has them: 1 whole … 5 sixteenth, 6 thirty-second. */
export const VALUE_KEYS: Record<string, NoteValue['value']> = { '1': 1, '2': 2, '3': 4, '4': 8, '5': 16, '6': 32 };

/** Ticks a note value lasts in a riff counting 1/den cells, or null if it isn't a whole number of ticks. */
export function valueTicks(v: NoteValue, den: number): number | null {
  let t = (TPC * den) / v.value;
  if (v.dot) t *= 1.5;
  if (v.triplet) t = (t * 2) / 3;
  return Number.isInteger(t) && t >= 1 ? t : null;
}

/** The value a length in ticks is written as (closest from below), for the editor's status line. */
export function valueOf(ticks: number, den: number): NoteValue {
  let best: NoteValue = { value: 32 };
  let bestT = 0;
  for (const value of [1, 2, 4, 8, 16, 32] as const)
    for (const dot of [false, true])
      for (const triplet of [false, true]) {
        const t = valueTicks({ value, dot, triplet }, den);
        if (t !== null && t <= ticks && t > bestT) {
          best = { value, dot: dot || undefined, triplet: triplet || undefined };
          bestT = t;
        }
      }
  return best;
}

export const fretboardOf = (r: Riff): Fretboard => ({ tuning: r.tuning, capo: r.capo, maxFret: MAX_FRET });
export const barTicks = (r: Riff) => r.cells * TPC;
export const riffLength = (r: Riff) => r.bars * barTicks(r);
/** The pitch at a string (1 = highest) and fret. */
export const pitchOf = (r: Riff, string: number, fret: number) => r.tuning[r.tuning.length - string] + r.capo + fret;

const sorted = (ns: RiffNote[]) => [...ns].sort((a, b) => a.start - b.start || (a.string ?? 0) - (b.string ?? 0) || a.midi - b.midi);
const ends = (n: RiffNote) => n.start + n.dur;

export interface Cursor {
  tick: number;
  /** 1 = the highest string. */
  string: number;
}

/** The note starting at the cursor on its string. */
export function noteAt(r: Riff, c: Cursor): RiffNote | undefined {
  return r.notes.find((n) => n.start === c.tick && n.string === c.string);
}

/** The note sounding at the cursor on its string (started there or before, still ringing). */
export function soundingAt(r: Riff, c: Cursor): RiffNote | undefined {
  return r.notes.find((n) => n.string === c.string && n.start <= c.tick && ends(n) > c.tick);
}

/**
 * Puts a fret at the cursor for `dur` ticks: replaces what starts there on
 * that string, cuts short a note ringing into it, and stops before the next
 * note on the string. The riff grows by a bar when the note starts past its end.
 */
export function enterFret(r: Riff, c: Cursor, fret: number, dur: number, vel = 100): Riff {
  if (c.string < 1 || c.string > r.tuning.length || fret < 0 || fret > MAX_FRET) return r;
  let riff = r;
  while (c.tick >= riffLength(riff) && riff.bars < 64) riff = { ...riff, bars: riff.bars + 1 };
  if (c.tick >= riffLength(riff)) return r;
  const old = noteAt(riff, c);
  const next = riff.notes.filter((n) => n.string === c.string && n.start > c.tick).reduce((m, n) => Math.min(m, n.start), Infinity);
  const len = Math.max(1, Math.min(dur, next - c.tick, riffLength(riff) - c.tick));
  const note: RiffNote = { start: c.tick, dur: len, midi: pitchOf(riff, c.string, fret), vel: old?.vel ?? vel, string: c.string, fret };
  if (old?.tech) note.tech = old.tech.filter((t) => t !== 'x' || fret === old.fret);
  if (old?.bend) note.bend = old.bend;
  if (note.tech && !note.tech.length) delete note.tech;
  const notes = riff.notes
    .filter((n) => n !== old)
    .map((n) => (n.string === c.string && n.start < c.tick && ends(n) > c.tick ? { ...n, dur: c.tick - n.start } : n));
  return { ...riff, notes: sorted([...notes, note]) };
}

/** Two digits typed quickly make a two-digit fret (1 then 2 → 12), when that's a fret. */
export function combineDigits(prev: number | null, digit: number): { fret: number; combined: boolean } {
  if (prev !== null && prev >= 1 && prev * 10 + digit <= MAX_FRET) return { fret: prev * 10 + digit, combined: true };
  return { fret: digit, combined: false };
}

/** Every note starting at the cursor's tick (all strings: the beat). */
export const beatAt = (r: Riff, tick: number) => r.notes.filter((n) => n.start === tick);

/** The beat at the cursor lasts `dur` (each note on it, kept short of the next on its string). */
export function setDuration(r: Riff, tick: number, dur: number): Riff {
  const notes = r.notes.map((n) => {
    if (n.start !== tick) return n;
    const next = r.notes.filter((m) => m.string === n.string && m.start > n.start).reduce((x, m) => Math.min(x, m.start), Infinity);
    return { ...n, dur: Math.max(1, Math.min(dur, next - n.start, riffLength(r) - n.start)) };
  });
  return { ...r, notes };
}

/** A rest at the cursor: nothing sounds in [tick, tick + dur) (notes starting there go, notes ringing into it stop). */
export function enterRest(r: Riff, tick: number, dur: number): Riff {
  const z = tick + dur;
  const notes = r.notes
    .filter((n) => n.start < tick || n.start >= z)
    .map((n) => (n.start < tick && ends(n) > tick ? { ...n, dur: tick - n.start } : n));
  return { ...r, notes };
}

/** Deletes the note at the cursor (or, with `beat`, every note on its beat). */
export function deleteAt(r: Riff, c: Cursor, beat = false): Riff {
  return { ...r, notes: r.notes.filter((n) => !(n.start === c.tick && (beat || n.string === c.string))) };
}

/**
 * Ties the note at the cursor to the one before it on its string (it takes
 * that note's pitch and fret; tied again, it isn't). Nothing before it: no tie.
 */
export function toggleTie(r: Riff, c: Cursor): Riff {
  const n = noteAt(r, c);
  if (!n) return r;
  if (n.tie) return { ...r, notes: r.notes.map((x) => (x === n ? withoutKey(x, 'tie') : x)) };
  const prev = r.notes.filter((x) => x.string === c.string && x.start < c.tick).sort((a, b) => b.start - a.start)[0];
  if (!prev) return r;
  return { ...r, notes: r.notes.map((x) => (x === n ? { ...x, tie: true, midi: prev.midi, fret: prev.fret } : x)) };
}

function withoutKey<K extends keyof RiffNote>(n: RiffNote, k: K): RiffNote {
  const out = { ...n };
  delete out[k];
  return out;
}

/** Turns a technique on or off on the note at the cursor. A bend or release starts at a whole step. */
export function toggleTech(r: Riff, c: Cursor, t: Tech): Riff {
  const n = noteAt(r, c);
  if (!n) return r;
  const have = new Set(n.tech ?? []);
  if (have.has(t)) have.delete(t);
  else {
    have.add(t);
    // Opposites: a hammer-on isn't a pull-off, a slide goes one way.
    const off: Partial<Record<Tech, Tech>> = { h: 'p', p: 'h', '/': '\\', '\\': '/', b: 'r', r: 'b' };
    if (off[t]) have.delete(off[t]!);
  }
  let out: RiffNote = { ...n, tech: [...have] };
  if (!out.tech!.length) out = withoutKey(out, 'tech');
  if (have.has('b') || have.has('r')) out.bend = n.bend || 2;
  else out = withoutKey(out, 'bend');
  return { ...r, notes: r.notes.map((x) => (x === n ? out : x)) };
}

/** How far a bend at the cursor goes, in half steps (1..4). */
export function setBend(r: Riff, c: Cursor, semis: number): Riff {
  const n = noteAt(r, c);
  if (!n || !(n.tech?.includes('b') || n.tech?.includes('r'))) return r;
  return { ...r, notes: r.notes.map((x) => (x === n ? { ...x, bend: Math.max(1, Math.min(4, Math.round(semis))) } : x)) };
}

// ---- moving around ----

/** The cursor moved along the grid by `ticks` (kept in the riff, a bar past its end at most). */
export function moveCursor(r: Riff, c: Cursor, ticks: number): Cursor {
  return { ...c, tick: Math.max(0, Math.min(riffLength(r), c.tick + ticks)) };
}

/** Up/down a string (1 = highest). */
export function moveString(r: Riff, c: Cursor, by: number): Cursor {
  return { ...c, string: Math.max(1, Math.min(r.tuning.length, c.string + by)) };
}

/** The start of the next beat with notes after the cursor (or `step` on). */
export function nextBeat(r: Riff, tick: number, step: number): number {
  const later = r.notes.filter((n) => n.start > tick).reduce((m, n) => Math.min(m, n.start), Infinity);
  return Math.min(later, tick + step);
}

// ---- selections: a range of ticks (every string) ----

export interface Range {
  from: number;
  to: number;
}

const inRange = (n: RiffNote, s: Range) => n.start >= s.from && n.start < s.to;

/** Picked notes up or down by semitones, each refingered close to where it was. */
export function transposeRange(r: Riff, s: Range, semis: number): Riff {
  const fb = fretboardOf(r);
  const notes = r.notes.map((n) => {
    if (!inRange(n, s)) return n;
    const midi = Math.max(0, Math.min(127, n.midi + semis));
    const [fitted] = fitRange([{ ...n, midi }], fb);
    const ps = positionsFor(fitted.midi, fb);
    const out: RiffNote = { ...n, midi: fitted.midi };
    if (!ps.length) {
      delete out.string;
      delete out.fret;
      return out;
    }
    const here = n.fret ?? 0;
    const s0 = n.string ?? 0;
    ps.sort((a, b) => Math.abs(a.fret - here) + 0.6 * Math.abs(a.string - s0) - (Math.abs(b.fret - here) + 0.6 * Math.abs(b.string - s0)));
    return { ...out, string: ps[0].string, fret: ps[0].fret };
  });
  return { ...r, notes: sorted(notes) };
}

/**
 * Picked notes moved a string up (-1, higher) or down (+1, lower), same
 * pitch (the fret moves). A note that can't go there, or whose new string
 * is taken at that moment, stays.
 */
export function moveToString(r: Riff, s: Range, by: -1 | 1): Riff {
  const picked = new Set(r.notes.filter((n) => inRange(n, s) && n.string !== undefined));
  const taken = (string: number, n: RiffNote) => r.notes.some((x) => !picked.has(x) && x.string === string && x.start < ends(n) && ends(x) > n.start);
  const notes = r.notes.map((n) => {
    if (!picked.has(n)) return n;
    const to = n.string! + by;
    if (to < 1 || to > r.tuning.length) return n;
    const fret = n.midi - pitchOf(r, to, 0);
    if (fret < 0 || fret > MAX_FRET || taken(to, n)) return n;
    return { ...n, string: to, fret };
  });
  return { ...r, notes: sorted(notes) };
}

/** The next place on the neck for the note at the cursor (same pitch). */
export function cyclePosition(r: Riff, c: Cursor): { riff: Riff; cursor: Cursor } {
  const n = noteAt(r, c);
  if (!n) return { riff: r, cursor: c };
  const alts = alternatives(n, fretboardOf(r)).sort((a, b) => a.string - b.string);
  if (alts.length < 2) return { riff: r, cursor: c };
  const k = alts.findIndex((p) => p.string === n.string && p.fret === n.fret);
  const p = alts[(k + 1) % alts.length];
  if (r.notes.some((x) => x !== n && x.string === p.string && x.start < ends(n) && ends(x) > n.start)) return { riff: r, cursor: c };
  return { riff: { ...r, notes: sorted(r.notes.map((x) => (x === n ? { ...x, string: p.string, fret: p.fret } : x))) }, cursor: { ...c, string: p.string } };
}

export function deleteRange(r: Riff, s: Range): Riff {
  return { ...r, notes: r.notes.filter((n) => !inRange(n, s)) };
}

// ---- bars ----

export interface Clip {
  ticks: number;
  notes: RiffNote[];
}

/** Bars [from, to) as a clip. */
export function copyBars(r: Riff, from: number, to: number): Clip {
  const a = from * barTicks(r);
  const z = to * barTicks(r);
  return { ticks: z - a, notes: r.notes.filter((n) => n.start >= a && n.start < z).map((n) => ({ ...n, start: n.start - a, dur: Math.min(n.dur, z - n.start) })) };
}

/** A clip over the riff from bar `at` (what was there goes; the riff grows to fit). */
export function pasteBars(r: Riff, at: number, clip: Clip): Riff {
  const a = at * barTicks(r);
  const z = a + clip.ticks;
  const bars = Math.min(64, Math.max(r.bars, Math.ceil(z / barTicks(r))));
  const kept = r.notes.filter((n) => n.start < a || n.start >= z).map((n) => (n.start < a && ends(n) > a ? { ...n, dur: a - n.start } : n));
  const max = bars * barTicks(r);
  const pasted = clip.notes.map((n) => ({ ...n, start: n.start + a })).filter((n) => n.start < max);
  return { ...r, bars, notes: sorted([...kept, ...pasted]) };
}

/** Empty bars put in before bar `at` (what's after moves along). */
export function insertBars(r: Riff, at: number, n = 1): Riff {
  if (r.bars + n > 64) return r;
  const a = at * barTicks(r);
  const shift = n * barTicks(r);
  return { ...r, bars: r.bars + n, notes: r.notes.map((x) => (x.start >= a ? { ...x, start: x.start + shift } : x.start < a && ends(x) > a ? { ...x, dur: a - x.start } : x)) };
}

/** Bars [from, to) taken out (what's after moves up). At least one bar stays. */
export function deleteBars(r: Riff, from: number, to: number): Riff {
  const n = Math.min(to, r.bars) - from;
  if (n <= 0 || r.bars - n < 1) return r;
  const a = from * barTicks(r);
  const z = to * barTicks(r);
  const notes = r.notes
    .filter((x) => x.start < a || x.start >= z)
    .map((x) => (x.start >= z ? { ...x, start: x.start - (z - a) } : ends(x) > a ? { ...x, dur: a - x.start } : x));
  return { ...r, bars: r.bars - n, notes };
}

/** A bar copied in after itself. */
export function duplicateBar(r: Riff, bar: number): Riff {
  if (r.bars >= 64) return r;
  return pasteBars(insertBars(r, bar + 1), bar + 1, copyBars(r, bar, bar + 1));
}

// ---- undo ----

/** Undo and redo for the editor's own steps (the draft keeps its own history too). */
export class UndoStack<T> {
  private past: T[] = [];
  private future: T[] = [];
  constructor(private limit = 200) {}
  /** Before a change: keeps what it was. */
  push(state: T) {
    this.past.push(state);
    if (this.past.length > this.limit) this.past.shift();
    this.future = [];
  }
  undo(current: T): T | null {
    const prev = this.past.pop();
    if (prev === undefined) return null;
    this.future.push(current);
    return prev;
  }
  redo(current: T): T | null {
    const next = this.future.pop();
    if (next === undefined) return null;
    this.past.push(current);
    return next;
  }
  get canUndo() {
    return this.past.length > 0;
  }
  get canRedo() {
    return this.future.length > 0;
  }
}

/** An empty riff lane for an instrument (standard tuning), `bars` long in the song's grid. */
export function emptyRiff(inst: Riff['inst'], cells: number, den: number, bars: number, name = ''): Riff {
  return {
    ...(name ? { name } : {}),
    inst,
    tuning: inst === 'bass' ? [28, 33, 38, 43] : [40, 45, 50, 55, 59, 64],
    capo: 0,
    cells,
    den,
    bars: Math.max(1, Math.min(64, bars)),
    notes: [],
  };
}
