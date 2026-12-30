// Tunings for the tuner, and reading a song's tuning (as Ultimate Guitar
// gives it: "E A D G B E", "Eb Ab Db Gb Bb Eb", "Drop D"…) into one.

import { centsBetween, midiFreq, NOTE_NAMES } from './pitch';

export type TunerInstrument = 'guitar' | 'ukulele' | 'bass' | 'chromatic';

export interface Tuning {
  id: string;
  instrument: TunerInstrument;
  name: string;
  /** MIDI notes, lowest-pitched string first (ukulele: string order, G C E A). */
  strings: number[];
  /** How to spell black keys: E♭ standard is flats, open D has an F♯. */
  spell?: 'flat' | 'sharp';
}

export const TUNINGS: Tuning[] = [
  { id: 'standard', instrument: 'guitar', name: 'Standard', strings: [40, 45, 50, 55, 59, 64] },
  { id: 'drop-d', instrument: 'guitar', name: 'Drop D', strings: [38, 45, 50, 55, 59, 64] },
  { id: 'eb', instrument: 'guitar', name: 'E♭ standard', strings: [39, 44, 49, 54, 58, 63], spell: 'flat' },
  { id: 'd', instrument: 'guitar', name: 'D standard', strings: [38, 43, 48, 53, 57, 62] },
  { id: 'drop-c', instrument: 'guitar', name: 'Drop C', strings: [36, 43, 48, 53, 57, 62] },
  { id: 'dadgad', instrument: 'guitar', name: 'DADGAD', strings: [38, 45, 50, 55, 57, 62] },
  { id: 'open-g', instrument: 'guitar', name: 'Open G', strings: [38, 43, 50, 55, 59, 62] },
  { id: 'open-d', instrument: 'guitar', name: 'Open D', strings: [38, 45, 50, 54, 57, 62] },
  { id: 'open-e', instrument: 'guitar', name: 'Open E', strings: [40, 47, 52, 56, 59, 64] },
  { id: 'uke', instrument: 'ukulele', name: 'Ukulele GCEA', strings: [67, 60, 64, 69] },
  { id: 'uke-low-g', instrument: 'ukulele', name: 'Ukulele low G', strings: [55, 60, 64, 69] },
  { id: 'bass', instrument: 'bass', name: 'Bass EADG', strings: [28, 33, 38, 43] },
  { id: 'bass-5', instrument: 'bass', name: 'Bass 5-string BEADG', strings: [23, 28, 33, 38, 43] },
  // Any note: no strings.
  { id: 'chromatic', instrument: 'chromatic', name: 'Chromatic', strings: [] },
];

export const DEFAULT_TUNING = TUNINGS[0];

export const tuningById = (id: string | null | undefined): Tuning | undefined => TUNINGS.find((t) => t.id === id);

export const INSTRUMENT_LABELS: Record<TunerInstrument, string> = { guitar: 'Guitar', ukulele: 'Ukulele', bass: 'Bass', chromatic: 'Any instrument' };

const pc = (m: number) => ((m % 12) + 12) % 12;

const FLATS = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];
const SHARPS = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];

/** A string's note name, spelt the tuning's way (else the tuner's usual names). */
export function stringLabel(midi: number, spell?: 'flat' | 'sharp'): string {
  return (spell === 'flat' ? FLATS : spell === 'sharp' ? SHARPS : NOTE_NAMES)[pc(midi)];
}

/** The notes of a tuning in letters: "E A D G B E". */
export const tuningNotes = (t: Pick<Tuning, 'strings' | 'spell'>) => t.strings.map((m) => stringLabel(m, t.spell)).join(' ');

const LETTER: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** "Eb", "D#", "F♯", "bb"… → pitch class, or null. */
export function parseNote(s: string): number | null {
  const m = /^([A-Ga-g])(#|♯|b|♭|s|is|es)?$/.exec(s.trim());
  if (!m) return null;
  let p = LETTER[m[1].toUpperCase()];
  const acc = m[2];
  if (acc === '#' || acc === '♯' || acc === 's' || acc === 'is') p++;
  else if (acc === 'b' || acc === '♭' || acc === 'es') p--;
  return pc(p);
}

/** "E A D G B E", "EADGBE", "D-A-D-G-A-D", "Eb Ab Db Gb Bb Eb" → pitch classes, low string first. */
export function parseNotes(s: string): number[] | null {
  const t = s.trim();
  if (!t) return null;
  let parts = t.split(/[\s,\-/|]+/).filter(Boolean);
  if (parts.length === 1) {
    // Run together ("EADGBE", "DbAbDbGbBbEb", "dadgad"). With capitals, a
    // lowercase b is a flat; all lowercase, every letter is a string.
    const re = /[A-G]/.test(t) ? /[A-G](?:#|♯|b|♭)?/g : /[a-g](?:#|♯|♭)?/g;
    parts = t.match(re) ?? [];
    if (parts.join('').length !== t.length) return null;
  }
  const out: number[] = [];
  for (const p of parts) {
    const n = parseNote(p);
    if (n === null) return null;
    out.push(n);
  }
  return out.length ? out : null;
}

/**
 * Put pitch classes into octaves: each string goes to the note nearest the
 * same string of the reference tuning (so "D A D G B E" lowers the low E to
 * D2, not raises it to D3).
 */
function voice(pcs: number[], ref: number[]): number[] {
  return pcs.map((p, i) => {
    const r = ref[i];
    const up = r + pc(p - r);
    return up - r > 6 ? up - 12 : up; // nearest: at most a tritone up, else down
  });
}

const same = (a: number[], b: number[]) => a.length === b.length && a.every((v, i) => v === b[i]);
const samePcs = (a: number[], b: number[]) => a.length === b.length && a.every((v, i) => pc(v) === pc(b[i]));

const NAME_ALIASES: [RegExp, string][] = [
  [/^(e\s*)?standard( tuning)?$|^normal$|^eadgbe$/, 'standard'],
  [/^drop\s*d$/, 'drop-d'],
  [/half\s*step\s*down|^e\s*(b|♭|flat)( standard)?$|^d\s*(#|♯|sharp)( standard)?$|^1\/2 step down$/, 'eb'],
  [/(full|whole)\s*step\s*down|^d standard$|^1 step down$/, 'd'],
  [/^drop\s*c$/, 'drop-c'],
  [/^dadgad$/, 'dadgad'],
  [/^open\s*g$/, 'open-g'],
  [/^open\s*d$/, 'open-d'],
  [/^open\s*e$/, 'open-e'],
];

export interface SongTuning {
  tuning: Tuning;
  /** Shown when the song's tuning couldn't be used as is. */
  note: string;
}

/**
 * The tuning to preselect for a song: its notes (`tuning`), else its name
 * (`tuning_name`), matched to a known tuning where possible; a six-string
 * tuning we don't list becomes a custom one. The reader's instrument picks
 * ukulele (or bass) for a song in standard guitar tuning.
 */
export function songTuning(tuning: string | null | undefined, tuningName: string | null | undefined, instrument?: string): SongTuning {
  const notes = (tuning ?? '').trim();
  const name = (tuningName ?? '').trim();
  const pcs = notes ? parseNotes(notes) : null;
  const plain = (t: Tuning, note = ''): SongTuning => ({ tuning: t, note });
  const isStandard = !notes || (pcs && samePcs(pcs, DEFAULT_TUNING.strings));
  const nameKey = name.toLowerCase();
  const namedStandard = !name || NAME_ALIASES[0][0].test(nameKey);

  if (isStandard && namedStandard) {
    if (instrument === 'ukulele') return plain(tuningById('uke')!);
    if (instrument === 'bass') return plain(tuningById('bass')!);
    return plain(DEFAULT_TUNING);
  }

  if (pcs) {
    if (pcs.length === 6 && instrument === 'bass') {
      // A guitar tuning on a bass song: the bass tunes its four low strings the same way.
      const strings = voice(pcs.slice(0, 4), tuningById('bass')!.strings);
      const known = TUNINGS.find((t) => t.instrument === 'bass' && same(t.strings, strings));
      if (known) return plain(known);
      const spell = /#|♯/.test(notes) ? 'sharp' : /[A-G](b|♭)/.test(notes) ? 'flat' : undefined;
      return plain({ id: 'song', instrument: 'bass', name: name || 'From the song', strings, spell });
    }
    if (pcs.length === 6) {
      const strings = voice(pcs, DEFAULT_TUNING.strings);
      const known = TUNINGS.find((t) => t.instrument === 'guitar' && same(t.strings, strings));
      if (known) return plain(known);
      // E.g. "C G D G B D" (open C-ish) or a half-step-down drop D: still tunable.
      const spell = /#|♯/.test(notes) ? 'sharp' : /[A-G](b|♭)/.test(notes) ? 'flat' : undefined;
      return plain({ id: 'song', instrument: 'guitar', name: name || 'From the song', strings, spell });
    }
    if (pcs.length === 5) {
      const b5 = tuningById('bass-5')!;
      if (samePcs(b5.strings, pcs)) return plain(b5);
    }
    if (pcs.length === 4) {
      const uke = TUNINGS.filter((t) => t.instrument === 'ukulele').find((t) => samePcs(t.strings, pcs));
      if (uke) return plain(uke);
      const bass = tuningById('bass')!;
      if (samePcs(bass.strings, pcs)) return plain(bass);
      if (instrument === 'bass') {
        const spell = /#|♯/.test(notes) ? 'sharp' : /[A-G](b|♭)/.test(notes) ? 'flat' : undefined;
        return plain({ id: 'song', instrument: 'bass', name: name || 'From the song', strings: voice(pcs, bass.strings), spell });
      }
    }
  }
  if (name) {
    for (const [re, id] of NAME_ALIASES) if (re.test(nameKey)) return plain(tuningById(id)!);
  }
  const what = [notes, name && name !== notes ? `(${name})` : ''].filter(Boolean).join(' ');
  return plain(DEFAULT_TUNING, `This song's tuning ${what ? `“${what}” ` : ''}isn't one the tuner knows, so it shows standard tuning.`);
}

export interface StringMatch {
  /** Index into the tuning's strings. */
  index: number;
  /** Cents from that string's note (positive: sharp). */
  cents: number;
}

/** The string a pitch is nearest to (by cents), with A4 at `a4`; index −1 with no strings. */
export function nearestString(freq: number, t: Pick<Tuning, 'strings'>, a4 = 440): StringMatch {
  let best: StringMatch = { index: -1, cents: Infinity };
  t.strings.forEach((m, index) => {
    const cents = centsBetween(freq, midiFreq(m, a4));
    if (Math.abs(cents) < Math.abs(best.cents)) best = { index, cents };
  });
  return best;
}

export const A4_MIN = 432;
export const A4_MAX = 446;
export const clampA4 = (v: number) => Math.round(Math.min(A4_MAX, Math.max(A4_MIN, v)));

/** Within this many cents counts as in tune. */
export const IN_TUNE_CENTS = 5;

/** In auto mode, a pitch this close to a string (cents) is taken as that string being tuned. */
export const STRING_CAPTURE_CENTS = 150;

export interface TunerTarget {
  /** The note aimed for. */
  midi: number;
  /** Its string, or −1 (chromatic). */
  string: number;
  /** Cents from it (positive: sharp). */
  cents: number;
}

/**
 * What the needle shows for a pitch. A picked string: always that string.
 * Auto: the nearest string when within a semitone and a half (so a string
 * a semitone off still says which way to go), else the nearest note.
 */
export function tunerTarget(freq: number, t: Pick<Tuning, 'strings'>, a4: number, picked: number | null): TunerTarget {
  if (picked !== null && t.strings[picked] !== undefined) {
    const midi = t.strings[picked];
    return { midi, string: picked, cents: centsBetween(freq, midiFreq(midi, a4)) };
  }
  const s = nearestString(freq, t, a4);
  if (s.index >= 0 && Math.abs(s.cents) <= STRING_CAPTURE_CENTS) return { midi: t.strings[s.index], string: s.index, cents: s.cents };
  const midi = Math.round(69 + 12 * Math.log2(freq / a4));
  return { midi, string: -1, cents: centsBetween(freq, midiFreq(midi, a4)) };
}
