// What Listen shows and hands to the draft, from what the worker heard and
// the panel's settings: the beat grid, the notes on it (fingered for the
// instrument), chords per beat and as a chord grid, the key, the riff and
// its alphaTex. Cheap enough to redo on every change of a control.

import { countChords, estimateKey, keyName } from '../keys';
import type { TimeSig } from '../strum';
import { cellsPerBeat, TPC } from '../write/jam/plan';
import type { Riff, RiffNote } from '../write/types';
import { riffToAlphaTex } from './alphatex';
import { audioBeatChroma, beatChromas, recognize, toGrid, type ChordRate } from './chords';
import { fingerRiff, fitRange, type Fretboard } from './fingering';
import { barsSpanned, chooseOrigin, quantize, ticksToSeconds, type BeatGrid, type GridDiv } from './quantize';
import type { Analysis, TempoEstimate } from './types';

export interface ListenSettings {
  bpm: number;
  /** The first downbeat (seconds), or null to choose it from the playing. */
  origin: number | null;
  ts: TimeSig;
  div: GridDiv;
  swing: boolean;
  strictness: number;
  rate: ChordRate;
  simple: boolean;
  inst: 'guitar' | 'bass';
  tuning: number[];
  capo: number;
  /** Lowest pitch kept (filters rumble and the bass under a guitar part), MIDI. */
  minMidi?: number;
}

export interface ListenResult {
  grid: BeatGrid;
  /** Counted beats in a bar, cells in a beat, ticks in a beat. */
  beatsPerBar: number;
  perBeat: number;
  beatTicks: number;
  bars: number;
  notes: RiffNote[];
  /** A chord name per counted beat ('' = none). */
  beats: string[];
  chordGrid: string[][];
  key: string | null;
  riff: Riff;
  tex: string;
}

export const MAX_BARS = 64;

export interface ShapeSource {
  (chord: string): { frets: number[]; baseFret: number }[];
}

export function buildResult(a: Analysis, s: ListenSettings, shapes?: ShapeSource, title = 'Riff'): ListenResult {
  const cells = Math.max(1, Math.min(16, s.ts.num));
  const tempo: TempoEstimate = { ...a.tempo, bpm: s.bpm };
  // A changed tempo moves the grid: keep the phase where the beat was heard.
  const heard = a.notes.filter((n) => s.minMidi === undefined || n.midi >= s.minMidi);
  const origin = s.origin ?? chooseOrigin(heard, tempo, s.ts, cells);
  const grid: BeatGrid = { bpm: s.bpm, origin, ts: s.ts };
  const perBeat = cellsPerBeat(s.ts);
  const beatsPerBar = Math.max(1, Math.round(cells / perBeat));
  const beatTicks = perBeat * TPC;
  const barTicks = cells * TPC;
  const fb: Fretboard = { tuning: s.tuning, capo: s.capo, maxFret: s.inst === 'bass' ? 20 : 22 };
  let notes = quantize(heard, grid, { div: s.div, swing: s.swing, strictness: s.strictness, maxTicks: MAX_BARS * barTicks });
  const bars = Math.min(MAX_BARS, barsSpanned(notes, cells));
  const nBeats = bars * beatsPerBar;
  const audio = audioBeatChroma(a.chroma, a.chromaFps, nBeats, (b) => ticksToSeconds(b * beatTicks, grid));
  const rec = recognize(beatChromas(notes, nBeats, beatTicks), { beatsPerBar, rate: s.rate, simple: s.simple, audio, audioWeight: a.mode === 'mono' ? 0.15 : 0.3 });
  const chordGrid = toGrid(rec.beats, cells, perBeat, bars);
  const seq = rec.beats.filter((c, i) => c && c !== rec.beats[i - 1]);
  const key = seq.length ? estimateKey(countChords(seq), seq.at(-1)) : rec.key ? keyName(rec.key) : null;
  notes = fingerRiff(fitRange(notes, fb), fb, {
    beatTicks,
    chordAt: (t) => rec.beats[Math.floor(t / beatTicks)] || null,
    shapes,
  });
  const riff: Riff = { inst: s.inst, tuning: [...s.tuning], capo: s.capo, cells, den: s.ts.den, bars, notes };
  return {
    grid,
    beatsPerBar,
    perBeat,
    beatTicks,
    bars,
    notes,
    beats: rec.beats,
    chordGrid,
    key,
    riff,
    tex: riffToAlphaTex(riff, { title, bpm: s.bpm, num: s.ts.num }),
  };
}

/**
 * The chords into a section's grid: from bar `at` of the section (bars of
 * the result from..to), replacing what's there, or only filling bars with no
 * chord yet. The grid grows if it must (to 64 bars).
 */
export function mergeChords(target: string[][], chords: string[][], o: { at: number; from: number; to: number; mode: 'replace' | 'fill'; cells: number }): string[][] {
  const out = target.map((b) => [...b]);
  const last = (bars: string[][]) => bars.flat().filter(Boolean).at(-1) ?? null;
  // The chord ringing into the range, and whether the bar before was written from it.
  let sounding = last(chords.slice(0, o.from));
  let joined = false;
  chords.slice(o.from, o.to).forEach((bar, k) => {
    const i = o.at + k;
    if (i >= MAX_BARS) return;
    while (out.length <= i) out.push(Array.from({ length: o.cells }, () => ''));
    const fitted = fitBar(bar, o.cells);
    const keep = o.mode === 'fill' && out[i].some(Boolean);
    if (!keep) {
      // A bar after one that wasn't written from here says its chord.
      if (!fitted[0] && !joined && sounding) fitted[0] = sounding;
      out[i] = fitted;
    }
    joined = !keep;
    sounding = last([bar]) ?? sounding;
  });
  return out;
}

function fitBar(bar: string[], n: number): string[] {
  if (bar.length === n) return [...bar];
  const out = Array.from({ length: n }, () => '');
  bar.forEach((c, k) => {
    if (c) out[Math.min(n - 1, Math.floor((k * n) / bar.length))] = c;
  });
  return out;
}

/** Seconds of the grid's bar lines from 0 to `bars` (for drawing). */
export function barTimes(g: BeatGrid, cells: number, bars: number): number[] {
  return Array.from({ length: bars + 1 }, (_, b) => ticksToSeconds(b * cells * TPC, g));
}
