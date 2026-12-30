// Harmony for the chord helper: the chords of a key (any mode) with roman
// numerals and their function, what tends to come next, chords borrowed
// from the parallel key, secondary dominants, colour variations, and a
// table of well-worn progressions. Pure functions; spelled with the key's
// own sharps or flats.

import { accidentalsForKey, noteIndex, parseChord, transposeNote, type Accidentals } from '../music';
import { parseKey } from '../keys';

export type Mode = 'major' | 'minor' | 'dorian' | 'mixolydian' | 'harmonic' | 'lydian' | 'phrygian';

export const MODES: { id: Mode; label: string }[] = [
  { id: 'major', label: 'Major' },
  { id: 'minor', label: 'Minor' },
  { id: 'dorian', label: 'Dorian' },
  { id: 'mixolydian', label: 'Mixolydian' },
  { id: 'harmonic', label: 'Harmonic minor' },
  { id: 'lydian', label: 'Lydian' },
  { id: 'phrygian', label: 'Phrygian' },
];

const SCALES: Record<Mode, number[]> = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  harmonic: [0, 2, 3, 5, 7, 8, 11],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
};
const MAJOR = SCALES.major;
const NUMERALS = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'];

export type Quality = 'maj' | 'min' | 'dim' | 'aug';
export type HarmonicFunction = 'tonic' | 'subdominant' | 'dominant';

export interface HelperChord {
  /** The chord's name ("Em", "F#dim", "Bb"). */
  name: string;
  /** I ii iii IV V vi vii°; ♭III ♭VI ♭VII and so on relative to the major scale. */
  roman: string;
  /** Scale degree, 1–7 (0 for chords from outside the key). */
  degree: number;
  quality: Quality;
  fn: HarmonicFunction;
}

export interface KeyCtx {
  tonic: number;
  mode: Mode;
  acc: Accidentals;
}

const mod12 = (n: number) => ((n % 12) + 12) % 12;
const SUFFIX: Record<Quality, string> = {
  maj: '',
  min: 'm',
  dim: 'dim',
  aug: 'aug',
};

/** A key: "G", "Em", "F# minor" (or a tonic and mode). Null if it isn't one. */
export function keyCtx(key: string, mode?: Mode): KeyCtx | null {
  const k = parseKey(key);
  if (!k) return null;
  const m: Mode = mode ?? (k.minor ? 'minor' : 'major');
  return { tonic: k.pc, mode: m, acc: keyAccidentals(key, k.pc, m) };
}

// Spelt as the key signature is: modes by their relative major; a tonic
// written with a sharp or flat (F#, Gb) keeps it.
function keyAccidentals(key: string, pc: number, m: Mode): Accidentals {
  const root = /^[A-G]([#b])?/.exec(key.trim());
  if (root?.[1] === '#') return 'sharp';
  if (root?.[1] === 'b') return 'flat';
  const shift: Partial<Record<Mode, number>> = {
    dorian: 10,
    mixolydian: 5,
    lydian: 7,
    phrygian: 8,
    harmonic: 3,
    minor: 3,
  };
  const rel = mod12(pc + (shift[m] ?? 0));
  return accidentalsForKey(spell(rel, 'sharp')) ?? 'sharp';
}

const isMinorish = (m: Mode) => m === 'minor' || m === 'dorian' || m === 'harmonic' || m === 'phrygian';
const spell = (pc: number, acc: Accidentals) => transposeNote('C', pc, acc);

export function noteName(pc: number, k: KeyCtx): string {
  return spell(mod12(pc), k.acc);
}

function triadQuality(third: number, fifth: number): Quality {
  if (third === 4 && fifth === 7) return 'maj';
  if (third === 3 && fifth === 7) return 'min';
  if (third === 3 && fifth === 6) return 'dim';
  if (third === 4 && fifth === 8) return 'aug';
  return third === 3 ? 'min' : 'maj';
}

/** The roman numeral of a chord on a root (semitones above the tonic). */
export function romanFor(semis: number, q: Quality): string {
  const s = mod12(semis);
  let i = MAJOR.indexOf(s);
  let pre = '';
  if (i < 0) {
    // Between two major-scale degrees: a flat of the one above (♭III, ♭VII, ♭II…), ♯IV for the tritone.
    if (s === 6) {
      i = 3;
      pre = '♯';
    } else {
      i = MAJOR.indexOf(s + 1);
      pre = '♭';
    }
  }
  const n = NUMERALS[i];
  const body = q === 'min' || q === 'dim' ? n.toLowerCase() : n;
  return pre + body + (q === 'dim' ? '°' : q === 'aug' ? '+' : '');
}

function functionOf(semis: number, q: Quality, minorKey: boolean): HarmonicFunction {
  switch (mod12(semis)) {
    case 0:
    case 4:
    case 3:
    case 9:
      return 'tonic'; // I, iii / ♭III, vi
    case 2:
    case 5:
    case 8:
    case 1:
      return 'subdominant'; // ii, IV, ♭VI, ♭II
    case 7:
    case 11:
      return 'dominant'; // V, vii°
    case 10:
      return minorKey ? 'dominant' : 'subdominant'; // ♭VII: the minor key's dominant; borrowed in major
    default:
      return q === 'dim' ? 'dominant' : 'subdominant';
  }
}

/** The seven chords of a key, one on each degree. */
export function diatonic(key: string, mode?: Mode): HelperChord[] {
  const k = keyCtx(key, mode);
  if (!k) return [];
  const sc = SCALES[k.mode];
  const minorKey = isMinorish(k.mode);
  return sc.map((root, i) => {
    const third = mod12(sc[(i + 2) % 7] - root);
    const fifth = mod12(sc[(i + 4) % 7] - root);
    const q = triadQuality(third, fifth);
    return {
      name: noteName(k.tonic + root, k) + SUFFIX[q],
      roman: romanFor(root, q),
      degree: i + 1,
      quality: q,
      fn: functionOf(root, q, minorKey),
    };
  });
}

/** The seventh chords of a key (Cmaj7 Dm7 Em7 Fmaj7 G7 Am7 Bm7b5). */
export function diatonicSevenths(key: string, mode?: Mode): HelperChord[] {
  const k = keyCtx(key, mode);
  if (!k) return [];
  const sc = SCALES[k.mode];
  return diatonic(key, mode).map((c, i) => {
    const seventh = mod12(sc[(i + 6) % 7] - sc[i]);
    let suf = '';
    if (c.quality === 'maj') suf = seventh === 11 ? 'maj7' : '7';
    else if (c.quality === 'min') suf = seventh === 11 ? 'm(maj7)' : 'm7';
    else if (c.quality === 'dim') suf = seventh === 10 ? 'm7b5' : 'dim7';
    else suf = 'aug';
    return {
      ...c,
      name: noteName(k.tonic + sc[i], k) + suf,
      roman: c.roman.replace(/°$/, 'ø') + (c.quality === 'aug' ? '' : '7'),
    };
  });
}

/** A chord's place in a key: its root above the tonic, and its quality (null if it isn't a chord). */
export function chordDegree(name: string, k: KeyCtx): { semis: number; q: Quality; seventh: boolean } | null {
  const c = parseChord(name);
  if (!c) return null;
  const pc = noteIndex(c.root);
  if (pc === undefined) return null;
  const s = c.suffix;
  const q: Quality = /^(dim|°|m7b5|ø)/.test(s) ? 'dim' : /^(aug|\+)/.test(s) ? 'aug' : /^m(?!aj)|^min|^-/.test(s) ? 'min' : 'maj';
  return { semis: mod12(pc - k.tonic), q, seventh: /7|9|11|13/.test(s) };
}

/** The roman numeral of any chord in a key ("V7", "♭VII", "ii"). */
export function chordRoman(name: string, key: string, mode?: Mode): string {
  const k = keyCtx(key, mode);
  const d = k && chordDegree(name, k);
  if (!d) return '';
  const r = romanFor(d.semis, d.q);
  const c = parseChord(name)!;
  const ext = c.suffix.replace(/^(m(?!aj)|min|dim|aug|°|\+)/, '');
  return r + (/^(7|maj7|9|11|13|m7)/.test(ext) ? ext.replace(/^m7/, '7') : (ext.match(/^(sus[24]?|add9|6)/)?.[0] ?? ''));
}

/**
 * A roman numeral as a chord in a key: "IV", "vi", "♭VII", "bVI", "V7",
 * "ii7", "Imaj7", "vii°", "V/V" (the dominant of V), "III" (major on 3).
 */
export function romanToChord(roman: string, key: string, mode?: Mode): string | null {
  const k = keyCtx(key, mode);
  if (!k) return null;
  const [main, of] = roman.split('/');
  let base = k.tonic;
  if (of) {
    const t = parseRoman(of);
    if (!t) return null;
    base = mod12(k.tonic + t.semis);
  }
  const r = parseRoman(main);
  if (!r) return null;
  // ♭VII and friends read as flats (B♭ in C, not A♯); ♯iv° as a sharp.
  const acc: Accidentals = of ? k.acc : /^[b♭]/.test(main) ? 'flat' : /^[#♯]/.test(main) ? 'sharp' : k.acc;
  return spell(mod12(base + r.semis), acc) + r.suffix;
}

function parseRoman(s: string): { semis: number; suffix: string } | null {
  const m = /^([b♭#♯]?)(VII|VI|V|IV|III|II|I|vii|vi|v|iv|iii|ii|i)(°|ø|\+)?(.*)$/.exec(s.trim());
  if (!m) return null;
  const idx = NUMERALS.indexOf(m[2].toUpperCase());
  let semis = MAJOR[idx];
  if (m[1] === 'b' || m[1] === '♭') semis -= 1;
  if (m[1] === '#' || m[1] === '♯') semis += 1;
  const lower = m[2] === m[2].toLowerCase();
  const rest = m[4];
  let suffix: string;
  if (m[3] === '°') suffix = rest === '7' ? 'dim7' : 'dim';
  else if (m[3] === 'ø') suffix = 'm7b5';
  else if (m[3] === '+') suffix = 'aug';
  else if (lower) suffix = 'm' + rest;
  else suffix = rest;
  return { semis: mod12(semis), suffix };
}

// ---- What comes next ----

export type SuggestionKind = 'diatonic' | 'borrowed' | 'secondary' | 'color';

export interface Suggestion {
  chord: string;
  roman: string;
  kind: SuggestionKind;
  /** Why: "resolves home", "deceptive", … */
  why: string;
  fn: HarmonicFunction | null;
}

// Common moves from each degree (major keys), most typical first.
const NEXT_MAJOR: Record<string, [string, string][]> = {
  I: [
    ['IV', 'lift to the four'],
    ['V', 'push to the five'],
    ['vi', 'to the relative minor'],
    ['ii', 'set up a ii–V'],
    ['iii', 'gentle step'],
  ],
  ii: [
    ['V', 'ii–V: wants to resolve'],
    ['IV', 'stay soft'],
    ['vii°', 'tension'],
    ['I', 'straight home'],
  ],
  iii: [
    ['vi', 'down a fifth'],
    ['IV', 'step up'],
    ['ii', 'circle on'],
  ],
  IV: [
    ['V', 'build to the five'],
    ['I', 'plagal: amen'],
    ['ii', 'darker pre-chorus'],
    ['vi', 'sad turn'],
  ],
  V: [
    ['I', 'resolves home'],
    ['vi', 'deceptive: fake-out'],
    ['IV', 'rock turnaround'],
  ],
  vi: [
    ['IV', 'the pop turn'],
    ['ii', 'circle of fifths'],
    ['V', 'lift'],
    ['iii', 'step down'],
  ],
  'vii°': [
    ['I', 'leading tone home'],
    ['iii', 'to the mediant'],
  ],
};
const NEXT_MINOR: Record<string, [string, string][]> = {
  i: [
    ['iv', 'down to the four'],
    ['♭VI', 'epic lift'],
    ['♭VII', 'step down'],
    ['V', 'harmonic: strong pull'],
    ['♭III', 'to the relative major'],
  ],
  'ii°': [
    ['V', 'minor ii–V'],
    ['i', 'home'],
  ],
  '♭III': [
    ['♭VI', 'brighter'],
    ['iv', 'back to minor'],
    ['♭VII', 'step down'],
  ],
  iv: [
    ['V', 'build to the five'],
    ['i', 'minor plagal'],
    ['♭VII', 'rock move'],
    ['v', 'soft five'],
  ],
  v: [
    ['i', 'soft resolution'],
    ['♭VI', 'deceptive'],
  ],
  V: [
    ['i', 'resolves home'],
    ['♭VI', 'deceptive'],
  ],
  '♭VI': [
    ['♭VII', 'climb'],
    ['iv', 'lean back'],
    ['♭III', 'brighter'],
    ['V', 'Andalusian pull'],
  ],
  '♭VII': [
    ['i', 'aeolian cadence'],
    ['♭III', 'relative major'],
    ['♭VI', 'step down'],
  ],
};

function helperFn(semis: number, q: Quality, k: KeyCtx): HarmonicFunction {
  return functionOf(semis, q, isMinorish(k.mode));
}

function sug(roman: string, key: string, k: KeyCtx, kind: SuggestionKind, why: string, mode?: Mode): Suggestion | null {
  const chord = romanToChord(roman, key, mode);
  if (!chord) return null;
  const d = chordDegree(chord, k);
  return { chord, roman, kind, why, fn: d ? helperFn(d.semis, d.q, k) : null };
}

/**
 * Chords that tend to follow `current` in a key, most typical first: the
 * usual diatonic moves, a secondary dominant into the strongest of them, a
 * borrowed chord or two, and resolutions for chords from outside the key.
 */
export function nextChords(current: string | null, key: string, mode?: Mode): Suggestion[] {
  const k = keyCtx(key, mode);
  if (!k) return [];
  const minorKey = isMinorish(k.mode);
  const out: Suggestion[] = [];
  const add = (s: Suggestion | null) => {
    if (s && !out.some((x) => x.chord === s.chord) && s.chord !== current) out.push(s);
  };
  const dia = diatonic(key, mode);
  if (!current) {
    for (const c of dia.slice(0, 6))
      add({
        chord: c.name,
        roman: c.roman,
        kind: 'diatonic',
        why: c.degree === 1 ? 'start home' : 'in the key',
        fn: c.fn,
      });
    return out;
  }
  const d = chordDegree(current, k);
  if (!d) return nextChords(null, key, mode);
  const roman = romanFor(d.semis, d.q);
  const table = minorKey ? NEXT_MINOR : NEXT_MAJOR;
  const moves = table[roman];
  if (moves) {
    for (const [r, why] of moves) add(sug(r, key, k, inKey(r, key, mode) ? 'diatonic' : 'borrowed', why, mode));
    // The dominant of where it's going strongest (not when that's home: that's just V).
    const target = moves.find(([r]) => !/^(I|i)$/.test(r) && /^(ii|iii|IV|iv|V|vi|♭VI|♭III)$/.test(r));
    if (target) add(sug(`V7/${target[0].replace(/°$/, '')}`, key, k, 'secondary', `pulls to ${target[0]}`, mode));
  } else if (d.q === 'maj' && !inKeyChord(current, dia)) {
    // A major chord from outside the key: likely a secondary dominant; resolve down a fifth.
    const t = dia.find((c) => mod12(noteIndex(parseChord(c.name)!.root)! - k.tonic) === mod12(d.semis - 7));
    if (t)
      add({
        chord: t.name,
        roman: t.roman,
        kind: 'diatonic',
        why: 'resolves down a fifth',
        fn: t.fn,
      });
  }
  if (!out.some((s) => s.roman === (minorKey ? 'i' : 'I'))) add(sug(minorKey ? 'i' : 'I', key, k, 'diatonic', 'home', mode));
  // A borrowed colour.
  if (!minorKey) {
    if (roman === 'IV' || roman === 'I') add(sug('iv', key, k, 'borrowed', 'minor four: bittersweet', mode));
    if (roman === 'I' || roman === 'V') add(sug('♭VII', key, k, 'borrowed', 'mixolydian rock', mode));
    if (roman === 'IV' || roman === 'vi') add(sug('♭VI', key, k, 'borrowed', 'cinematic', mode));
  } else if (roman === 'i' || roman === 'iv') add(sug('IV', key, k, 'borrowed', 'dorian lift', mode));
  return out;
}

const inKeyChord = (name: string, dia: HelperChord[]) => dia.some((c) => c.name === name);
function inKey(roman: string, key: string, mode?: Mode): boolean {
  const c = romanToChord(roman, key, mode);
  return !!c && inKeyChord(c, diatonic(key, mode));
}

/** Chords borrowed from the parallel key (minor ones in a major key, and back). */
export function borrowedChords(key: string, mode?: Mode): Suggestion[] {
  const k = keyCtx(key, mode);
  if (!k) return [];
  const list: [string, string][] = isMinorish(k.mode)
    ? [
        ['IV', 'dorian four'],
        ['V', 'major five: strong pull'],
        ['I', 'picardy: end bright'],
        ['♭II', 'neapolitan'],
        ['ii', 'major-key two'],
      ]
    : [
        ['iv', 'minor four'],
        ['♭VII', 'flat seven'],
        ['♭VI', 'flat six'],
        ['♭III', 'flat three'],
        ['v', 'minor five'],
        ['♭II', 'neapolitan'],
      ];
  return list.map(([r, why]) => sug(r, key, k, 'borrowed', why, mode)).filter((s): s is Suggestion => !!s);
}

/** A dominant seventh a fifth above each chord of the key it can lead to (V/ii … V/vi). */
export function secondaryDominants(key: string, mode?: Mode): Suggestion[] {
  const k = keyCtx(key, mode);
  if (!k) return [];
  const targets = isMinorish(k.mode) ? ['iv', 'v', '♭VI', '♭III', '♭VII'] : ['ii', 'iii', 'IV', 'V', 'vi'];
  return targets.map((t) => sug(`V7/${t}`, key, k, 'secondary', `leads to ${romanToChord(t, key, mode)}`, mode)).filter((s): s is Suggestion => !!s);
}

/** Colour versions of a chord: suspensions, add9, sevenths, sixths, its first inversion. */
export function colorVariations(chord: string): string[] {
  const c = parseChord(chord);
  if (!c) return [];
  const root = c.root;
  const minor = /^m(?!aj)/.test(c.suffix);
  const flat = root.endsWith('b') || ['F'].includes(root);
  const third = transposeNote(root, minor ? 3 : 4, flat ? 'flat' : 'sharp');
  const list = minor
    ? [`${root}m7`, `${root}m9`, `${root}m(add9)`, `${root}sus2`, `${root}sus4`, `${root}m6`, `${root}m/${third}`]
    : [`${root}sus2`, `${root}sus4`, `${root}add9`, `${root}maj7`, `${root}6`, `${root}7`, `${root}/${third}`];
  return list.filter((x) => x !== chord);
}

// ---- Progressions ----

export interface Progression {
  id: string;
  name: string;
  /** For minor keys (true), major (false) or either (null). */
  minor: boolean | null;
  romans: string[];
  feel?: string;
}

export const PROGRESSIONS: Progression[] = [
  {
    id: 'pop',
    name: 'Pop (I–V–vi–IV)',
    minor: false,
    romans: ['I', 'V', 'vi', 'IV'],
  },
  {
    id: 'sensitive',
    name: 'Sensitive (vi–IV–I–V)',
    minor: false,
    romans: ['vi', 'IV', 'I', 'V'],
  },
  {
    id: 'doowop',
    name: "'50s (I–vi–IV–V)",
    minor: false,
    romans: ['I', 'vi', 'IV', 'V'],
  },
  {
    id: 'folk',
    name: 'Folk (I–IV–I–V)',
    minor: false,
    romans: ['I', 'IV', 'I', 'V'],
  },
  {
    id: 'iiVI',
    name: 'Jazz ii–V–I',
    minor: false,
    romans: ['ii7', 'V7', 'Imaj7', 'Imaj7'],
  },
  {
    id: 'royal',
    name: 'Royal road (IV–V–iii–vi)',
    minor: false,
    romans: ['IV', 'V', 'iii', 'vi'],
  },
  {
    id: 'mixo',
    name: 'Mixolydian rock (I–♭VII–IV–I)',
    minor: false,
    romans: ['I', '♭VII', 'IV', 'I'],
  },
  {
    id: 'canon',
    name: 'Canon (I–V–vi–iii–IV–I–IV–V)',
    minor: false,
    romans: ['I', 'V', 'vi', 'iii', 'IV', 'I', 'IV', 'V'],
  },
  {
    id: 'blues',
    name: '12-bar blues',
    minor: null,
    romans: ['I7', 'I7', 'I7', 'I7', 'IV7', 'IV7', 'I7', 'I7', 'V7', 'IV7', 'I7', 'V7'],
    feel: 'shuffle',
  },
  {
    id: 'andalusian',
    name: 'Andalusian (i–♭VII–♭VI–V)',
    minor: true,
    romans: ['i', '♭VII', '♭VI', 'V'],
  },
  {
    id: 'epic',
    name: 'Epic minor (i–♭VI–♭III–♭VII)',
    minor: true,
    romans: ['i', '♭VI', '♭III', '♭VII'],
  },
  {
    id: 'aeolian',
    name: 'Aeolian (i–♭VII–♭VI–♭VII)',
    minor: true,
    romans: ['i', '♭VII', '♭VI', '♭VII'],
  },
  {
    id: 'minorplagal',
    name: 'Minor plagal (i–iv–i–V)',
    minor: true,
    romans: ['i', 'iv', 'i', 'V'],
  },
];

/** A progression's chords in a key. Minor ones in a major key are played from its relative minor (vi). */
export function progressionChords(p: Progression, key: string): string[] {
  const k = parseKey(key);
  if (!k) return [];
  let tonicKey = key;
  if (p.minor === true && !k.minor) tonicKey = transposeNote('C', mod12(k.pc + 9), accidentalsForKey(key) ?? 'sharp') + 'm';
  if (p.minor === false && k.minor) tonicKey = transposeNote('C', mod12(k.pc + 3), accidentalsForKey(key) ?? 'sharp');
  return p.romans.map((r) => romanToChord(r, tonicKey) ?? '').filter(Boolean);
}

export const FUNCTION_LABELS: Record<HarmonicFunction, string> = {
  tonic: 'Home',
  subdominant: 'Away',
  dominant: 'Tension',
};

/** All 12 major key names and their relative minors, spelt as people write them. */
export const KEY_NAMES = ['C', 'G', 'D', 'A', 'E', 'B', 'F#', 'Db', 'Ab', 'Eb', 'Bb', 'F'];
export const MINOR_KEY_NAMES = ['Am', 'Em', 'Bm', 'F#m', 'C#m', 'G#m', 'D#m', 'Bbm', 'Fm', 'Cm', 'Gm', 'Dm'];
