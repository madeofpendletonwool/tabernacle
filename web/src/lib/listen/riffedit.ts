// Light edits to a riff lane: delete, transpose (refingered near where it
// was), nudge along the grid, play a note somewhere else on the neck.
// Pure: each returns a new riff.

import { TPC } from '../write/jam/plan';
import type { Riff, RiffNote } from '../write/types';
import { alternatives, fingerRiff, fitRange, positionsFor, type Fretboard } from './fingering';

export const fretboardOf = (r: Riff): Fretboard => ({ tuning: r.tuning, capo: r.capo, maxFret: r.inst === 'bass' ? 20 : 22 });
export const riffTicks = (r: Riff) => r.bars * r.cells * TPC;

const order = (ns: RiffNote[]) => [...ns].sort((a, b) => a.start - b.start || a.midi - b.midi);

/** The same note somewhere playable near (string, fret), or with no place if none. */
function placeNear(n: RiffNote, fb: Fretboard, near?: { string?: number; fret?: number }): RiffNote {
  const ps = positionsFor(n.midi, fb);
  const rest: RiffNote = { start: n.start, dur: n.dur, midi: n.midi, vel: n.vel };
  if (!ps.length) return rest;
  const here = near?.fret ?? 0;
  const s0 = near?.string ?? 0;
  ps.sort((a, b) => Math.abs(a.fret - here) + 0.6 * Math.abs(a.string - s0) - (Math.abs(b.fret - here) + 0.6 * Math.abs(b.string - s0)));
  return { ...rest, string: ps[0].string, fret: ps[0].fret };
}

export function deleteNotes(r: Riff, picked: Set<number>): Riff {
  return { ...r, notes: r.notes.filter((_, i) => !picked.has(i)) };
}

/** Picked notes up or down by semitones, each refingered close to where it was. */
export function transposeNotes(r: Riff, picked: Set<number>, semis: number): Riff {
  const fb = fretboardOf(r);
  const notes = r.notes.map((n, i) => {
    if (!picked.has(i)) return n;
    const midi = Math.max(0, Math.min(127, n.midi + semis));
    const [fitted] = fitRange([{ ...n, midi }], fb);
    return placeNear(fitted, fb, n);
  });
  return { ...r, notes };
}

/** Moves picked notes by `ticks`, kept inside the riff. */
export function nudgeNotes(r: Riff, picked: Set<number>, ticks: number): Riff {
  const end = riffTicks(r);
  const notes = r.notes.map((n, i) => {
    if (!picked.has(i)) return n;
    const start = Math.max(0, Math.min(end - 1, n.start + ticks));
    return { ...n, start, dur: Math.max(1, Math.min(n.dur, end - start)) };
  });
  return { ...r, notes };
}

/** The next place on the neck for a note (same pitch). */
export function nextPosition(r: Riff, i: number): Riff {
  const n = r.notes[i];
  if (!n) return r;
  const alts = alternatives(n, fretboardOf(r)).sort((a, b) => a.string - b.string);
  if (alts.length < 2) return r;
  const k = alts.findIndex((p) => p.string === n.string && p.fret === n.fret);
  const p = alts[(k + 1) % alts.length];
  return { ...r, notes: r.notes.map((x, j) => (j === i ? { ...x, string: p.string, fret: p.fret } : x)) };
}

/** The whole riff moved by semitones (the song's key changed), fingered again. */
export function transposeRiff(r: Riff, semis: number): Riff {
  if (!semis) return r;
  const fb = fretboardOf(r);
  const moved = r.notes.map((n) => ({ start: n.start, dur: n.dur, vel: n.vel, midi: Math.max(0, Math.min(127, n.midi + semis)) }));
  return { ...r, notes: order(fingerRiff(fitRange(moved, fb), fb, { beatTicks: TPC * (r.den === 8 ? 3 : 1) })) };
}

/** Same sounds, another capo: frets move (notes the capo puts out of reach go to the next octave up). */
export function recapoRiff(r: Riff, capo: number): Riff {
  const fb = { ...fretboardOf(r), capo };
  const notes = r.notes.map((n) => placeNear(fitRange([n], fb)[0], fb, { string: n.string, fret: (n.fret ?? 0) + r.capo - capo }));
  return { ...r, capo, notes };
}
