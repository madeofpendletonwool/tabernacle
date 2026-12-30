// Everything a view needs to show a song with someone's settings applied:
// parsed blocks, the chord renamer (transpose + capo + spelling) and keys.
// Shared by the reader, stage mode, print sheets and PDF export.

import type { Instrument } from './chorddb';
import { chooseAccidentals, isStandardTuning, transposeChord, transposeKey, type Accidentals } from './music';
import { easiestCapo, originsOf, withSimplify, type SimplifyLevel } from './simplify';
import { chordSequence, chordsInSong, parseTab, type Block } from './tabparse';
import { countChords, estimateKey } from './keys';
import { viewBlocks, type ViewMode } from './views';

/** How the person reads the song: chord simplification and view mode. */
export interface ReadOptions {
  simplify?: SimplifyLevel;
  view?: ViewMode;
}

export interface SongSource {
  title: string;
  artist: string;
  key: string;
  capo: number;
  tuning: string;
  tuning_name: string;
  content?: string;
  format: string;
}

export interface PreparedSong {
  blocks: Block[];
  rename: (name: string) => string;
  /** Distinct chords as played, in order of first appearance. */
  chords: string[];
  shift: number;
  /** Key of the shapes being played, and the key it sounds in. */
  shapesKey: string | null;
  soundingKey: string | null;
  /** The capo the chords are shown for: always 0 for ukulele and piano. */
  capo: number;
  transpose: number;
  instrument: Instrument;
  simplify: SimplifyLevel;
  view: ViewMode;
  /** Easiest picked the capo itself (guitar in standard tuning). */
  autoCapo: boolean;
  /** Shown chord → the chord(s) it stands for, when simplifying changed it. */
  origins: Map<string, string[]>;
}

/** A song's key from its chords, for sheets that don't say (see keys.ts). */
export function songKeyGuess(blocks: Block[]): string | null {
  const seq = chordSequence(blocks);
  return estimateKey(countChords(seq), seq[seq.length - 1]);
}

/**
 * A capo only changes guitar shapes. Ukulele and piano players get the
 * chords as they sound, i.e. as if there were no capo.
 */
export function playedCapo(instrument: Instrument, capo: number): number {
  return instrument === 'guitar' ? capo : 0;
}

export function prepareSong(
  song: SongSource,
  transpose: number,
  capo: number,
  accidentals: Accidentals | 'auto',
  blocks: Block[] = parseTab(song.content ?? '', song.format),
  instrument: Instrument = 'guitar',
  opts: ReadOptions = {},
): PreparedSong {
  const simplify = opts.simplify ?? 'off';
  const view = opts.view ?? 'full';
  capo = playedCapo(instrument, capo);
  const written = chordsInSong(blocks);
  const baseKey = song.key || songKeyGuess(blocks);
  // Shapes played = written shapes, moved by transpose and by any capo change.
  // Transpose first, then simplify: simplifying is about the shapes played.
  const renamerAt = (c: number) => {
    const shift = transpose + (song.capo - c);
    const acc = chooseAccidentals(baseKey, shift, written, accidentals);
    const plain = (name: string) => transposeChord(name, shift, acc);
    return { shift, plain, rename: withSimplify(plain, simplify) };
  };
  // Easiest on guitar picks the capo that gives the most open shapes, keeping the sounding key.
  const autoCapo = simplify === 'easiest' && instrument === 'guitar' && isStandardTuning(song.tuning) && written.length > 0;
  if (autoCapo) capo = easiestCapo((c) => [...new Set(written.map(renamerAt(c).rename))]).capo;
  const { shift, plain, rename } = renamerAt(capo);
  return {
    blocks: viewBlocks(blocks, view, rename),
    rename,
    chords: [...new Set(written.map(rename))],
    shift,
    shapesKey: baseKey ? transposeKey(baseKey, shift) : null,
    // The written chords are played under the tab's own capo.
    soundingKey: baseKey ? transposeKey(baseKey, transpose + song.capo) : null,
    capo,
    transpose,
    instrument,
    simplify,
    view,
    autoCapo,
    origins: simplify === 'off' ? new Map() : originsOf(written, plain, rename),
  };
}
