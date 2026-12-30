// The tempo map: where every bar of the song as played starts in seconds,
// with tempo changes, gradual ones (a ritardando, an accelerando), time
// signature changes and held bars (fermatas). Positions are (bar, tick):
// 12 ticks to a grid cell, a cell being the time signature's beat (a
// quarter in 4/4, an eighth in 6/8), as the jam and the riff lanes count.
//
// The tempo is in counted beats a minute, as people tap it: quarters in x/4,
// dotted quarters in 6/8 and 12/8 (three cells a beat), eighths in 7/8. In a
// gradual change it moves evenly per tick (linearly in musical time, as a
// conductor slows down), so time inside such a bar is a logarithm:
//   seconds per tick at tempo b = k / b, with b(x) = b0 + s·x (s = (b1 − b0) / L)
//   t(x) = ∫ k / (b0 + s·u) du = (k / s) · ln((b0 + s·x) / b0)
//   x(t) = b0 · (exp(t·s / k) − 1) / s
// Everything that has to know where a bar is in time uses this: the jam's
// clock, the playhead, the ruler, Listen's grid, the length for setlists,
// the WAV bounce, and the exports (MIDI tempo events). The recorder (L3)
// puts audio on the same map: a take starts at a (bar, tick), plays in seconds.

import type { TimeSig } from '../../strum';

/** Ticks in one grid cell (= plan.ts TPC). */
export const TPC = 12;

export const isCompoundTs = (ts: TimeSig) => ts.den === 8 && ts.num % 3 === 0 && ts.num > 3;

/** Seconds a grid cell lasts at 1 BPM (cellSeconds(bpm) = cellFactor / bpm). */
export function cellFactor(ts: TimeSig): number {
  if (ts.den === 8) return isCompoundTs(ts) ? 20 : 60;
  if (ts.den === 16) return 30;
  return 60;
}

export const clampTempo = (b: number) => Math.max(20, Math.min(400, b || 90));

/** One bar of the map, as the timeline gives it. */
export interface TempoSpec {
  cells: number;
  ts: TimeSig;
  /** Tempo at the bar's start and end (equal when steady). */
  bpm0: number;
  bpm1: number;
  /** A held bar lasts this many times as long (a fermata: 2). */
  stretch?: number;
}

export interface TempoBar extends TempoSpec {
  ticks: number;
  /** Seconds from the song's first downbeat. */
  start: number;
  dur: number;
  /** Seconds per tick at 1 BPM, the stretch included. */
  k: number;
}

const steady = (b: TempoBar) => Math.abs(b.bpm1 - b.bpm0) < 1e-9;

/** Seconds from the bar's start to `x` ticks into it. */
function within(b: TempoBar, x: number): number {
  if (steady(b)) return (x * b.k) / b.bpm0;
  const s = (b.bpm1 - b.bpm0) / b.ticks;
  return (b.k / s) * Math.log((b.bpm0 + s * x) / b.bpm0);
}

/** Ticks into the bar `t` seconds after its start. */
function ticksWithin(b: TempoBar, t: number): number {
  if (steady(b)) return (t * b.bpm0) / b.k;
  const s = (b.bpm1 - b.bpm0) / b.ticks;
  return (b.bpm0 * (Math.exp((t * s) / b.k) - 1)) / s;
}

export class TempoMap {
  readonly bars: TempoBar[];
  readonly total: number;

  constructor(specs: TempoSpec[]) {
    let at = 0;
    this.bars = specs.map((s) => {
      const bpm0 = clampTempo(s.bpm0);
      const bpm1 = clampTempo(s.bpm1);
      const ticks = Math.max(1, s.cells) * TPC;
      const k = (cellFactor(s.ts) * (s.stretch ?? 1)) / TPC;
      const b: TempoBar = { ...s, bpm0, bpm1, ticks, start: at, dur: 0, k };
      b.dur = within(b, ticks);
      at += b.dur;
      return b;
    });
    this.total = at;
  }

  get length() {
    return this.bars.length;
  }

  /** Seconds from the song's start to (bar, tick); past the end runs on at the last bar's tempo (not its hold). */
  secondsAt(bar: number, tick = 0): number {
    if (!this.bars.length) return 0;
    if (bar < 0) return 0;
    if (bar >= this.bars.length) {
      const last = this.bars[this.bars.length - 1];
      return this.total + ((bar - this.bars.length) * last.ticks + tick) * (last.k / (last.stretch ?? 1) / last.bpm1);
    }
    const b = this.bars[bar];
    return b.start + within(b, Math.max(0, Math.min(b.ticks, tick)));
  }

  /** How long a run of bars [from, to) lasts. */
  seconds(from = 0, to = this.bars.length): number {
    return this.secondsAt(Math.min(to, this.bars.length)) - this.secondsAt(Math.max(0, from));
  }

  /** The bar and tick (fractional) at `sec` seconds. */
  positionAt(sec: number): { bar: number; tick: number } {
    const n = this.bars.length;
    if (!n || sec <= 0) return { bar: 0, tick: 0 };
    if (sec >= this.total) return { bar: n - 1, tick: this.bars[n - 1].ticks };
    let lo = 0;
    let hi = n - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.bars[mid].start <= sec) lo = mid;
      else hi = mid - 1;
    }
    const b = this.bars[lo];
    return { bar: lo, tick: Math.min(b.ticks, ticksWithin(b, sec - b.start)) };
  }

  /** The tempo at (bar, tick). */
  bpmAt(bar: number, tick = 0): number {
    const b = this.bars[Math.max(0, Math.min(this.bars.length - 1, bar))];
    if (!b) return 90;
    return b.bpm0 + ((b.bpm1 - b.bpm0) * Math.max(0, Math.min(b.ticks, tick))) / b.ticks;
  }

  /** Seconds one cell of a bar lasts, from its start (the clock's step). */
  cellDur(bar: number, cell: number): number {
    return this.secondsAt(bar, (cell + 1) * TPC) - this.secondsAt(bar, cell * TPC);
  }

  /** Seconds into a cell at `tick` ticks into the bar (an event's offset from its cell's start). */
  offsetInCell(bar: number, cell: number, tick: number): number {
    return this.secondsAt(bar, tick) - this.secondsAt(bar, cell * TPC);
  }
}

/** "3:07". */
export function clockLabel(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
