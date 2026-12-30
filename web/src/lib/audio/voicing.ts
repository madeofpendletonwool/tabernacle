// Which notes to play for a chord: the exact voicing shown in its diagram,
// as MIDI note numbers. Pure functions only (no Web Audio here).

import { lookupChord, type Instrument, type Shape, type Stringed } from '../chorddb';
import { BASS_TUNING, bassMidi } from '../bass';
import { inversionCount, pianoChord, type PianoChord } from '../piano';

/** Open-string pitches, lowest string first, matching chords-db's string order. */
export const TUNINGS: Record<Stringed, number[]> = {
  guitar: [40, 45, 50, 55, 59, 64], // E2 A2 D3 G3 B3 E4
  ukulele: [67, 60, 64, 69], // G4 C4 E4 A4: re-entrant (high G)
  bass: BASS_TUNING, // E1 A1 D2 G2
};

/** Piano diagrams start at a C; that C sounds as C3. */
const PIANO_BASE = 48;

export interface ChordNotes {
  /** MIDI notes in the order they're struck: string order (low string first) or low to high. */
  notes: number[];
  /** Where the notes came from: a library shape, the piano voicing, or chord theory. */
  source: 'shape' | 'piano' | 'theory' | 'none';
}

/**
 * Pitch of each string for a fretted shape, null for a muted string. capo
 * raises everything (open strings ring at the capo).
 */
export function shapeMidi(shape: Shape, inst: Stringed, capo = 0): (number | null)[] {
  const tuning = TUNINGS[inst];
  return shape.frets.map((f, i) => {
    if (f < 0 || tuning[i] === undefined) return null;
    return tuning[i] + capo + (f === 0 ? 0 : f + shape.baseFret - 1);
  });
}

/** The keys of a piano diagram as MIDI notes, low to high. */
export function pianoMidi(chord: PianoChord, shift = 0): number[] {
  return chord.keys.map((k) => PIANO_BASE + k + shift);
}

/**
 * A playable voicing built from chord theory, for chords with no shape: the
 * root (or slash bass) low, the chord in close position above it. Guitar
 * keeps the bass on the low strings (E2–D♯3); ukulele sits around middle C.
 */
export function theoryMidi(name: string, inst: Instrument): number[] {
  const chord = pianoChord(name);
  if (!chord) return [];
  const bassPc = (chord.bass ?? chord.root) % 12;
  // Close voicing above the bass, as the piano builds it.
  const rel = chord.keys.map((k) => k - chord.keys[0]);
  if (inst === 'ukulele') {
    const start = 60 + (chord.keys[0] % 12); // C4..B4
    return rel.map((r) => start + r).filter((n) => n <= 81).slice(0, 4);
  }
  if (inst === 'piano') return pianoMidi(chord);
  if (inst === 'bass') {
    const root = 28 + ((bassPc - 4 + 12) % 12); // E1..D#2
    return [root, root + 12];
  }
  const bass = 40 + ((bassPc - 4 + 12) % 12); // E2..D#3
  const slash = chord.bass !== null && chord.keys.length > 1;
  let upperStart = 48 + (chord.keys[slash ? 1 : 0] % 12); // C3..B3
  while (upperStart <= bass + 2) upperStart += 12;
  const upperRel = slash ? chord.keys.slice(1).map((k) => k - chord.keys[1]) : rel;
  const upper = upperRel.map((r) => upperStart + r).filter((n) => n !== bass);
  return [bass, ...upper].slice(0, 6);
}

export interface VoicingOptions {
  /** Capo fret the shapes are played under (guitar only; 0 otherwise). */
  capo?: number;
  /** Which library shape (fretted) or inversion (piano), as the diagram shows it. */
  voicing?: number;
}

/**
 * The notes to play for a chord name on an instrument. Fretted instruments
 * need the chord library loaded (loadChordDb); without a shape the chord is
 * built from theory instead of staying silent.
 */
export function chordMidi(name: string, inst: Instrument, opts: VoicingOptions = {}): ChordNotes {
  const capo = opts.capo ?? 0;
  const voicing = Math.max(0, opts.voicing ?? 0);
  if (inst === 'piano') {
    const base = pianoChord(name);
    if (!base) return { notes: [], source: 'none' };
    const n = base.bass !== null ? 1 : inversionCount(base.keys.length);
    const chord = voicing % n ? (pianoChord(name, voicing % n) ?? base) : base;
    return { notes: pianoMidi(chord, capo), source: 'piano' };
  }
  if (inst === 'bass') {
    // A bassist plays the root (or slash bass) and its octave, not the whole box.
    const notes = bassMidi(name, voicing).map((n) => n + capo);
    if (notes.length) return { notes, source: 'shape' };
    const t = theoryMidi(name, 'bass').map((n) => n + capo);
    return { notes: t, source: t.length ? 'theory' : 'none' };
  }
  const info = lookupChord(name, inst);
  if (info && info.shapes.length) {
    const shape = info.shapes[voicing % info.shapes.length];
    return { notes: shapeMidi(shape, inst, capo).filter((n): n is number => n !== null), source: 'shape' };
  }
  const notes = theoryMidi(name, inst).map((n) => n + capo);
  return { notes, source: notes.length ? 'theory' : 'none' };
}

/** Frequency of a MIDI note in Hz (A4 = 440). */
export function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}
