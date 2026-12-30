// Piano chord voicings, computed from the chord name: no library needed.

import { fallbacks, normalizeSuffix } from './chorddb';
import { noteIndex, parseChord } from './music';

/** Semitones above the root, for each chord quality chords-db knows (plus a few). */
const INTERVALS: Record<string, number[]> = {
  major: [0, 4, 7],
  minor: [0, 3, 7],
  '5': [0, 7],
  dim: [0, 3, 6],
  dim7: [0, 3, 6, 9],
  aug: [0, 4, 8],
  sus2: [0, 2, 7],
  sus4: [0, 5, 7],
  '7sus4': [0, 5, 7, 10],
  '7sus2': [0, 2, 7, 10],
  '6': [0, 4, 7, 9],
  '69': [0, 4, 7, 9, 14],
  '7': [0, 4, 7, 10],
  '7b5': [0, 4, 6, 10],
  aug7: [0, 4, 8, 10],
  alt: [0, 4, 6, 10, 13],
  '9': [0, 4, 7, 10, 14],
  '9b5': [0, 4, 6, 10, 14],
  aug9: [0, 4, 8, 10, 14],
  '7b9': [0, 4, 7, 10, 13],
  '7#9': [0, 4, 7, 10, 15],
  '7b9#5': [0, 4, 8, 10, 13],
  '11': [0, 4, 7, 10, 14, 17],
  '9#11': [0, 4, 7, 10, 14, 18],
  '13': [0, 4, 7, 10, 14, 21],
  '13b9': [0, 4, 7, 10, 13, 21],
  maj7: [0, 4, 7, 11],
  maj7b5: [0, 4, 6, 11],
  'maj7#5': [0, 4, 8, 11],
  maj9: [0, 4, 7, 11, 14],
  maj11: [0, 4, 7, 11, 14, 17],
  maj13: [0, 4, 7, 11, 14, 21],
  m6: [0, 3, 7, 9],
  m69: [0, 3, 7, 9, 14],
  m7: [0, 3, 7, 10],
  m7b5: [0, 3, 6, 10],
  m9: [0, 3, 7, 10, 14],
  m9b5: [0, 3, 6, 10, 14],
  m11: [0, 3, 7, 10, 14, 17],
  m13: [0, 3, 7, 10, 14, 21],
  mmaj7: [0, 3, 7, 11],
  mmaj7b5: [0, 3, 6, 11],
  mmaj9: [0, 3, 7, 11, 14],
  mmaj11: [0, 3, 7, 11, 14, 17],
  add9: [0, 4, 7, 14],
  madd9: [0, 3, 7, 14],
  add11: [0, 4, 7, 17],
  add4: [0, 4, 5, 7],
};

// Scale degree of each interval (semitones above the root), for spelling:
// a minor third is a third (E♭ in C minor, not D♯), a sharp ninth a ninth.
const DEGREE: Record<number, number> = {
  0: 1, 1: 2, 2: 2, 3: 3, 4: 3, 5: 4, 6: 5, 7: 5, 8: 5, 9: 6, 10: 7, 11: 7,
  13: 2, 14: 2, 15: 2, 17: 4, 18: 4, 20: 6, 21: 6,
};
const LETTERS = 'CDEFGAB';
const NATURAL = [0, 2, 4, 5, 7, 9, 11];
// Double accidentals as two signs: the PDF font has no 𝄪 / 𝄫.
const ACCIDENTAL: Record<number, string> = { 0: '', 1: '♯', 2: '♯♯', 11: '♭', 10: '♭♭' };

/** Spell the note `interval` semitones above `root` (e.g. "Ab") as the right degree of the chord. */
export function spellInterval(root: string, interval: number, degree = DEGREE[interval] ?? 1): string {
  const rootPc = noteIndex(root) ?? 0;
  const letter = (LETTERS.indexOf(root[0]) + degree - 1) % 7;
  const pc = (rootPc + interval) % 12;
  const diff = (pc - NATURAL[letter] + 12) % 12;
  return LETTERS[letter] + (ACCIDENTAL[diff] ?? '?');
}

const pretty = (note: string) => note.replace('#', '♯').replace(/^([A-G])b/, '$1♭');

export interface PianoChord {
  name: string;
  /** Keys to press, as semitones above the C at the left of the keyboard. */
  keys: number[];
  /** Which of those keys is the root. */
  root: number;
  /** The slash-chord bass key, if any. */
  bass: number | null;
  /** Keyboard length in octaves (at least 2). */
  octaves: number;
  /** Note names of the keys, low to high. */
  notes: string[];
  /** Shown when we fell back to a simpler chord than the one written. */
  approx: string | null;
}

/** Intervals for a chord suffix, falling back to a simpler chord like the fretted lookups do. */
function intervalsFor(rawSuffix: string): { intervals: number[]; fellBackTo: string | null } | null {
  const raw = rawSuffix.replace(/[()]/g, '');
  if (raw === '5') return { intervals: INTERVALS['5'], fellBackTo: null };
  const suffix = normalizeSuffix(rawSuffix);
  if (INTERVALS[suffix]) return { intervals: INTERVALS[suffix], fellBackTo: null };
  for (const f of fallbacks(suffix)) if (INTERVALS[f]) return { intervals: INTERVALS[f], fellBackTo: f };
  return null;
}

/**
 * A close voicing of the chord on a small keyboard that starts at a C.
 * inversion 0 is root position; 1 moves the lowest note up an octave, and so
 * on. Slash chords put the bass note lowest, the rest close above it, and
 * ignore inversion.
 */
export function pianoChord(name: string, inversion = 0): PianoChord | null {
  const c = parseChord(name);
  if (!c) return null;
  const root = noteIndex(c.root);
  if (root === undefined) return null;
  const found = intervalsFor(c.suffix);
  if (!found) return null;
  const bass = c.bass ? (noteIndex(c.bass) ?? null) : null;
  // Name each key by its place in the chord (the diminished seventh is a double-flat seventh).
  const dim7 = found.intervals === INTERVALS.dim7;
  const names = new Map<number, string>();
  for (const i of found.intervals) names.set((root + i) % 12, spellInterval(c.root, i, dim7 && i === 9 ? 7 : undefined));
  if (bass !== null && c.bass) names.set(bass, pretty(c.bass));

  let keys: number[];
  let rootKey: number;
  if (bass !== null) {
    // Bass note at the bottom, each chord tone at its nearest key above it
    // (extensions above the root), the bass's pitch not doubled.
    const nextAbove = (from: number, pc: number) => from + ((pc - (from % 12) + 12) % 12 || 12);
    rootKey = root === bass ? bass : nextAbove(bass, root); // "C/C" is just C
    const place = (i: number) => nextAbove(i >= 12 ? rootKey : bass, (root + i) % 12);
    keys = [bass, ...found.intervals.filter((i) => (root + i) % 12 !== bass).map(place)];
  } else {
    keys = found.intervals.map((i) => root + i);
    rootKey = root;
    const n = inversionCount(keys.length);
    for (let i = 0; i < inversion % n; i++) {
      const low = keys.shift()!;
      keys.push(low + 12 * Math.ceil((keys[keys.length - 1] - low + 1) / 12));
      if (low === rootKey) rootKey = keys[keys.length - 1];
    }
    // Start the keyboard at the C just below the lowest note.
    const drop = Math.floor(keys[0] / 12) * 12;
    keys = keys.map((k) => k - drop);
    rootKey -= drop;
  }
  keys = [...new Set(keys)].sort((a, b) => a - b);
  const octaves = Math.max(2, Math.ceil((keys[keys.length - 1] + 1) / 12));
  const label = found.fellBackTo
    ? c.root + (found.fellBackTo === 'major' ? '' : found.fellBackTo === 'minor' ? 'm' : found.fellBackTo)
    : null;
  return {
    name,
    keys,
    root: rootKey,
    bass: bass !== null ? keys[0] : null,
    octaves,
    notes: keys.map((k) => names.get(k % 12) ?? '?'),
    approx: label ? `Not a chord we know; showing ${label}` : null,
  };
}

/** Inversions worth offering: one per chord tone, up to four. */
export function inversionCount(tones: number): number {
  return Math.max(1, Math.min(4, tones));
}

/** Whether a key (semitones above C) is a black key. */
export function isBlack(key: number): boolean {
  return [1, 3, 6, 8, 10].includes(((key % 12) + 12) % 12);
}

/** White keys before this one on a keyboard starting at C (its column, for a white key). */
export function whiteIndex(key: number): number {
  const oct = Math.floor(key / 12);
  const pc = ((key % 12) + 12) % 12;
  const within = [0, 1, 1, 2, 2, 3, 4, 4, 5, 5, 6, 6][pc];
  return oct * 7 + within;
}
