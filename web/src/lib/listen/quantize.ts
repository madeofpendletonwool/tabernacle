// From heard notes (seconds) to the draft's grid (ticks: 12 to a grid cell,
// as the jam plans): where the bar starts, which grid to snap to (eighths,
// sixteenths, triplets, swung), and how hard (strictness 1 = on the grid,
// 0 = as played).

import { cellsPerBeat, cellSeconds, TPC } from '../write/jam/plan';
import type { TimeSig } from '../strum';
import type { RiffNote } from '../write/types';
import type { HeardNote, TempoEstimate } from './types';

export type GridDiv = '8' | '16' | '8t' | '16t';

export const GRID_DIVS: { id: GridDiv; label: string }[] = [
  { id: '8', label: '1/8' },
  { id: '16', label: '1/16' },
  { id: '8t', label: '1/8 triplets' },
  { id: '16t', label: '1/16 triplets' },
];

export interface BeatGrid {
  bpm: number;
  /** Seconds: the first downbeat (tick 0). */
  origin: number;
  ts: TimeSig;
}

/** Ticks in a whole note (a cell is one 1/den note). */
const wholeTicks = (ts: TimeSig) => TPC * ts.den;

/** Grid positions within one cell, in ticks. Swing moves the off-beat eighth (and sixteenths) late, x/4 only. */
export function cellOffsets(div: GridDiv, ts: TimeSig, swing: boolean): number[] {
  const n = { '8': 8, '16': 16, '8t': 12, '16t': 24 }[div];
  const step = wholeTicks(ts) / n;
  const out: number[] = [];
  for (let t = 0; t < TPC - 1e-9; t += step) out.push(Math.round(t * 1000) / 1000);
  if (!out.length) out.push(0);
  if (swing && ts.den === 4) {
    if (div === '8') return [0, 8];
    if (div === '16') return [0, 4, 6, 10];
  }
  return out;
}

/** The grid step in ticks (what a nudge moves by). */
export function gridStep(div: GridDiv, ts: TimeSig): number {
  const n = { '8': 8, '16': 16, '8t': 12, '16t': 24 }[div];
  return Math.max(1, Math.round(wholeTicks(ts) / n));
}

export const secondsToTicks = (t: number, g: BeatGrid) => ((t - g.origin) / cellSeconds(g.bpm, g.ts)) * TPC;
export const ticksToSeconds = (tick: number, g: BeatGrid) => g.origin + (tick / TPC) * cellSeconds(g.bpm, g.ts);

/** The nearest grid position to a tick: per cell offsets, or (a step that doesn't divide a cell) a plain grid of `step`. */
export function snap(tick: number, offsets: number[], step?: number): number {
  if (step && Math.abs(TPC / step - Math.round(TPC / step)) > 1e-9) return Math.round(tick / step) * step;
  const cell = Math.floor(tick / TPC);
  let best = cell * TPC;
  let d = Infinity;
  for (const c of [cell, cell + 1]) {
    for (const off of c === cell ? offsets : [0]) {
      const p = c * TPC + off;
      if (Math.abs(p - tick) < d) {
        d = Math.abs(p - tick);
        best = p;
      }
    }
  }
  return best;
}

/**
 * The first downbeat: the beat (of the bar's counted beats) where the
 * strongest, lowest notes land most, moved back by whole bars until it's at
 * or before the first note. A click's grid already knows its downbeat.
 */
export function chooseOrigin(notes: HeardNote[], tempo: TempoEstimate, ts: TimeSig, cells: number): number {
  const beat = 60 / Math.max(20, tempo.bpm);
  const cell = cellSeconds(tempo.bpm, ts);
  const perBeat = cellsPerBeat(ts);
  const bar = cells * cell;
  const beatsInBar = Math.max(1, Math.round(cells / perBeat));
  let down = tempo.phase;
  if (tempo.source !== 'click' && notes.length) {
    let best = -1;
    // Each beat of the bar as heard; and the first note itself (the heard
    // phase can sit on an off-beat in a run of eighths or sixteenths).
    const cands = Array.from({ length: beatsInBar }, (_, p) => tempo.phase + p * beat);
    cands.push(notes[0].t);
    for (const ph of cands) {
      let s = 0;
      for (const n of notes) {
        const k = (n.t - ph) / bar;
        const off = Math.abs(k - Math.round(k)) * bar;
        if (off < 0.06) s += n.vel * (n.midi < 52 ? 2 : 1) * (1 - off / 0.06);
      }
      // A nudge to the first note: riffs usually start on one.
      const first = notes[0].t;
      const k0 = (first - ph) / bar;
      if (Math.abs(k0 - Math.round(k0)) * bar < 0.06) s = s * 1.35 + 0.5;
      if (s > best + 1e-9) {
        best = s;
        down = ph;
      }
    }
  }
  const first = notes.length ? Math.min(...notes.map((n) => n.t)) : down;
  // At or before the first note (allowing for a note played a little early).
  const tol = Math.min(0.08, cell / 3);
  return down - Math.ceil((down - first - tol) / bar) * bar;
}

export interface QuantizeOptions {
  div: GridDiv;
  swing: boolean;
  /** 0 = as played, 1 = on the grid. */
  strictness: number;
  /** Notes start no later than this many ticks (the end of the section's bars). */
  maxTicks?: number;
}

/** Heard notes on the grid as riff notes (ticks; velocity 1..127). Same pitch twice at the same tick is one note. */
export function quantize(notes: HeardNote[], g: BeatGrid, o: QuantizeOptions): RiffNote[] {
  const offs = cellOffsets(o.div, g.ts, o.swing);
  const step = gridStep(o.div, g.ts);
  const exact = wholeTicks(g.ts) / { '8': 8, '16': 16, '8t': 12, '16t': 24 }[o.div];
  const s = Math.max(0, Math.min(1, o.strictness));
  const out: RiffNote[] = [];
  const seen = new Set<string>();
  for (const n of [...notes].sort((a, b) => a.t - b.t)) {
    const raw = secondsToTicks(n.t, g);
    const rawEnd = secondsToTicks(n.t + n.d, g);
    const q = snap(Math.max(0, raw), offs, exact);
    let start = Math.max(0, Math.round(raw + s * (q - raw)));
    const qEnd = Math.max(q + step, snap(rawEnd, offs, exact));
    let end = Math.round(rawEnd + s * (qEnd - rawEnd));
    end = Math.max(start + Math.max(1, Math.round(step / 2)), end);
    if (o.maxTicks !== undefined && start >= o.maxTicks) continue;
    if (o.maxTicks !== undefined) end = Math.min(end, o.maxTicks);
    const key = `${start}:${n.midi}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (end <= start) end = start + 1;
    out.push({ start, dur: end - start, midi: n.midi, vel: Math.max(1, Math.min(127, Math.round(n.vel * 127))) });
  }
  return out.sort((a, b) => a.start - b.start || a.midi - b.midi);
}

/** Bars the notes span (at least 1), at `cells` cells a bar. */
export function barsSpanned(notes: RiffNote[], cells: number): number {
  const end = notes.reduce((m, n) => Math.max(m, n.start + 1), 0);
  return Math.max(1, Math.ceil(end / (cells * TPC)));
}
