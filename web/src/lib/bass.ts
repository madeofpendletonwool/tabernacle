// Bass "diagrams" for a chord sheet: a bassist plays the chord's root (or
// its slash bass), so each chord becomes a compact 4-string box with that
// note on the E or A string and the fifth and octave above it. Computed,
// nothing to download. Pure functions.

import { noteIndex, parseChord } from './music';
import type { Shape } from './chorddb';

/** Open strings of a 4-string bass, lowest first: E1 A1 D2 G2. */
export const BASS_TUNING = [28, 33, 38, 43];

export interface BassInfo {
  /** The note a bassist plays: the slash bass, else the root (as written). */
  note: string;
  /** Its pitch class. */
  pc: number;
  /** Semitones from that note to the chord's fifth (7; 6 diminished; 8 augmented), or null for slash chords. */
  fifth: number | null;
}

/** Which note a bassist plays for a chord, and the fifth that goes with it. */
export function bassInfo(name: string): BassInfo | null {
  const c = parseChord(name);
  if (!c) return null;
  const note = c.bass ?? c.root;
  const pc = noteIndex(note);
  if (pc === undefined) return null;
  if (c.bass && noteIndex(c.bass) !== noteIndex(c.root)) return { note, pc, fifth: null };
  const s = c.suffix.replace(/[()]/g, '');
  const fifth = /dim|°|º|o7?$|ø|m7b5|m7-5|b5|-5/.test(s) ? 6 : /aug|\+|#5/.test(s) ? 8 : 7;
  return { note, pc, fifth };
}

/** The fret of a pitch class on a string (0–11). */
const fretOn = (pc: number, string: number) => (((pc - BASS_TUNING[string]) % 12) + 12) % 12;

/**
 * The shapes for a chord, lowest position first: the note on the E string,
 * and on the A string. Each has the root dot (Shape.root), the fifth on the
 * next string and the octave two strings up (just the octave for slash chords).
 */
export function bassShapes(name: string): Shape[] {
  const info = bassInfo(name);
  if (!info) return [];
  const shapes = [0, 1].map((string) => {
    const f = fretOn(info.pc, string);
    const abs = [-1, -1, -1, -1];
    abs[string] = f;
    if (info.fifth !== null) abs[string + 1] = f + info.fifth - 5;
    abs[string + 2] = f + 2;
    const used = abs.filter((x) => x > 0);
    const max = used.length ? Math.max(...used) : 0;
    // Low enough to show from the nut; otherwise from the root's fret.
    const baseFret = max <= 5 ? 1 : Math.max(1, f);
    const frets = abs.map((x) => (x <= 0 ? x : x - baseFret + 1));
    // E-string shapes: the A and D strings above a fretted root are played, the
    // G not. A-string shapes: the E string isn't played (muted).
    return { frets, fingers: [0, 0, 0, 0], baseFret, barres: [], root: string } satisfies Shape;
  });
  // Lower position first (a tie goes to the E string).
  const pos = (s: Shape) => (s.frets[s.root!] <= 0 ? 0 : s.frets[s.root!] + s.baseFret - 1);
  return shapes.sort((a, b) => pos(a) - pos(b));
}

/**
 * The notes a bass plays for a chord, as MIDI: the root (or slash bass) as
 * the shape has it, and its octave.
 */
export function bassMidi(name: string, voicing = 0): number[] {
  const shapes = bassShapes(name);
  if (!shapes.length) return [];
  const s = shapes[voicing % shapes.length];
  const r = s.root!;
  const f = s.frets[r];
  const root = BASS_TUNING[r] + (f <= 0 ? 0 : f + s.baseFret - 1);
  return [root, root + 12];
}

/** The bass's root note for a chord in its lowest position (for strumming patterns: the downbeat). */
export function bassRoot(name: string): number | null {
  return bassMidi(name)[0] ?? null;
}
