// Song tempo: tap tempo, BPM helpers, and the pace of tempo-based auto-scroll.
// Pure functions (no DOM), shared by the song view, stage mode, the editor
// and tests.

import type { BpmSource, ScrollModePref } from './api';
import type { Block } from './tabparse';

export const MIN_BPM = 30;
export const MAX_BPM = 300;
/** A chord/lyric line is about this many bars, unless the person says otherwise. */
export const DEFAULT_BARS_PER_LINE = 2;
export const BARS_PER_LINE_CHOICES = [1, 2, 4] as const;
export const NUDGE_MIN = -50;
export const NUDGE_MAX = 100;
export const NUDGE_STEP = 5;

export const validBpm = (v: number | null | undefined): v is number => typeof v === 'number' && v >= MIN_BPM && v <= MAX_BPM;

/** Rounds to one decimal and keeps it within 30–300. */
export function clampBpm(v: number): number {
  return Math.round(Math.min(MAX_BPM, Math.max(MIN_BPM, v)) * 10) / 10;
}

/** Half or double a BPM (detected tempos are often off by 2x); null if that leaves the sane range. */
export function scaleBpm(v: number, factor: 0.5 | 2): number | null {
  const out = Math.round(v * factor * 10) / 10;
  return validBpm(out) ? out : null;
}

/** For display: whole numbers without decimals. */
export const fmtBpm = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(1));

// ---- Tap tempo ----

/** Taps further apart than this start over. */
export const TAP_RESET_MS = 2000;
/** Average over at most this many taps (7 intervals). */
export const TAP_WINDOW = 8;
/** Taps needed before the reading counts as steady. */
export const TAP_STEADY = 4;

export class TapTempo {
  private taps: number[] = [];

  /** Registers a tap at time `now` (ms). Returns the BPM so far, or null after the first tap. */
  tap(now: number): number | null {
    const last = this.taps[this.taps.length - 1];
    if (last !== undefined && now - last > TAP_RESET_MS) this.taps = [];
    // A bounce (two events for one tap) isn't a beat.
    if (last !== undefined && now - last < 60000 / (MAX_BPM * 1.5) && this.taps.length) return this.bpm();
    this.taps.push(now);
    if (this.taps.length > TAP_WINDOW) this.taps.shift();
    return this.bpm();
  }

  /** Average of the intervals in the window, as BPM; null with fewer than two taps. */
  bpm(): number | null {
    if (this.taps.length < 2) return null;
    const span = this.taps[this.taps.length - 1] - this.taps[0];
    const avg = span / (this.taps.length - 1);
    return avg > 0 ? clampBpm(60000 / avg) : null;
  }

  get count() {
    return this.taps.length;
  }
  get steady() {
    return this.taps.length >= TAP_STEADY;
  }
  /** Whether a tap at `now` would start a new measurement. */
  expired(now: number) {
    const last = this.taps[this.taps.length - 1];
    return last === undefined || now - last > TAP_RESET_MS;
  }
  reset() {
    this.taps = [];
  }
}

// ---- Time signatures ----

export const TIME_SIGNATURES = ['4/4', '3/4', '6/8', '2/4', '12/8', '5/4', '7/8'];

/**
 * Beats per bar as people tap them: the top number for x/4 and x/2; compound
 * x/8 (6/8, 9/8, 12/8) counts dotted-quarter beats (6/8 = 2); other x/8 count
 * every eighth note. Unknown or empty = 4/4.
 */
export function beatsPerBar(ts: string | null | undefined): number {
  const m = /^\s*(\d{1,2})\s*\/\s*(\d{1,2})\s*$/.exec(ts ?? '');
  if (!m) return 4;
  const top = Number(m[1]);
  const bottom = Number(m[2]);
  if (!top) return 4;
  if (bottom === 8 && top % 3 === 0 && top > 3) return top / 3;
  return top;
}

export function secondsPerBar(bpm: number, ts: string | null | undefined): number {
  return (beatsPerBar(ts) * 60) / bpm;
}

// ---- Song length ----

export function fmtDuration(sec: number): string {
  const s = Math.round(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** "3:42", "3m42", "222" (seconds) → seconds; "" → null; nonsense → NaN. */
export function parseDuration(s: string): number | null {
  const t = s.trim();
  if (!t) return null;
  let m = /^(\d{1,3})\s*[:m.]\s*(\d{1,2})\s*s?$/.exec(t);
  if (m && Number(m[2]) < 60) return Number(m[1]) * 60 + Number(m[2]);
  m = /^(\d{1,4})\s*s?$/.exec(t);
  if (m) return Number(m[1]);
  return NaN;
}

// ---- Auto-scroll pace ----

export type ScrollMode = 'length' | 'tempo' | 'manual' | 'recording';

export interface TempoInfo {
  bpm: number | null;
  time_signature: string;
  duration_sec: number | null;
}

/** The mode "Auto" means for this song: song length, else tempo, else manual. */
export function autoMode(t: TempoInfo): ScrollMode {
  if (t.duration_sec && t.duration_sec > 0) return 'length';
  if (validBpm(t.bpm)) return 'tempo';
  return 'manual';
}

/**
 * The mode to use: the person's choice when the song has what it needs, else
 * the best available. `recording` says the practice player is playing a
 * recording with mapped sections: Auto then follows the recording.
 */
export function effectiveMode(pref: ScrollModePref, t: TempoInfo, recording = false): ScrollMode {
  if (pref === 'manual') return 'manual';
  if (recording && (pref === '' || pref === 'recording')) return 'recording';
  if (pref === 'recording') return autoMode(t);
  if (pref === 'length' && t.duration_sec && t.duration_sec > 0) return 'length';
  if (pref === 'tempo' && validBpm(t.bpm)) return 'tempo';
  return autoMode(t);
}

/**
 * Musical lines in a song: each chord/lyric pair, chord-only line or lyric
 * line is one; each tab system (a run of staff lines) is one. Section
 * headers and blank lines take no time.
 */
export function countLines(blocks: Block[]): number {
  let n = 0;
  for (const b of blocks) {
    if (b.kind === 'pair' || b.kind === 'chords') n++;
    else if (b.kind === 'chart') n += b.rows.reduce((k, r) => k + r.repeat, 0);
    else if (b.kind === 'text') n += b.text.trim() ? 1 : 0;
    else if (b.kind === 'tab') {
      let inSystem = false;
      for (const l of b.lines) {
        if (l.kind === 'staff') {
          if (!inSystem) n++;
          inSystem = true;
        } else inSystem = false;
      }
    }
  }
  return n;
}

/** How long the song takes at this tempo: lines × bars per line × seconds per bar. */
export function tempoSeconds(lines: number, bpm: number, ts: string, barsPerLine = DEFAULT_BARS_PER_LINE): number {
  return lines * barsPerLine * secondsPerBar(bpm, ts);
}

/**
 * How long the scroll should take for a song of this length: it finishes a
 * little before the recording does (outros fade, and the last lines should
 * be on screen while they're played).
 */
export function lengthPlaySeconds(durationSec: number): number {
  return Math.max(10, durationSec * 0.95 - 3);
}

/** The seconds the whole body should take to scroll in this mode, nudge included; null in manual. */
export function playSeconds(
  mode: ScrollMode,
  t: TempoInfo,
  lines: number,
  opts: { barsPerLine?: number | null; nudge?: number } = {},
): number | null {
  let secs: number;
  if (mode === 'length' && t.duration_sec) secs = lengthPlaySeconds(t.duration_sec);
  else if (mode === 'tempo' && validBpm(t.bpm) && lines > 0) secs = tempoSeconds(lines, t.bpm, t.time_signature, opts.barsPerLine || DEFAULT_BARS_PER_LINE);
  else return null;
  // A positive nudge is faster: the same distance in less time.
  return secs / nudgeFactor(opts.nudge ?? 0);
}

export const nudgeFactor = (nudge: number) => 1 + Math.max(NUDGE_MIN, Math.min(NUDGE_MAX, nudge)) / 100;

/** Pixels per second to cover `distance` in `seconds`. */
export function pxPerSecond(distance: number, seconds: number): number {
  return seconds > 0 && distance > 0 ? distance / seconds : 0;
}

/**
 * Where the page should be scrolled at a moment: the "reading line" (a
 * document y that moves through the song body at a steady pace) is held
 * `focus` px below the top of the screen. Never moves the page back up, and
 * stays within the scrollable range.
 */
export function scrollTargetFor(readingY: number, focus: number, current: number, maxScroll: number): number {
  return Math.max(current, Math.min(maxScroll, readingY - focus));
}

// ---- Labels ----

export const SOURCE_LABELS: Record<BpmSource, string> = {
  '': '',
  ug: 'UG',
  deezer: 'Deezer',
  getsongbpm: 'GetSongBPM',
  manual: 'set by hand',
  tap: 'tapped',
};

export const GETSONGBPM_URL = 'https://getsongbpm.com';

export const MODE_LABELS: Record<ScrollMode, string> = { length: 'Song length', tempo: 'Tempo', manual: 'Manual', recording: 'Recording' };
