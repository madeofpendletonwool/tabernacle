// The practice player's arithmetic: waveform peaks, A–B loops and count-ins,
// where the sheet should be while the recording plays, and matching synced
// lyrics to the sheet's lyric lines. Pure functions (no DOM, no audio), so
// they're tested on their own.

import type { Block } from '../tabparse';

// ---- Waveform ----

/**
 * Peaks for a waveform: the loudest sample (absolute, channels mixed by
 * taking the larger) in each of `buckets` equal slices, scaled so the
 * loudest slice is 1. A gentle curve lifts quiet passages so they still show.
 */
export function computePeaks(channels: Float32Array[], buckets: number): Float32Array {
  const out = new Float32Array(Math.max(0, buckets));
  const len = channels[0]?.length ?? 0;
  if (!len || buckets <= 0) return out;
  const per = len / buckets;
  // Long files: look at every few samples (a peak is a peak).
  const step = Math.max(1, Math.floor(per / 2000));
  let top = 0;
  for (let b = 0; b < buckets; b++) {
    const from = Math.floor(b * per);
    const to = Math.min(len, Math.max(from + 1, Math.floor((b + 1) * per)));
    let m = 0;
    for (const ch of channels) {
      for (let i = from; i < to; i += step) {
        const v = Math.abs(ch[i]);
        if (v > m) m = v;
      }
    }
    out[b] = m;
    if (m > top) top = m;
  }
  if (top > 0) for (let b = 0; b < buckets; b++) out[b] = Math.pow(out[b] / top, 0.8);
  return out;
}

/** Files bigger than this get a plain progress bar: decoding them costs too much memory. */
export const MAX_WAVEFORM_BYTES = 60 * 1024 * 1024;

// ---- Speed ----

export const MIN_RATE = 0.5;
export const MAX_RATE = 1.25;
export const RATE_CHIPS = [0.5, 0.6, 0.75, 0.9, 1];

export function clampRate(r: number): number {
  if (!Number.isFinite(r)) return 1;
  return Math.round(Math.min(MAX_RATE, Math.max(MIN_RATE, r)) * 100) / 100;
}

// ---- A–B loop ----

export interface Loop {
  a: number | null;
  b: number | null;
  on: boolean;
}

/** Shortest loop, seconds. */
export const MIN_LOOP = 0.5;

const clampT = (t: number, dur: number) => Math.max(0, Math.min(dur > 0 ? dur : Infinity, t));

/** Sets A (keeping B after it; a B too close or before A is dropped). */
export function setA(l: Loop, t: number, dur: number): Loop {
  const a = clampT(t, dur);
  const b = l.b !== null && l.b - a >= MIN_LOOP ? l.b : null;
  return { a, b, on: l.on && b !== null };
}

/** Sets B; before A, the two swap. Turns the loop on once both are set. */
export function setB(l: Loop, t: number, dur: number): Loop {
  const b = clampT(t, dur);
  if (l.a === null) return { a: 0, b: Math.max(b, MIN_LOOP), on: true };
  let [x, y] = b < l.a ? [b, l.a] : [l.a, b];
  if (y - x < MIN_LOOP) y = Math.min(dur > 0 ? dur : Infinity, x + MIN_LOOP);
  return { a: x, b: y, on: true };
}

/** Moves one end by `delta` seconds, never past the other end or the recording. */
export function nudgeEnd(l: Loop, which: 'a' | 'b', delta: number, dur: number): Loop {
  if (which === 'a' && l.a !== null) {
    const limit = l.b !== null ? l.b - MIN_LOOP : dur;
    return { ...l, a: Math.round(Math.max(0, Math.min(limit, l.a + delta)) * 1000) / 1000 };
  }
  if (which === 'b' && l.b !== null) {
    const low = (l.a ?? 0) + MIN_LOOP;
    return { ...l, b: Math.round(Math.max(low, Math.min(dur > 0 ? dur : Infinity, l.b + delta)) * 1000) / 1000 };
  }
  return l;
}

export const loopReady = (l: Loop): l is Loop & { a: number; b: number } => l.a !== null && l.b !== null && l.b - l.a >= MIN_LOOP / 2;

/** Playback reached the end of an active loop: jump back to A. */
export function shouldWrap(l: Loop, t: number): boolean {
  return l.on && loopReady(l) && t >= l.b;
}

/**
 * Count-in clicks: `beats` clicks at the song's tempo as slowed or sped by
 * the playback rate (what you'll hear), starting at audio time `start`.
 * Returns each click's time and the moment the music should come in.
 */
export function countInSchedule(bpm: number, beats: number, rate: number, start: number): { clicks: number[]; resume: number } {
  const beat = 60 / (bpm * (rate > 0 ? rate : 1));
  const clicks = Array.from({ length: Math.max(0, beats) }, (_, i) => start + i * beat);
  return { clicks, resume: start + Math.max(0, beats) * beat };
}

/** Beats in one bar of count-in for a time signature (6/8 → 2 dotted beats, like the metronome). */
export function countInBeats(ts: string | null | undefined): number {
  const m = /^\s*(\d{1,2})\s*\/\s*(\d{1,2})\s*$/.exec(ts ?? '');
  if (!m) return 4;
  const top = Number(m[1]);
  if (Number(m[2]) === 8 && top % 3 === 0 && top > 3) return top / 3;
  return top >= 2 && top <= 12 ? top : 4;
}

// ---- Sections ↔ recording ----

export interface SectionMark {
  /** The section header's source line. */
  line: number;
  label: string;
  /** Seconds into the recording. */
  t: number;
}

/** A line of the sheet that takes time, or a section header, in order. */
export interface SheetRow {
  line: number;
  section: boolean;
  label: string;
  /** Lyric text, for matching synced lyrics. */
  lyric: string;
}

/** The sheet's rows: section headers, chord/lyric lines, text, tab systems and chart rows. */
export function sheetRows(blocks: Block[]): SheetRow[] {
  const rows: SheetRow[] = [];
  for (const b of blocks) {
    if (b.kind === 'section') rows.push({ line: b.line, section: true, label: b.label, lyric: '' });
    else if (b.kind === 'pair') rows.push({ line: b.line, section: false, label: '', lyric: b.lyric });
    else if (b.kind === 'text') rows.push({ line: b.line, section: false, label: '', lyric: b.text });
    else if (b.kind === 'chords') {
      // Chords written inline with the words ([ch]G[/ch]Today is…): the words are the lyric.
      const words = b.tokens.filter((t) => !t.chord).map((t) => t.text);
      rows.push({ line: b.line, section: false, label: '', lyric: words.length >= 2 ? words.join(' ') : '' });
    } else if (b.kind === 'tab' || b.kind === 'chart') rows.push({ line: b.line, section: false, label: '', lyric: '' });
  }
  return rows;
}

/** The section headers, in order. */
export const sectionsOf = (rows: SheetRow[]) => rows.filter((r) => r.section);

/**
 * Marks that still fit the sheet: each mark's section is found by its line
 * (or, after an edit moved it, the nearest header with the same label), and
 * marks out of order are dropped. Returns row indexes with times, by time.
 */
export function resolveMarks(rows: SheetRow[], marks: SectionMark[]): { row: number; t: number; line: number }[] {
  const out: { row: number; t: number; line: number }[] = [];
  const used = new Set<number>();
  for (const m of [...marks].sort((x, y) => x.t - y.t)) {
    let row = rows.findIndex((r) => r.section && r.line === m.line && (!m.label || r.label === m.label));
    if (row < 0 && m.label) {
      let best = -1;
      rows.forEach((r, i) => {
        if (r.section && r.label === m.label && !used.has(i) && (best < 0 || Math.abs(r.line - m.line) < Math.abs(rows[best].line - m.line))) best = i;
      });
      row = best;
    }
    if (row < 0 || used.has(row)) continue;
    const prev = out[out.length - 1];
    if (prev && (row <= prev.row || m.t <= prev.t)) continue;
    used.add(row);
    out.push({ row, t: m.t, line: rows[row].line });
  }
  return out;
}

/**
 * Where in the sheet the recording is at time t, as a fractional row index
 * (0 = the first row, rowCount = the end). Between two marked sections the
 * rows in between share the time evenly; before the first mark the sheet
 * holds at the top (or spreads unmarked opening rows over the intro); after
 * the last it runs evenly to the end of the recording.
 */
export function rowAt(t: number, marks: { row: number; t: number }[], rowCount: number, duration: number): number {
  if (rowCount <= 0) return 0;
  if (!marks.length) return duration > 0 ? Math.max(0, Math.min(rowCount, (t / duration) * rowCount)) : 0;
  const pts = [{ row: 0, t: 0 }, ...marks];
  const last = marks[marks.length - 1];
  const end = Math.max(duration, last.t + 1);
  pts.push({ row: rowCount, t: end });
  if (t <= 0) return pts[0].row;
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i - 1];
    const q = pts[i];
    if (t <= q.t) {
      if (q.t <= p.t) return q.row;
      return p.row + ((q.row - p.row) * (t - p.t)) / (q.t - p.t);
    }
  }
  return rowCount;
}

/** A document y for a fractional row, from each row's y (`ys`, plus the end of the body). */
export function yForRow(row: number, ys: number[], endY: number): number {
  if (!ys.length) return endY;
  const i = Math.floor(row);
  if (i < 0) return ys[0];
  if (i >= ys.length) return endY;
  const y0 = ys[i];
  const y1 = i + 1 < ys.length ? ys[i + 1] : endY;
  return y0 + (y1 - y0) * (row - i);
}

/** The section playing at t (by resolved marks), as an index into marks; -1 before the first. */
export function markAt(marks: { t: number }[], t: number): number {
  let k = -1;
  for (let i = 0; i < marks.length; i++) if (marks[i].t <= t + 0.05) k = i;
  return k;
}

/** Loop bounds for a marked section: its start to the next mark (or the end). */
export function sectionSpan(marks: { t: number; line: number }[], line: number, duration: number): { a: number; b: number } | null {
  const i = marks.findIndex((m) => m.line === line);
  if (i < 0) return null;
  const b = i + 1 < marks.length ? marks[i + 1].t : duration;
  return b - marks[i].t >= MIN_LOOP ? { a: marks[i].t, b } : null;
}

// ---- Synced lyrics ----

export interface LyricLine {
  /** Milliseconds. */
  t: number;
  text: string;
}

/** The line being sung at `ms` (the last one started), or -1. */
export function lyricIndexAt(lines: LyricLine[], ms: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].t <= ms) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

/** Lowercase words, no punctuation or accents, for comparing lyric lines. */
export function normLyric(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** How alike two normalised lines are, 0..1 (word overlap, ordered words weigh in). */
export function lyricSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const aw = a.split(' ');
  const bw = b.split(' ');
  const counts = new Map<string, number>();
  for (const w of aw) counts.set(w, (counts.get(w) ?? 0) + 1);
  let common = 0;
  for (const w of bw) {
    const n = counts.get(w) ?? 0;
    if (n > 0) {
      common++;
      counts.set(w, n - 1);
    }
  }
  return (2 * common) / (aw.length + bw.length);
}

export const LYRIC_MATCH = 0.6;

/**
 * Pairs synced lyric lines with sheet rows, in order: each lyric line is
 * matched to the best-fitting lyric row at or after the previous match
 * (within a window), so a repeated chorus maps to its next occurrence.
 * When the sheet writes a chorus once, later choruses may find the same
 * row by looking back to the last row with the same words.
 * Returns, for each lyric line, a row index or -1.
 */
export function matchLyrics(lyrics: LyricLine[], rows: SheetRow[], window = 12): number[] {
  const norm = rows.map((r) => normLyric(r.lyric));
  const out: number[] = [];
  let from = 0;
  for (const l of lyrics) {
    const n = normLyric(l.text);
    if (!n) {
      out.push(-1);
      continue;
    }
    let best = -1;
    let bestScore = LYRIC_MATCH;
    for (let i = from; i < Math.min(rows.length, from + window); i++) {
      const s = lyricSimilarity(n, norm[i]);
      if (s > bestScore + 1e-9) {
        best = i;
        bestScore = s;
      }
    }
    if (best < 0) {
      // A repeat the sheet doesn't write out again: the same words earlier on.
      for (let i = Math.min(from, rows.length) - 1; i >= 0; i--) {
        if (lyricSimilarity(n, norm[i]) >= 0.85) {
          best = i;
          break;
        }
      }
      out.push(best);
      continue;
    }
    out.push(best);
    from = best + 1;
  }
  return out;
}

/**
 * Section starts suggested by synced lyrics: a section whose first lyric
 * row is matched (going forward, first time) starts a little before that
 * line is sung. Sections without lyrics (intros, solos) get nothing.
 */
export function marksFromLyrics(lyrics: LyricLine[], rows: SheetRow[], matches: number[], leadSec = 0.4): SectionMark[] {
  const firstTime = new Map<number, number>();
  let prevRow = -1;
  matches.forEach((row, i) => {
    if (row < 0 || row <= prevRow) return;
    prevRow = row;
    if (!firstTime.has(row)) firstTime.set(row, lyrics[i].t / 1000);
  });
  const out: SectionMark[] = [];
  for (let i = 0; i < rows.length; i++) {
    if (!rows[i].section) continue;
    // The section's first row with words.
    for (let j = i + 1; j < rows.length && !rows[j].section; j++) {
      if (!normLyric(rows[j].lyric)) continue;
      const t = firstTime.get(j);
      if (t !== undefined) out.push({ line: rows[i].line, label: rows[i].label, t: Math.max(0, Math.round((t - leadSec) * 100) / 100) });
      break;
    }
  }
  // Keep them in order.
  return out.filter((m, i) => i === 0 || m.t > out[i - 1].t);
}

// ---- Formatting ----

/** 83.4 → "1:23"; with tenths for loop points: "1:23.4". */
export function fmtTime(sec: number, tenths = false): string {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  if (tenths) {
    const st = (Math.floor(s * 10) / 10).toFixed(1);
    return `${m}:${st.padStart(4, '0')}`;
  }
  return `${m}:${String(Math.floor(s)).padStart(2, '0')}`;
}
