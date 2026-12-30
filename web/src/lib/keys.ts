// Keys as music theory: parsing a key name, guessing a song's key from its
// chords, the circle of fifths, and how two keys relate. Pure functions.

import { noteIndex, parseChord, transposeKey } from './music';

export interface Key {
  /** Pitch class of the tonic, C = 0. */
  pc: number;
  minor: boolean;
}

const mod12 = (n: number) => ((n % 12) + 12) % 12;

/** "Am", "A minor", "F#m", "Bb", "Eb major" → a key; null if it isn't one. */
export function parseKey(name: string | null | undefined): Key | null {
  if (!name) return null;
  const norm = name.trim().replace(/\s*(minor|min)$/i, 'm').replace(/\s*major$/i, '');
  const c = parseChord(norm);
  if (!c) return null;
  const pc = noteIndex(c.root);
  if (pc === undefined) return null;
  return { pc, minor: /^m(?!aj)/.test(c.suffix) };
}

/** A key's name, spelled the way it reads naturally ("Bb", "F#m"). */
export function keyName(k: Key): string {
  return k.minor ? transposeKey('Am', k.pc - 9) : transposeKey('C', k.pc);
}

/** The key a song sounds in, moved by some semitones. */
export function shiftKey(k: Key, semitones: number): Key {
  return { pc: mod12(k.pc + semitones), minor: k.minor };
}

/** The major key with the same key signature (A minor → C). */
export function relativeMajorPc(k: Key): number {
  return k.minor ? mod12(k.pc + 3) : k.pc;
}

/** Position on the circle of fifths: C = 0, G = 1, D = 2 … F = 11 (relative majors). */
export function fifthsIndex(k: Key): number {
  return mod12(relativeMajorPc(k) * 7);
}

/**
 * Steps around the circle of fifths between two keys' signatures, 0..6.
 * C → G is 1, C → Am is 0 (same signature), C → F# is 6.
 */
export function fifthsDistance(a: Key, b: Key): number {
  const d = Math.abs(fifthsIndex(a) - fifthsIndex(b));
  return Math.min(d, 12 - d);
}

/** Semitones between two tonics, the short way round (0..6). */
export function tonicDistance(a: Key, b: Key): number {
  const d = mod12(a.pc - b.pc);
  return Math.min(d, 12 - d);
}

export type KeyRelation = 'same' | 'relative' | 'parallel' | 'dominant' | 'step' | 'distant' | 'unknown';

/**
 * How the next song's key sits after this one: the same key; relative major /
 * minor (same notes); parallel (same tonic, other mode); a fifth away
 * (dominant / subdominant, one step on the circle); a whole or half step
 * (a classic "lift"); or distant.
 */
export function keyRelation(a: Key | null, b: Key | null): KeyRelation {
  if (!a || !b) return 'unknown';
  if (a.pc === b.pc && a.minor === b.minor) return 'same';
  if (a.minor !== b.minor && relativeMajorPc(a) === relativeMajorPc(b)) return 'relative';
  if (a.pc === b.pc) return 'parallel';
  if (a.minor === b.minor && fifthsDistance(a, b) === 1) return 'dominant';
  if (tonicDistance(a, b) <= 2) return 'step';
  if (fifthsDistance(a, b) <= 1) return 'dominant'; // e.g. Am → G: neighbours on the circle
  return 'distant';
}

export const RELATION_LABELS: Record<KeyRelation, string> = {
  same: 'Same key',
  relative: 'Relative key',
  parallel: 'Parallel key',
  dominant: 'A fifth away',
  step: 'Step',
  distant: 'Distant key',
  unknown: 'Key unknown',
};

/** How smooth a key change is, for colouring: good, ok or far. */
export function relationTone(r: KeyRelation): 'good' | 'ok' | 'far' | 'none' {
  if (r === 'same' || r === 'relative') return 'good';
  if (r === 'dominant' || r === 'parallel' || r === 'step') return 'ok';
  if (r === 'distant') return 'far';
  return 'none';
}

// ---- Guessing a key from chords ----

export interface ChordCount {
  name: string;
  count: number;
}

type Quality = 'major' | 'minor' | 'dim' | 'power';

function quality(suffix: string): Quality {
  const s = suffix.replace(/[()]/g, '');
  if (/^(dim|°|º|m7b5|ø)/.test(s)) return 'dim';
  if (/^m(?!aj)/.test(s) || /^min/.test(s) || /^-/.test(s)) return 'minor';
  if (s === '5') return 'power';
  return 'major';
}

// How typical a chord (degree above the tonic, quality) is in a key.
const MAJOR_FIT: Record<string, number> = {
  '0major': 1, '2minor': 0.6, '4minor': 0.45, '5major': 0.85, '7major': 0.9, '9minor': 0.65, '11dim': 0.3,
  '10major': 0.3, // bVII, borrowed
  '2major': 0.25, // V/V
  '4major': 0.2, // V/vi
  '5minor': 0.2, // iv, borrowed
};
const MINOR_FIT: Record<string, number> = {
  '0minor': 1, '2dim': 0.3, '3major': 0.65, '5minor': 0.7, '7minor': 0.5, '7major': 0.75, '8major': 0.7, '10major': 0.65,
  '5major': 0.25, // Dorian IV
};

function fit(key: Key, root: number, q: Quality): number {
  const deg = mod12(root - key.pc);
  const table = key.minor ? MINOR_FIT : MAJOR_FIT;
  if (q === 'power') return Math.max(table[deg + 'major'] ?? 0, table[deg + 'minor'] ?? 0) * 0.9;
  return table[deg + q] ?? -0.35;
}

const isTonic = (key: Key, root: number, q: Quality) => root === key.pc && (q === 'power' || (q === 'minor') === key.minor);

/**
 * The most likely key of a song from its chords: each chord scores how well
 * it fits each of the 24 keys, weighted by how often it's played; starting
 * and (more so) ending on a key's tonic counts extra. Null without chords.
 */
export function estimateKey(chords: ChordCount[], last?: string | null): string | null {
  const parsed = chords
    .map((c) => {
      const p = parseChord(c.name);
      const root = p ? noteIndex(p.root) : undefined;
      return p && root !== undefined ? { root, q: quality(p.suffix), count: Math.max(1, c.count) } : null;
    })
    .filter((c) => c !== null);
  if (!parsed.length) return null;
  const total = parsed.reduce((n, c) => n + c.count, 0);
  const first = parsed[0];
  const lp = last ? parseChord(last) : null;
  const lastRoot = lp ? noteIndex(lp.root) : undefined;
  const end = lp && lastRoot !== undefined ? { root: lastRoot, q: quality(lp.suffix) } : null;
  let best: { key: Key; score: number } | null = null;
  for (let pc = 0; pc < 12; pc++) {
    for (const minor of [false, true]) {
      const key = { pc, minor };
      let score = 0;
      for (const c of parsed) score += c.count * fit(key, c.root, c.q);
      score /= total;
      if (isTonic(key, first.root, first.q)) score += 0.18;
      if (end && isTonic(key, end.root, end.q)) score += 0.22;
      if (!best || score > best.score + 1e-9) best = { key, score };
    }
  }
  return best ? keyName(best.key) : null;
}

/** Distinct chords with counts, from a chord sequence in order. */
export function countChords(seq: string[]): ChordCount[] {
  const at = new Map<string, ChordCount>();
  for (const name of seq) {
    const c = at.get(name);
    if (c) c.count++;
    else at.set(name, { name, count: 1 });
  }
  return [...at.values()];
}
