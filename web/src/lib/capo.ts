// Capo suggestions: which capo position lets a song (in the key it should
// sound in) be played with the easiest guitar shapes. Pure functions only.

import { fallbacks, normalizeSuffix } from './chorddb';
import { noteIndex, parseChord } from './music';

/** How hard a guitar shape is. */
export type Difficulty = 'open' | 'easy' | 'barre';

// Pitch classes with a familiar open-position shape, per chord quality.
// C=0 C#=1 D=2 D#=3 E=4 F=5 F#=6 G=7 G#=8 A=9 A#=10 B=11
const OPEN: Record<string, number[]> = {
  major: [0, 2, 4, 7, 9], // C D E G A
  minor: [2, 4, 9], // Dm Em Am
  '7': [0, 2, 4, 7, 9, 11], // C7 D7 E7 G7 A7 B7
  m7: [2, 4, 9, 11], // Dm7 Em7 Am7 Bm7 (x20202)
  maj7: [0, 2, 4, 5, 7, 9], // Cmaj7 Dmaj7 Emaj7 Fmaj7 (xx3210) Gmaj7 Amaj7
  sus2: [0, 2, 9], // Csus2 Dsus2 Asus2
  sus4: [2, 4, 7, 9], // Dsus4 Esus4 Gsus4 Asus4
  '7sus4': [2, 4, 9], // D7sus4 E7sus4 A7sus4
  add9: [0, 4, 7], // Cadd9 Eadd9 Gadd9
  '6': [0, 2, 4, 7, 9], // C6 D6 E6 G6 A6
  m6: [2, 4, 9], // Dm6 Em6 Am6
  '9': [4], // E9
  '5': [2, 4, 9], // D5 E5 A5
};

// Shapes that aren't open but don't need a full barre either.
const EASY: Record<string, number[]> = {
  major: [5], // F (xx3211)
  minor: [11], // Bm (x24432 is a barre, but everyone learns it early)
  '5': [0, 1, 3, 5, 6, 7, 8, 10, 11], // movable two-finger power chords
  dim: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], // four-string shapes
  dim7: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  aug: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
};

/** How a shape is played, judged by its root and the simplest chord it reduces to. */
export function shapeDifficulty(name: string): Difficulty {
  const c = parseChord(name);
  if (!c) return 'barre';
  const root = noteIndex(c.root);
  if (root === undefined) return 'barre';
  const raw = c.suffix.replace(/[()]/g, '');
  const suffix = raw === '5' ? '5' : normalizeSuffix(c.suffix);
  // Try the chord as written, then simpler versions of it (C13 → C7 → C).
  for (const q of [suffix, ...fallbacks(suffix)]) {
    if (OPEN[q]?.includes(root)) return 'open';
    if (EASY[q]?.includes(root)) return 'easy';
    if (OPEN[q] || EASY[q]) return 'barre';
  }
  return 'barre';
}

const COST: Record<Difficulty, number> = { open: 0, easy: 1.5, barre: 4 };

export interface CapoOption {
  capo: number;
  /** The shapes played at this capo, in song order. */
  shapes: string[];
  cost: number;
  open: number;
  barres: number;
}

/** Score one capo position. Lower is easier; a higher capo costs a little. */
export function scoreCapo(capo: number, shapes: string[]): CapoOption {
  let cost = 0;
  let open = 0;
  let barres = 0;
  for (const s of shapes) {
    const d = shapeDifficulty(s);
    cost += COST[d];
    if (d === 'open') open++;
    if (d === 'barre') barres++;
  }
  return { capo, shapes, cost: cost + capo * 0.15, open, barres };
}

/**
 * Rank capo positions 0..maxCapo, easiest first. shapesAt(capo) gives the
 * shapes the song would be played with at that capo, keeping its sounding key.
 */
export function rankCapos(shapesAt: (capo: number) => string[], maxCapo = 7): CapoOption[] {
  const out: CapoOption[] = [];
  for (let c = 0; c <= maxCapo; c++) out.push(scoreCapo(c, shapesAt(c)));
  return out.sort((a, b) => a.cost - b.cost || a.capo - b.capo);
}

/** The best few options worth offering; empty if the song has no chords. */
export function suggestCapos(shapesAt: (capo: number) => string[], count = 3, maxCapo = 7): CapoOption[] {
  const ranked = rankCapos(shapesAt, maxCapo);
  if (!ranked.length || !ranked[0].shapes.length) return [];
  return ranked.slice(0, count);
}
