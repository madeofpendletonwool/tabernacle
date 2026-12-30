// Strumming patterns: the model the server sends (see strum.go), plus what
// the reader, editor and player need: counts, bars, presets, edit steps and
// playback timing. No DOM or audio here, so it's all unit-tested.

/**
 * D down, U up, '-' no strum (the hand keeps moving, the chord rings),
 * 'rest' stop the sound, 'pm' a palm-muted strum.
 */
export type Stroke = 'D' | 'U' | '-' | 'rest' | 'pm';

export interface StrumBeat {
  stroke: Stroke;
  accent?: boolean;
  /** A muted strum ("chuck"); D or U only. */
  mute?: boolean;
}

export type Subdivision = 4 | 8 | 16;

export interface StrumPattern {
  /** The song part: Intro, Verse, Chorus… ('' = unnamed). */
  name: string;
  /** The pattern's own tempo (UG's), or null. */
  bpm: number | null;
  /** Note value of one slot. */
  subdivision: Subdivision;
  /** Three slots in the time of two. */
  triplet: boolean;
  /** '' = the song's time signature. */
  time_sig: string;
  beats: StrumBeat[];
}

/** Where a song's patterns came from: written here, Ultimate Guitar's, or none. */
export type PatternsSource = '' | 'ug' | 'user';

export const MAX_PATTERNS = 16;
export const MAX_BEATS = 256;
const STROKES: readonly Stroke[] = ['D', 'U', '-', 'rest', 'pm'];
const SUBDIVISIONS: readonly number[] = [4, 8, 16];

// ---- reading what arrives ----

/** Patterns from anywhere (server, cache), tidied; anything unreadable is dropped. */
export function normalizePatterns(x: unknown): StrumPattern[] {
  if (!Array.isArray(x)) return [];
  const out: StrumPattern[] = [];
  for (const p of x.slice(0, MAX_PATTERNS)) {
    if (!p || typeof p !== 'object') continue;
    const o = p as Record<string, unknown>;
    if (!SUBDIVISIONS.includes(o.subdivision as number) || !Array.isArray(o.beats) || !o.beats.length || o.beats.length > MAX_BEATS) continue;
    const beats: StrumBeat[] = [];
    for (const b of o.beats as unknown[]) {
      const s = (b as Record<string, unknown> | null)?.stroke;
      if (!STROKES.includes(s as Stroke)) {
        beats.length = 0;
        break;
      }
      beats.push(tidyBeat(b as StrumBeat));
    }
    if (!beats.length) continue;
    out.push({
      name: typeof o.name === 'string' ? o.name.slice(0, 40) : '',
      bpm: typeof o.bpm === 'number' && o.bpm >= 30 && o.bpm <= 300 ? o.bpm : null,
      subdivision: o.subdivision as Subdivision,
      triplet: o.triplet === true,
      time_sig: typeof o.time_sig === 'string' ? o.time_sig : '',
      beats,
    });
  }
  return out;
}

function tidyBeat(b: StrumBeat): StrumBeat {
  const out: StrumBeat = { stroke: b.stroke };
  if (b.accent && b.stroke !== '-' && b.stroke !== 'rest') out.accent = true;
  if (b.mute && (b.stroke === 'D' || b.stroke === 'U')) out.mute = true;
  return out;
}

// ---- time ----

export interface TimeSig {
  num: number;
  den: number;
}

/** "6/8" → {6, 8}; anything else is 4/4. */
export function parseTimeSig(s: string | null | undefined): TimeSig {
  const m = /^\s*(\d{1,2})\s*\/\s*(1|2|4|8|16)\s*$/.exec(s ?? '');
  const num = m ? Number(m[1]) : 0;
  return num >= 1 && num <= 16 ? { num, den: Number(m![2]) } : { num: 4, den: 4 };
}

/** The time signature a pattern is counted in: its own, else the song's. */
export function patternTimeSig(p: StrumPattern, songTimeSig?: string | null): TimeSig {
  return parseTimeSig(p.time_sig || songTimeSig);
}

/** Slots per counted beat (one 1/den note). 16ths in 4/4: 4; eighth triplets: 3. */
export function slotsPerBeat(p: Pick<StrumPattern, 'subdivision' | 'triplet'>, ts: TimeSig): number {
  const per = Math.max(p.subdivision / ts.den, 0.5);
  return p.triplet ? per * 1.5 : per;
}

/** Slots in one bar. */
export function slotsPerBar(p: Pick<StrumPattern, 'subdivision' | 'triplet'>, ts: TimeSig): number {
  return Math.max(1, Math.round(ts.num * slotsPerBeat(p, ts)));
}

/**
 * The count under each slot: "1 & 2 &", "1 e & a", triplets "1 & a",
 * sixteenth triplets "1 · · & · ·" (blank between).
 */
export function countLabels(p: StrumPattern, ts: TimeSig): string[] {
  const per = slotsPerBeat(p, ts);
  return p.beats.map((_, i) => {
    if (!Number.isInteger(per)) {
      // Quarter-note triplets: three slots per two beats.
      return i % 3 === 0 ? String((((i / 3) * 2) % ts.num) + 1) : '';
    }
    const j = i % per;
    const n = String((Math.floor(i / per) % ts.num) + 1);
    if (j === 0) return n;
    switch (per) {
      case 2:
        return '&';
      case 3:
        return j === 1 ? '&' : 'a';
      case 4:
        return ['', 'e', '&', 'a'][j];
      case 6:
        return j === 3 ? '&' : '';
      default:
        return j === per / 2 ? '&' : '';
    }
  });
}

/** Where each counted beat starts (for spacing beats apart in the row). */
export function beatStarts(p: StrumPattern, ts: TimeSig): boolean[] {
  const per = slotsPerBeat(p, ts);
  const step = Number.isInteger(per) ? per : 3;
  return p.beats.map((_, i) => i % step === 0);
}

/** The pattern cut into bars of slot indexes (the last may be short). */
export function bars(p: StrumPattern, ts: TimeSig): number[][] {
  const n = slotsPerBar(p, ts);
  const out: number[][] = [];
  for (let i = 0; i < p.beats.length; i += n) out.push(p.beats.slice(i, i + n).map((_, j) => i + j));
  return out;
}

// ---- playback timing ----

export const DEFAULT_BPM = 80;

/**
 * The tempo a pattern plays at: the song's (which people can tap or set),
 * else the pattern's own, else 80. It counts the time signature's beat
 * (quarters in 4/4, eighths in 6/8).
 */
export function playBpm(p: StrumPattern, songBpm: number | null | undefined): number {
  for (const v of [songBpm, p.bpm]) if (typeof v === 'number' && v >= 30 && v <= 300) return v;
  return DEFAULT_BPM;
}

/** Seconds per slot. */
export function slotSeconds(p: StrumPattern, ts: TimeSig, bpm: number): number {
  return 60 / bpm / slotsPerBeat(p, ts);
}

/**
 * The slots to schedule in [from, until): slot k starts at start + k·slot.
 * Returns their running numbers and times; k % beats.length is the stroke.
 */
export function slotsBetween(start: number, slot: number, from: number, until: number): { k: number; t: number }[] {
  if (!(slot > 0) || until <= from) return [];
  // Compare times exactly as the loop below computes them, so a slot on a
  // window edge falls in exactly one window.
  let first = Math.max(0, Math.ceil((from - start) / slot));
  while (start + first * slot < from) first++;
  while (first > 0 && start + (first - 1) * slot >= from) first--;
  const out: { k: number; t: number }[] = [];
  for (let k = first; ; k++) {
    const t = start + k * slot;
    if (t >= until) break;
    out.push({ k, t });
    if (out.length > 512) break;
  }
  return out;
}

/** The stroke sounding at `now`, or -1 before the start. */
export function slotAt(now: number, start: number, slot: number, length: number): number {
  if (now < start || !(slot > 0) || length < 1) return -1;
  return Math.floor((now - start) / slot + 1e-9) % length;
}

export interface StrokeSound {
  /** Strings in order: low → high (down) or high → low (up). */
  reverse: boolean;
  /** Relative loudness, 0..1. */
  level: number;
  /** A short choked chuck, or a palm-muted thud. */
  muted: boolean;
  palm: boolean;
  /** Stop what's ringing (rest), sounding nothing. */
  stop: boolean;
  /** Sound nothing, let the chord ring. */
  silent: boolean;
}

/** How a stroke sounds. Ups are lighter; accents louder. */
export function strokeSound(b: StrumBeat): StrokeSound {
  const base = { reverse: false, level: 0, muted: false, palm: false, stop: false, silent: false };
  switch (b.stroke) {
    case '-':
      return { ...base, silent: true };
    case 'rest':
      return { ...base, stop: true, silent: true };
    case 'pm':
      return { ...base, palm: true, level: b.accent ? 0.9 : 0.7 };
    default: {
      const up = b.stroke === 'U';
      return { ...base, reverse: up, muted: !!b.mute, level: (up ? 0.62 : 0.85) * (b.accent ? 1.25 : 1) * (b.mute ? 0.8 : 1) };
    }
  }
}

// ---- editing ----

/** Tap a cell: no strum → down → up → muted → no strum. Rests and palm mutes go back to no strum. */
export function cycleBeat(b: StrumBeat, i: number): StrumBeat {
  if (b.stroke === '-') return { stroke: 'D', accent: b.accent };
  if (b.stroke === 'D' && !b.mute) return { stroke: 'U', accent: b.accent };
  if (b.stroke === 'U' && !b.mute) return { stroke: i % 2 ? 'U' : 'D', mute: true, accent: b.accent };
  return { stroke: '-' };
}

export function toggleAccent(b: StrumBeat): StrumBeat {
  if (b.stroke === '-' || b.stroke === 'rest') return b;
  return tidyBeat({ ...b, accent: !b.accent });
}

/** Change a pattern's grid (subdivision, triplets, time signature), keeping strokes where they fall. */
export function regrid(p: StrumPattern, change: Partial<Pick<StrumPattern, 'subdivision' | 'triplet' | 'time_sig'>>, songTimeSig?: string): StrumPattern {
  const next = { ...p, ...change };
  const oldPer = slotsPerBeat(p, patternTimeSig(p, songTimeSig));
  const ts = patternTimeSig(next, songTimeSig);
  const per = slotsPerBeat(next, ts);
  const oldBars = Math.max(1, Math.ceil(p.beats.length / slotsPerBar(p, patternTimeSig(p, songTimeSig))));
  const len = Math.min(MAX_BEATS, slotsPerBar(next, ts) * oldBars);
  const beats: StrumBeat[] = Array.from({ length: len }, () => ({ stroke: '-' as Stroke }));
  // Each old stroke goes to the new slot nearest its time (in beats).
  p.beats.forEach((b, i) => {
    if (b.stroke === '-') return;
    const j = Math.round((i / oldPer) * per);
    if (j < len && beats[j].stroke === '-') beats[j] = { ...b };
  });
  return { ...next, beats };
}

/** Make the pattern n bars long (copying the first bar into new ones). */
export function setBarCount(p: StrumPattern, n: number, songTimeSig?: string): StrumPattern {
  const per = slotsPerBar(p, patternTimeSig(p, songTimeSig));
  const len = Math.min(MAX_BEATS, Math.max(1, Math.round(n)) * per);
  const first = p.beats.slice(0, per);
  const beats = Array.from({ length: len }, (_, i) => p.beats[i] ?? first[i % per] ?? { stroke: '-' as Stroke });
  return { ...p, beats: beats.map((b) => ({ ...b })) };
}

export function barCount(p: StrumPattern, songTimeSig?: string): number {
  return Math.max(1, Math.ceil(p.beats.length / slotsPerBar(p, patternTimeSig(p, songTimeSig))));
}

const PART_NAMES = ['Verse', 'Chorus', 'Bridge', 'Intro', 'Outro', 'Pre-chorus', 'Solo'];

/** A name for a new part that isn't taken yet. */
export function nextPartName(taken: string[]): string {
  const t = new Set(taken.map((n) => n.trim().toLowerCase()));
  for (const n of PART_NAMES) if (!t.has(n.toLowerCase())) return n;
  for (let i = 2; ; i++) if (!t.has(`part ${i}`)) return `Part ${i}`;
}

// ---- presets ----

export interface Preset {
  id: string;
  label: string;
  /** How it reads, for the picker. */
  hint: string;
  subdivision: Subdivision;
  triplet?: boolean;
  time_sig: string;
  /** D U - x (muted, direction by position), > before a stroke accents it. */
  code: string;
}

export const PRESETS: readonly Preset[] = [
  { id: 'ddu', label: 'Down down-up up-down-up', hint: 'D · D U · U D U', subdivision: 8, time_sig: '', code: '>D - D U - U D U' },
  { id: 'downs', label: 'All downs', hint: 'D D D D', subdivision: 4, time_sig: '', code: '>D D D D' },
  { id: 'eighths', label: 'Steady eighths', hint: 'D U D U D U D U', subdivision: 8, time_sig: '', code: '>D U D U D U D U' },
  { id: 'folk', label: 'Folk', hint: 'D · D U D · D U', subdivision: 8, time_sig: '', code: '>D - D U >D - D U' },
  { id: 'chuck', label: 'Backbeat chuck', hint: 'D · x U · U x U', subdivision: 8, time_sig: '', code: '>D - >x U - U >x U' },
  { id: 'reggae', label: 'Reggae offbeat', hint: '· D · D · D · D', subdivision: 8, time_sig: '', code: '- >D - D - >D - D' },
  { id: 'pop16', label: 'Sixteenths, backbeat', hint: 'D·D· D··U DUD· D··U', subdivision: 16, time_sig: '', code: 'D - D - >D - - U D U D - >D - - U' },
  { id: 'six8', label: '6/8 ballad', hint: 'D D U D D U', subdivision: 8, time_sig: '6/8', code: '>D D U >D D U' },
  { id: 'waltz', label: 'Waltz (3/4)', hint: 'D D D', subdivision: 4, time_sig: '3/4', code: '>D D D' },
  { id: 'shuffle', label: 'Shuffle (triplets)', hint: 'D · U D · U', subdivision: 8, triplet: true, time_sig: '', code: '>D - U D - U >D - U D - U' },
];

/** Strokes from a short code like ">D - D U x". */
export function parseCode(code: string): StrumBeat[] {
  return code
    .trim()
    .split(/\s+/)
    .map((tok, i) => {
      const accent = tok.startsWith('>');
      const t = accent ? tok.slice(1) : tok;
      if (t === 'D' || t === 'U') return tidyBeat({ stroke: t, accent });
      if (t === 'x') return tidyBeat({ stroke: i % 2 ? 'U' : 'D', mute: true, accent });
      if (t === 'pm') return tidyBeat({ stroke: 'pm', accent });
      if (t === 'r') return { stroke: 'rest' };
      return { stroke: '-' };
    });
}

export function fromPreset(pr: Preset, name: string): StrumPattern {
  return { name, bpm: null, subdivision: pr.subdivision, triplet: !!pr.triplet, time_sig: pr.time_sig, beats: parseCode(pr.code) };
}

/** A blank pattern: one bar of the grid, nothing strummed yet. */
export function blankPattern(name: string, subdivision: Subdivision = 8, songTimeSig?: string): StrumPattern {
  const p: StrumPattern = { name, bpm: null, subdivision, triplet: false, time_sig: '', beats: [] };
  const n = slotsPerBar(p, patternTimeSig(p, songTimeSig));
  return { ...p, beats: Array.from({ length: n }, () => ({ stroke: '-' as Stroke })) };
}

/** Same patterns? (For "has this changed" checks.) */
export function samePatterns(a: StrumPattern[] | null | undefined, b: StrumPattern[] | null | undefined): boolean {
  return JSON.stringify(normalizePatterns(a ?? [])) === JSON.stringify(normalizePatterns(b ?? []));
}

/** A one-line text form, for print and screen readers: "D - D U | - U D U". */
export function patternText(p: StrumPattern, ts: TimeSig): string {
  const sym = (b: StrumBeat) =>
    (b.accent ? '>' : '') + (b.stroke === 'rest' ? 'r' : b.stroke === 'pm' ? 'pm' : b.mute ? 'x' : b.stroke);
  return bars(p, ts)
    .map((bar) => bar.map((i) => sym(p.beats[i])).join(' '))
    .join(' | ');
}

/** Read aloud: "down, rest, down, up…" */
export function patternSpoken(p: StrumPattern): string {
  const word = (b: StrumBeat) =>
    (b.accent ? 'accented ' : '') +
    ({ D: b.mute ? 'muted down' : 'down', U: b.mute ? 'muted up' : 'up', '-': 'skip', rest: 'rest', pm: 'palm mute' } as const)[b.stroke];
  return p.beats.map(word).join(', ');
}

// ---- print layout ----

export interface PrintCell {
  beat: StrumBeat;
  label: string;
  /** x offset from the line's start, in the caller's units. */
  x: number;
}

export interface PrintLine {
  /** The part's name, on its first line only. */
  name: string;
  cells: PrintCell[];
  /** Width of one cell. */
  cell: number;
}

/**
 * Lays patterns out as lines for print: whole bars per line, a little space
 * between beats and more between bars, wrapping bars that don't fit `width`
 * (after a `labelW` column for the part name).
 */
export function printLines(patterns: StrumPattern[], songTimeSig: string, width: number, labelW: number, max = 6): PrintLine[] {
  const out: PrintLine[] = [];
  const room = Math.max(40, width - labelW);
  for (const [pi, p] of patterns.slice(0, max).entries()) {
    const ts = patternTimeSig(p, songTimeSig);
    const perBar = slotsPerBar(p, ts);
    const cell = perBar <= 4 ? 16 : perBar <= 8 ? 12 : perBar <= 12 ? 10 : 8.5;
    const beatGap = cell * 0.35;
    const barGap = cell * 1.2;
    const labels = countLabels(p, ts);
    const starts = beatStarts(p, ts);
    const name = p.name || (patterns.length > 1 ? `Pattern ${pi + 1}` : 'Strum');
    let line: PrintLine = { name, cells: [], cell };
    let x = 0;
    for (const bar of bars(p, ts)) {
      const barW = bar.length * cell + bar.filter((i, j) => j > 0 && starts[i]).length * beatGap;
      if (line.cells.length && x + barGap + barW > room) {
        out.push(line);
        line = { name: '', cells: [], cell };
        x = 0;
      } else if (line.cells.length) x += barGap;
      bar.forEach((i, j) => {
        if (j > 0 && starts[i]) x += beatGap;
        line.cells.push({ beat: p.beats[i], label: labels[i], x });
        x += cell;
      });
    }
    if (line.cells.length) out.push(line);
  }
  return out;
}
