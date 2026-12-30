// The jam's clock: a lookahead scheduler in grid cells. A timer wakes every
// ~25 ms and hands out every cell that starts before now + LOOKAHEAD, each
// with the exact audio time it starts at, so the sound is scheduled on the
// AudioContext's clock (sample-accurate) while the timer can be late or
// jittery. Each cell's length comes from the tempo map (so tempo and time
// signature changes, gradual ones and held bars land exactly), read as the
// cell is handed out: a tempo edit applies from the next cell not yet handed
// out. Loops and count-ins are just where the cursor goes next. Pure: the
// tests drive it with made-up times.

export const LOOKAHEAD = 0.2;
export const TIMER_MS = 25;

export interface ClockCell {
  /** Timeline bar (negative: count-in bars, -n … -1). */
  bar: number;
  cell: number;
  /** Audio time it starts at. */
  time: number;
  /** Its length in seconds (at the tempo it was handed out at). */
  dur: number;
}

export interface ClockSource {
  /** Cells in a bar (count-in bars use the first bar's). */
  cells(bar: number): number;
  /** Seconds this cell lasts (the tempo map's; the tempo may change while playing). */
  cellSeconds(bar: number, cell: number): number;
  /** The bar after `bar`, or null at the end (a loop wraps here). */
  next(bar: number): number | null;
}

export class JamClock {
  bar: number;
  cell = 0;
  /** When the next cell to hand out starts. */
  time: number;
  done = false;

  constructor(
    private src: ClockSource,
    start: number,
    firstBar: number,
  ) {
    this.time = start;
    this.bar = firstBar;
  }

  /** The cells that start before `until`, in order; the cursor moves past them. */
  take(until: number): ClockCell[] {
    const out: ClockCell[] = [];
    while (!this.done && this.time < until && out.length < 512) {
      const dur = this.src.cellSeconds(this.bar, this.cell);
      out.push({ bar: this.bar, cell: this.cell, time: this.time, dur });
      this.time += dur;
      this.cell++;
      if (this.cell >= this.src.cells(this.bar)) {
        this.cell = 0;
        const n = this.src.next(this.bar);
        if (n === null) this.done = true;
        else this.bar = n;
      }
    }
    return out;
  }

  /** Jump: the next cell handed out is (bar, 0), at the time the cursor is at. */
  jump(bar: number) {
    this.bar = bar;
    this.cell = 0;
    this.done = false;
  }
}

/**
 * The bar after `bar` when playing [from, to) of a timeline `length` long,
 * after `countIn` bars of count-in (bars -countIn … -1), looping or not.
 */
export function nextBar(bar: number, o: { from: number; to: number; loop: boolean }): number | null {
  if (bar < 0) return bar + 1 < 0 ? bar + 1 : o.from;
  if (bar + 1 < o.to) return bar + 1;
  return o.loop ? o.from : null;
}

/** Which of the handed-out cells is sounding at `now` (the latest that has started), or null. */
export function cellAt<T extends { time: number }>(queue: T[], now: number): T | null {
  let found: T | null = null;
  for (const c of queue) {
    if (c.time <= now + 1e-6) found = c;
    else break;
  }
  return found;
}
