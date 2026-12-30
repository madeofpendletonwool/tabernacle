// Chord shapes come from the open chords-db project (MIT,
// github.com/tombatossals/chords-db), loaded on demand.

import { noteIndex, parseChord } from './music';
import { bassShapes } from './bass';

export interface Shape {
  frets: number[]; // per string, lowest first (guitar E A D G B E, ukulele G C E A); -1 muted, 0 open; relative to baseFret
  fingers: number[];
  baseFret: number;
  barres: number[];
  capo?: boolean;
  /** Bass boxes: the string the root (the note to play) is on; the other dots are its fifth and octave. */
  root?: number;
}

export interface ChordShapes {
  name: string;
  shapes: Shape[];
  /** Shown when we fell back to a simpler chord than the one written. */
  approx: string | null;
}

interface DbChord {
  key: string;
  suffix: string;
  positions: Shape[];
}
interface Db {
  chords: Record<string, DbChord[]>;
}

/** Instruments that chord diagrams can be drawn for. */
export type Instrument = 'guitar' | 'bass' | 'ukulele' | 'piano';
/** The ones drawn from the chord library (piano is computed, see piano.ts). */
export type Fretted = 'guitar' | 'ukulele';
/** Instruments with strings: the library's, plus bass (computed, see bass.ts). */
export type Stringed = Fretted | 'bass';

export const INSTRUMENTS: { id: Instrument; label: string; short: string }[] = [
  { id: 'guitar', label: 'Guitar', short: 'Guitar' },
  { id: 'bass', label: 'Bass', short: 'Bass' },
  { id: 'ukulele', label: 'Ukulele', short: 'Uke' },
  { id: 'piano', label: 'Piano', short: 'Piano' },
];

export function isInstrument(v: unknown): v is Instrument {
  return v === 'guitar' || v === 'bass' || v === 'ukulele' || v === 'piano';
}

const dbs: Partial<Record<Fretted, Db>> = {};
const loading: Partial<Record<Fretted, Promise<Db>>> = {};

const IMPORTS: Record<Fretted, () => Promise<{ default?: unknown }>> = {
  guitar: () => import('@tombatossals/chords-db/lib/guitar.json'),
  ukulele: () => import('@tombatossals/chords-db/lib/ukulele.json'),
};

export function loadChordDb(inst: Fretted = 'guitar'): Promise<Db> {
  const have = dbs[inst];
  if (have) return Promise.resolve(have);
  loading[inst] ??= IMPORTS[inst]().then((m) => {
    const db = (m.default ?? m) as unknown as Db;
    dbs[inst] = db;
    return db;
  });
  return loading[inst];
}

export function chordDbReady(inst: Fretted = 'guitar'): boolean {
  return dbs[inst] !== undefined;
}

/** Load whatever diagrams for this instrument need (nothing, for piano and bass). */
export function loadDiagrams(inst: Instrument): Promise<unknown> {
  return inst === 'piano' || inst === 'bass' ? Promise.resolve() : loadChordDb(inst);
}

export function diagramsReady(inst: Instrument): boolean {
  return inst === 'piano' || inst === 'bass' || chordDbReady(inst);
}

// Each library names keys its own way.
const DB_KEYS: Record<Fretted, string[]> = {
  guitar: ['C', 'Csharp', 'D', 'Eb', 'E', 'F', 'Fsharp', 'G', 'Ab', 'A', 'Bb', 'B'],
  ukulele: ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'],
};
const DB_BASS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'];

const ALIASES: Record<string, string> = {
  '': 'major', maj: 'major', M: 'major',
  m: 'minor', min: 'minor', mi: 'minor', '-': 'minor',
  M7: 'maj7', Maj7: 'maj7', 'Δ': 'maj7', 'Δ7': 'maj7', '^7': 'maj7', '^': 'maj7',
  M9: 'maj9', Maj9: 'maj9', M11: 'maj11', M13: 'maj13',
  min7: 'm7', mi7: 'm7', '-7': 'm7', min6: 'm6', '-6': 'm6', min9: 'm9', '-9': 'm9',
  '°': 'dim', 'º': 'dim', o: 'dim', '°7': 'dim7', 'º7': 'dim7', o7: 'dim7',
  'ø': 'm7b5', 'ø7': 'm7b5', 'm7-5': 'm7b5', '-7b5': 'm7b5',
  '+': 'aug', '+5': 'aug', '#5': 'aug', '+7': 'aug7', '7+': 'aug7', '7#5': 'aug7', '7+5': 'aug7',
  sus: 'sus4', '7sus': '7sus4', '2': 'sus2', sus2sus4: 'sus4',
  add2: 'add9', madd2: 'madd9', 'm(add9)': 'madd9', '(add9)': 'add9',
  mM7: 'mmaj7', mMaj7: 'mmaj7', 'm(maj7)': 'mmaj7', minmaj7: 'mmaj7', '-maj7': 'mmaj7',
  '6/9': '69', '6add9': '69', 'm6/9': 'm69', '7-9': '7b9', '7+9': '7#9', dom7: '7',
};

export function normalizeSuffix(raw: string): string {
  if (raw in ALIASES) return ALIASES[raw];
  const stripped = raw.replace(/[(),]/g, '');
  if (stripped in ALIASES) return ALIASES[stripped];
  return stripped;
}

/** Progressively simpler suffixes to try when the exact chord is not in the db. */
export function fallbacks(suffix: string): string[] {
  const minor = /^m(?!aj)/.test(suffix) || suffix === 'minor';
  const out: string[] = [];
  if (minor) {
    if (/7/.test(suffix)) out.push('m7');
    out.push('minor');
  } else {
    if (/^maj/.test(suffix)) out.push('maj7');
    if (/sus2/.test(suffix)) out.push('sus2');
    if (/sus/.test(suffix)) out.push(/7|9|11|13/.test(suffix) ? '7sus4' : 'sus4');
    if (/dim/.test(suffix)) out.push('dim');
    if (/aug|\+/.test(suffix)) out.push('aug');
    if (/9|11|13/.test(suffix)) out.push('7');
    if (/7/.test(suffix)) out.push('7');
    out.push('major');
  }
  return out;
}

function powerChord(rootIdx: number): Shape {
  const e = (rootIdx - 4 + 12) % 12; // fret of the root on the low E string
  if (e === 0) return { frets: [0, 2, 2, -1, -1, -1], fingers: [0, 1, 2, 0, 0, 0], baseFret: 1, barres: [] };
  if (e <= 7) return { frets: [1, 3, 3, -1, -1, -1], fingers: [1, 3, 4, 0, 0, 0], baseFret: e, barres: [] };
  const a = (rootIdx - 9 + 12) % 12;
  if (a === 0) return { frets: [-1, 0, 2, 2, -1, -1], fingers: [0, 0, 1, 2, 0, 0], baseFret: 1, barres: [] };
  return { frets: [-1, 1, 3, 3, -1, -1], fingers: [0, 1, 3, 4, 0, 0], baseFret: a, barres: [] };
}

/**
 * Root and fifth on a GCEA ukulele: root on the C string (fret r), fifth on
 * the E string and the octave on the A string (both fret r + 3), G muted.
 */
function ukePowerChord(rootIdx: number): Shape {
  if (rootIdx === 0) return { frets: [-1, 0, 3, 3], fingers: [0, 0, 3, 4], baseFret: 1, barres: [] };
  return { frets: [-1, 1, 4, 4], fingers: [0, 1, 3, 4], baseFret: rootIdx, barres: [] };
}

const cache = new Map<string, ChordShapes | null>();

/** Look up shapes for a chord name. Needs loadChordDb(inst) to have resolved (not for bass). */
export function lookupChord(name: string, inst: Stringed = 'guitar'): ChordShapes | null {
  if (inst === 'bass') {
    const shapes = bassShapes(name);
    return shapes.length ? { name, shapes, approx: null } : null;
  }
  const db = dbs[inst];
  if (!db) return null;
  const key = inst + ':' + name;
  if (cache.has(key)) return cache.get(key)!;
  const result = lookup(db, inst, name);
  cache.set(key, result);
  return result;
}

function lookup(db: Db, inst: Fretted, name: string): ChordShapes | null {
  const c = parseChord(name);
  if (!c) return null;
  const idx = noteIndex(c.root);
  if (idx === undefined) return null;
  const list = db.chords[DB_KEYS[inst][idx]] ?? [];
  const find = (suffix: string) => list.find((x) => x.suffix === suffix);

  const raw = c.suffix.replace(/[()]/g, '');
  if (raw === '5') return { name, shapes: [inst === 'guitar' ? powerChord(idx) : ukePowerChord(idx)], approx: null };

  const suffix = normalizeSuffix(c.suffix);

  if (c.bass) {
    const b = noteIndex(c.bass);
    if (b !== undefined && (suffix === 'major' || suffix === 'minor')) {
      const hit = find((suffix === 'minor' ? 'm/' : '/') + DB_BASS[b]);
      if (hit) return { name, shapes: hit.positions, approx: null };
    }
  }

  const note = c.bass ? ` (bass ${c.bass} not shown)` : '';
  const exact = find(suffix);
  if (exact) return { name, shapes: exact.positions, approx: note ? `Shown without the slash bass${note}` : null };

  for (const f of fallbacks(suffix)) {
    const hit = find(f);
    if (hit) {
      const label = c.root + (f === 'major' ? '' : f === 'minor' ? 'm' : f);
      return { name, shapes: hit.positions, approx: `Not in the chord library; showing ${label}${note}` };
    }
  }
  return null;
}
