// Scores for the evaluation: notes (onset within 50 ms and the same pitch,
// each note matched at most once: precision, recall, F1, as mir_eval's
// onset-only note measure), chords per bar, tempo error.

import { parseChord, noteIndex } from '../../music';
import type { HeardNote } from '../types';

export interface NoteScore {
  precision: number;
  recall: number;
  f1: number;
  matched: number;
  truth: number;
  found: number;
}

export function noteScore(truth: HeardNote[], found: HeardNote[], tol = 0.05): NoteScore {
  const used = new Set<number>();
  let matched = 0;
  // Closest pairs first.
  const pairs: [number, number, number][] = [];
  truth.forEach((t, i) =>
    found.forEach((f, j) => {
      const d = Math.abs(t.t - f.t);
      if (d <= tol && t.midi === f.midi) pairs.push([d, i, j]);
    }),
  );
  pairs.sort((a, b) => a[0] - b[0]);
  const usedT = new Set<number>();
  for (const [, i, j] of pairs) {
    if (usedT.has(i) || used.has(j)) continue;
    usedT.add(i);
    used.add(j);
    matched++;
  }
  const precision = found.length ? matched / found.length : 0;
  const recall = truth.length ? matched / truth.length : 0;
  return { precision, recall, f1: precision + recall ? (2 * precision * recall) / (precision + recall) : 0, matched, truth: truth.length, found: found.length };
}

/** Root and quality family of a chord name (enharmonics equal; slash bass ignored). */
export function chordKey(name: string): string {
  const c = parseChord(name);
  if (!c) return name;
  const root = noteIndex(c.root) ?? -1;
  const s = c.suffix;
  const fam = /^5$/.test(s) ? '5' : /^m(?!aj)/.test(s) ? 'min' : /dim/.test(s) ? 'dim' : /aug/.test(s) ? 'aug' : /sus/.test(s) ? 'sus' : 'maj';
  return `${root}:${fam}`;
}

/** Root only. */
export const chordRoot = (name: string) => chordKey(name).split(':')[0];

export function tempoError(found: number, truth: number): { pct: number; octave: string } {
  const pct = (Math.abs(found - truth) / truth) * 100;
  const ratio = found / truth;
  const octave = Math.abs(ratio - 2) < 0.04 ? '×2' : Math.abs(ratio - 0.5) < 0.02 ? '×½' : Math.abs(ratio - 1.5) < 0.03 ? '×1.5' : '';
  return { pct, octave };
}
