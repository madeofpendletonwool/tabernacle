// The chord grid: a section's bars × beats, a chord where it changes ('' =
// the chord before rings on). Pure functions that return new arrays, so
// undo/redo can keep snapshots.

import { looksLikeChord, transposeChord, type Accidentals } from '../music';
import { parseTimeSig } from '../strum';
import type { DraftStructure, LyricLine, Section } from './types';

/** Beats (grid cells) per bar: the time signature's top number (6 eighths in 6/8). */
export function beatsPerBar(ts: string | null | undefined): number {
  return Math.max(1, Math.min(16, parseTimeSig(ts).num));
}

export const blankBar = (n: number): string[] => Array.from({ length: n }, () => '');

const copy = (bars: string[][]) => bars.map((b) => b.slice());

/** A chord name the grid takes (or '' to clear). */
export function cleanChord(s: string): string | null {
  const t = s.trim().replace(/^\[|\]$/g, '');
  if (t === '') return '';
  if (/^n\.?c\.?$/i.test(t)) return 'N.C.';
  return looksLikeChord(t) && t.length <= 16 ? t : null;
}

export function setCell(bars: string[][], bar: number, beat: number, chord: string, n: number): string[][] {
  const out = copy(bars);
  while (out.length <= bar) out.push(blankBar(n));
  const row = out[bar];
  while (row.length < n) row.push('');
  row[Math.max(0, Math.min(row.length - 1, beat))] = chord;
  return out;
}

/** Bars to `count`: new ones are empty (the chord before rings on). */
export function setBarCount(bars: string[][], count: number, n: number): string[][] {
  const out = copy(bars).slice(0, Math.max(0, count));
  while (out.length < count) out.push(blankBar(n));
  return out;
}

export function insertBars(bars: string[][], at: number, items: string[][]): string[][] {
  const out = copy(bars);
  out.splice(Math.max(0, Math.min(out.length, at)), 0, ...items.map((b) => b.slice()));
  return out;
}

export function deleteBars(bars: string[][], from: number, to: number): string[][] {
  const out = copy(bars);
  out.splice(from, Math.max(0, to - from));
  return out;
}

/** Bars [from, to) to copy. */
export function copyBars(bars: string[][], from: number, to: number): string[][] {
  return copy(bars.slice(from, to));
}

/** Pastes bars over the grid from `at` on (extending it), fitted to n beats. */
export function pasteBars(bars: string[][], at: number, clip: string[][], n: number): string[][] {
  const out = copy(bars);
  clip.forEach((b, i) => {
    const fitted = regridBar(b, n);
    if (at + i < out.length) out[at + i] = fitted;
    else {
      while (out.length < at + i) out.push(blankBar(n));
      out.push(fitted);
    }
  });
  return out;
}

/** One bar on another number of beats: each chord keeps its place in the bar. */
export function regridBar(bar: string[], n: number): string[] {
  const out = blankBar(n);
  const m = bar.length || 1;
  bar.forEach((c, k) => {
    if (!c) return;
    let j = Math.min(n - 1, Math.floor((k * n) / m));
    // Two chords landing on one beat: the later one takes the next free beat, or wins.
    while (j < n - 1 && out[j]) j++;
    out[j] = c;
  });
  return out;
}

/** The whole grid on another time signature (same bars). */
export function regrid(bars: string[][], n: number): string[][] {
  return bars.map((b) => (b.length === n ? b.slice() : regridBar(b, n)));
}

/**
 * The chord sounding on every beat: each cell's own chord, or the one
 * before it (from earlier bars, or `carry`, the chord ringing in from before).
 */
export function soundingChords(bars: string[][], carry: string | null = null): (string | null)[][] {
  let cur = carry;
  return bars.map((b) =>
    b.map((c) => {
      if (c) cur = c === 'N.C.' ? null : c;
      return cur;
    }),
  );
}

/** The last chord a grid leaves ringing. */
export function lastChord(bars: string[][], carry: string | null = null): string | null {
  const s = soundingChords(bars, carry);
  const last = s[s.length - 1];
  return last ? last[last.length - 1] : carry;
}

/** Every chord change, in order (for previews and "what's the next chord"). */
export function chordChanges(bars: string[][]): string[] {
  const out: string[] = [];
  for (const b of bars) for (const c of b) if (c && c !== out[out.length - 1]) out.push(c);
  return out;
}

export interface ParsedProgression {
  bars: string[][];
  /** Words that weren't chords. */
  bad: string[];
}

const HOLD = /^(?:[.\-–_]|%)$/;

/**
 * Typed chords as bars. "G D Em C": a bar each. "G D | Em C": bars by
 * '|', the chords of a bar spread over its beats ("G . D ." puts them on
 * beats 1 and 3). '%' or '-' alone repeats the bar before (the chord rings on).
 */
export function parseProgression(text: string, n: number): ParsedProgression {
  const bad: string[] = [];
  const bars: string[][] = [];
  const tokens = (s: string) =>
    s
      .trim()
      .split(/[\s,]+/)
      .filter(Boolean);
  const chord = (t: string) => {
    const c = cleanChord(t);
    if (c === null || c === '') {
      bad.push(t);
      return null;
    }
    return c;
  };
  if (text.includes('|')) {
    for (const part of text.split('|')) {
      const ts = tokens(part);
      if (!ts.length) continue;
      if (ts.length === 1 && HOLD.test(ts[0])) {
        bars.push(blankBar(n));
        continue;
      }
      const bar = blankBar(n);
      if (ts.length === n && ts.some((t) => HOLD.test(t))) {
        ts.forEach((t, k) => {
          if (!HOLD.test(t)) bar[k] = chord(t) ?? '';
        });
      } else {
        const cs = ts
          .filter((t) => !HOLD.test(t))
          .map(chord)
          .filter((c): c is string => !!c);
        cs.forEach((c, i) => {
          const k = Math.floor((i * n) / cs.length);
          if (!bar[k]) bar[k] = c;
        });
      }
      bars.push(bar);
    }
  } else {
    for (const t of tokens(text)) {
      if (HOLD.test(t)) {
        bars.push(blankBar(n));
        continue;
      }
      const c = chord(t);
      if (c) {
        const bar = blankBar(n);
        bar[0] = c;
        bars.push(bar);
      }
    }
  }
  return { bars, bad };
}

/** The grid as typed text ("G D | Em C | %"), the inverse of parseProgression. */
export function barsText(bars: string[][]): string {
  return bars
    .map((b) => {
      const cs = b.filter(Boolean);
      if (!cs.length) return '%';
      // Off the downbeat, or several: spell the beats out.
      if (cs.length === 1 && b[0]) return cs[0];
      return b.map((c) => c || '.').join(' ');
    })
    .join(' | ');
}

const tr = (c: string, semis: number, acc: Accidentals) => (c && c !== 'N.C.' ? transposeChord(c, semis, acc) : c);

function transposeLyrics(ls: LyricLine[], semis: number, acc: Accidentals): LyricLine[] {
  return ls.map((l) => ({
    text: l.text,
    chords: l.chords.map((c) => ({ at: c.at, chord: tr(c.chord, semis, acc) })),
  }));
}

/** Every chord in the draft moved by some semitones. */
export function transposeStructure(st: DraftStructure, semis: number, acc: Accidentals): DraftStructure {
  if (!semis) return st;
  return {
    ...st,
    sections: st.sections.map((s): Section => ({
      ...s,
      chords: s.chords.map((b) => b.map((c) => tr(c, semis, acc))),
      lyrics: transposeLyrics(s.lyrics, semis, acc),
    })),
  };
}
