// Chord simplification: "make the hard chords easy". Pure functions only.
//
// Easy keeps each chord's job in the song but drops the colour:
//   major family  (maj7 maj9 add9 6 6/9 sus2 sus4 add11 aug …) → major triad
//   minor family  (m7 m9 m11 m6 madd9 mMaj7 …)                → minor triad
//   dominant      (7 9 11 13 7sus4 7#9 7b9 7#5 alt …)          → 7 (an open shape, and it
//                                                                 still pulls to the next chord)
//   half-diminished (m7b5, ø)                                  → minor triad (the usual
//                                                                 guitarist's substitute; a dim
//                                                                 shape is harder and sounds odder alone)
//   dim, dim7                                                  → dim
//   power chords (5)                                           → kept: already two fingers, and
//                                                                 adding a third could clash
//   slash chords                                               → bass dropped (G/B → G)
//
// Easiest goes further, for beginners: 7 stays only where it's a cowboy
// shape (E7 A7 D7 G7 B7), otherwise it becomes the major triad, and dim
// becomes minor. Combined with an automatic capo (see easiestCapo) the song
// lands on C A G E D Am Em Dm E7 A7 D7 G7 B7 as far as possible.
//
// Roots keep the spelling they arrive with, so whatever sharps/flats the
// transposer picked for the key carry through.

import { rankCapos, type CapoOption } from './capo';
import { normalizeSuffix } from './chorddb';
import { noteIndex, parseChord } from './music';

export type SimplifyLevel = 'off' | 'easy' | 'easiest';

export const SIMPLIFY_LEVELS: { id: SimplifyLevel; label: string; hint: string }[] = [
  { id: 'off', label: 'Off', hint: 'Chords as written' },
  { id: 'easy', label: 'Easy', hint: 'Basic major, minor and 7 chords' },
  { id: 'easiest', label: 'Easiest', hint: 'Open “cowboy” chords, with a capo' },
];

export function isSimplifyLevel(v: unknown): v is SimplifyLevel {
  return v === 'off' || v === 'easy' || v === 'easiest';
}

/** The chord families simplification reduces to. */
type Family = '' | 'm' | '7' | 'dim' | '5';

/** Which family a chord suffix (as written) belongs to. */
export function chordFamily(rawSuffix: string): Family {
  const raw = rawSuffix.replace(/[()]/g, '');
  if (raw === '5' || raw === 'no3' || raw === '5no3') return '5';
  const s = normalizeSuffix(rawSuffix);
  if (s === 'major' || s === '') return '';
  if (s === 'minor') return 'm';
  if (/^(dim|°|º|o)/.test(s)) return 'dim';
  // Half-diminished: m7b5, m7-5, ø.
  if (/^(m7b5|m7-5|mi7b5|min7b5|ø)/.test(s)) return 'm';
  // Minor (but not maj): m, m7, m9, m6, madd9, mmaj7, min, mi, -7…
  if (/^(m(?!aj)|min|mi(?!n)|-)/.test(s)) return 'm';
  // Major-seventh family and 6ths: no dominant pull.
  if (/^(maj|M|Δ|\^)/.test(s)) return '';
  if (/^6/.test(s)) return '';
  // Dominant: a 7, 9, 11 or 13 that isn't an "add", possibly augmented or suspended.
  const core = s.replace(/add\d+/g, '');
  if (/^(aug|\+)?(7|9|11|13)/.test(core) || /^(7|9|11|13)/.test(core.replace(/^sus[24]?/, ''))) return '7';
  if (/^(alt|dom)/.test(s)) return '7';
  // Everything else (sus2, sus4, add9, add11, aug, 2, 4 …) is a coloured major triad.
  return '';
}

/** Dominant 7th shapes every beginner learns. */
const OPEN_SEVENTHS = new Set([4, 9, 2, 7, 11]); // E A D G B

/** Simplify one chord name. Anything that isn't a chord comes back unchanged. */
export function simplifyChord(name: string, level: SimplifyLevel): string {
  if (level === 'off') return name;
  // "6/9" reads like a slash chord; it isn't one.
  const c = parseChord(name.replace(/6\/9/, '69'));
  if (!c || noteIndex(c.root) === undefined) return name;
  let fam = chordFamily(c.suffix);
  if (level === 'easiest') {
    if (fam === '7' && !OPEN_SEVENTHS.has(noteIndex(c.root)!)) fam = '';
    else if (fam === 'dim') fam = 'm';
  }
  return c.root + fam;
}

/** A renamer with simplification applied after it (transpose first, then simplify). */
export function withSimplify(rename: (name: string) => string, level: SimplifyLevel): (name: string) => string {
  if (level === 'off') return rename;
  return (name) => simplifyChord(rename(name), level);
}

/**
 * For Easiest: the capo (0..maxCapo) whose simplified shapes are most often
 * open cowboy chords. shapesAt(capo) gives the song's distinct shapes at that
 * capo, already simplified. Ties go to the lower capo.
 */
export function easiestCapo(shapesAt: (capo: number) => string[], maxCapo = 7): CapoOption {
  return rankCapos(shapesAt, maxCapo)[0];
}

/**
 * Which written chords each shown chord came from, for "Originally Cmaj7".
 * Only chords whose name actually changed are listed.
 */
export function originsOf(written: string[], plain: (name: string) => string, shown: (name: string) => string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const w of written) {
    const before = plain(w);
    const after = shown(w);
    if (before === after) continue;
    const list = out.get(after) ?? [];
    if (!list.includes(before)) list.push(before);
    out.set(after, list);
  }
  return out;
}
