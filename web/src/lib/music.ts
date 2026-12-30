// Chord names, transposition and key spelling.

const SHARPS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLATS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

const NOTE_INDEX: Record<string, number> = {
  C: 0, 'B#': 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, Fb: 4, 'E#': 5, F: 5,
  'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11, Cb: 11,
};

export type Accidentals = 'sharp' | 'flat';

export interface Chord {
  root: string;
  suffix: string;
  bass: string | null;
}

// Root, then a suffix of chord-ish characters, then an optional /bass.
// "6/9" is a suffix, not a slash chord.
const CHORD_RE = /^([A-G](?:#|b)?)((?:6\/9|[^/\s])*)(?:\/([A-G](?:#|b)?))?$/;
const SUFFIX_RE = /^(?:6\/9|maj|min|mi|m|M|dim|aug|sus|add|no|omit|alt|[0-9]|[#b+\-°ºøΔ()^,])*$/;

export function noteIndex(note: string): number | undefined {
  return NOTE_INDEX[note];
}

export function parseChord(name: string): Chord | null {
  const m = CHORD_RE.exec(name.trim());
  if (!m) return null;
  return { root: m[1], suffix: m[2], bass: m[3] ?? null };
}

/** Stricter check used to spot chord lines in plain-text tabs. */
export function looksLikeChord(token: string): boolean {
  const c = parseChord(token);
  return !!c && SUFFIX_RE.test(c.suffix);
}

export function transposeNote(note: string, semitones: number, acc: Accidentals): string {
  const i = NOTE_INDEX[note];
  if (i === undefined) return note;
  const j = (((i + semitones) % 12) + 12) % 12;
  return (acc === 'flat' ? FLATS : SHARPS)[j];
}

export function transposeChord(name: string, semitones: number, acc: Accidentals): string {
  const c = parseChord(name);
  if (!c) return name;
  if (semitones === 0) return name;
  const root = transposeNote(c.root, semitones, acc);
  const bass = c.bass ? '/' + transposeNote(c.bass, semitones, acc) : '';
  return root + c.suffix + bass;
}

const FLAT_MAJOR = new Set([5, 10, 3, 8, 1, 6]); // F Bb Eb Ab Db Gb
const FLAT_MINOR = new Set([2, 7, 0, 5, 10, 3]); // Dm Gm Cm Fm Bbm Ebm

export function isMinorKey(key: string): boolean {
  const c = parseChord(key.replace(/\s*(minor|min)$/i, 'm'));
  return !!c && /^m(?!aj)/.test(c.suffix);
}

/** Pick sharps or flats for a key (given as a chord-like name, e.g. "Bb" or "F#m"). */
export function accidentalsForKey(key: string): Accidentals | null {
  const c = parseChord(key.replace(/\s*(minor|min)$/i, 'm').replace(/\s*major$/i, ''));
  if (!c) return null;
  const i = NOTE_INDEX[c.root];
  if (i === undefined) return null;
  const minor = /^m(?!aj)/.test(c.suffix);
  return (minor ? FLAT_MINOR : FLAT_MAJOR).has(i) ? 'flat' : 'sharp';
}

export function transposeKey(key: string, semitones: number): string {
  const norm = key.replace(/\s*(minor|min)$/i, 'm').replace(/\s*major$/i, '');
  const c = parseChord(norm);
  if (!c) return key;
  // Spell the new key with whatever reads naturally for it.
  const minor = /^m(?!aj)/.test(c.suffix);
  const target = (((NOTE_INDEX[c.root] + semitones) % 12) + 12) % 12;
  const flat = (minor ? FLAT_MINOR : FLAT_MAJOR).has(target);
  return (flat ? FLATS : SHARPS)[target] + (minor ? 'm' : '');
}

/** Best guess at a song's key when the source gives none: its first chord. */
export function guessKey(chords: string[]): string | null {
  for (const name of chords) {
    const c = parseChord(name);
    if (c) return c.root + (/^m(?!aj)/.test(c.suffix) ? 'm' : '');
  }
  return null;
}

/** Choose spelling for a transposed song. */
export function chooseAccidentals(
  key: string | null,
  semitones: number,
  chords: string[],
  override: Accidentals | 'auto',
): Accidentals {
  if (override !== 'auto') return override;
  if (key) {
    const acc = accidentalsForKey(transposeKey(key, semitones));
    if (acc) return acc;
  }
  let flats = 0;
  let sharps = 0;
  for (const name of chords) {
    const c = parseChord(name);
    if (!c) continue;
    if (c.root.endsWith('b')) flats++;
    if (c.root.endsWith('#')) sharps++;
  }
  return flats > sharps ? 'flat' : 'sharp';
}

const STANDARD_TUNING = ['E', 'A', 'D', 'G', 'B', 'E'];

export function isStandardTuning(tuning: string): boolean {
  const t = tuning.trim().toUpperCase().replace(/\s+/g, '');
  return t === '' || t === 'EADGBE' || t === STANDARD_TUNING.join('');
}
