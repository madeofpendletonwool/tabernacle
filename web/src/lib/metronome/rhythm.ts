// Metronome timing, without Web Audio: meters, accents, subdivisions, the
// count-in and the speed trainer, and the clicks due in a window of time.
// The player (metronome.svelte.ts) asks for the clicks due in the next
// fraction of a second on the audio clock and schedules them there, so the
// timing is sample-accurate however late the JavaScript timer runs.

export type Accent = 'accent' | 'normal' | 'mute';
export type Subdivision = 1 | 2 | 3 | 4;
/** How a compound meter (6/8, 9/8, 12/8) is counted: in dotted quarters, or every eighth. */
export type Feel = 'dotted' | 'eighth';
/** What a click sounds like: the bar's first beat, an accented beat, a beat, a subdivision. */
export type ClickSound = 'down' | 'accent' | 'beat' | 'sub';

export const METERS = ['2/4', '3/4', '4/4', '5/4', '6/8', '7/8', '9/8', '12/8'] as const;
export type MeterId = (typeof METERS)[number];

export const SUBDIVISIONS: { v: Subdivision; label: string; title: string }[] = [
  { v: 1, label: '♩', title: 'Beats only' },
  { v: 2, label: '♫', title: 'Eighths' },
  { v: 3, label: '3', title: 'Triplets' },
  { v: 4, label: '♬', title: 'Sixteenths' },
];

export const isMeter = (v: unknown): v is MeterId => typeof v === 'string' && (METERS as readonly string[]).includes(v);

/** "6/8" → {num 6, den 8}; else 4/4. */
export function parseMeter(ts: string | null | undefined): { num: number; den: number } {
  const m = /^\s*(\d{1,2})\s*\/\s*(\d{1,2})\s*$/.exec(ts ?? '');
  return m && Number(m[1]) >= 1 && Number(m[1]) <= 16 ? { num: Number(m[1]), den: Number(m[2]) } : { num: 4, den: 4 };
}

/** The meter offered for a song's time signature (a song in 6/4 gets the nearest we have: 3/4's cousin, 6/8). */
export function meterFor(ts: string | null | undefined): MeterId {
  const t = (ts ?? '').replace(/\s+/g, '');
  if (isMeter(t)) return t;
  const { num, den } = parseMeter(ts);
  if (den === 8) return num % 3 === 0 ? (num >= 12 ? '12/8' : num >= 9 ? '9/8' : '6/8') : '7/8';
  if (num === 2 || num === 3 || num === 5) return `${num}/4` as MeterId;
  return '4/4';
}

export const isCompound = (id: MeterId) => id === '6/8' || id === '9/8' || id === '12/8';

export interface Layout {
  /** Pulses (dots) per bar: what the BPM counts. */
  beats: number;
  /** The note the BPM counts: ♩, ♪ or ♩. */
  unit: '♩' | '♪' | '♩.';
  /** The subdivision that suits it by default. */
  subdivision: Subdivision;
  accents: Accent[];
}

/**
 * How a meter is counted. Simple meters count quarter notes with the first
 * beat accented. Compound meters count dotted quarters (6/8 is two beats,
 * as people tap it and as song tempos are given) with the eighths as
 * triplets, or, counted in eighths, accent each group of three. Odd eighth
 * meters group 2+2+3 (7/8).
 */
export function meterLayout(id: MeterId, feel: Feel = 'dotted'): Layout {
  const { num } = parseMeter(id);
  const accentsAt = (n: number, at: number[]): Accent[] => Array.from({ length: n }, (_, i) => (at.includes(i) ? 'accent' : 'normal'));
  if (isCompound(id)) {
    if (feel === 'dotted') return { beats: num / 3, unit: '♩.', subdivision: 3, accents: accentsAt(num / 3, [0]) };
    return { beats: num, unit: '♪', subdivision: 1, accents: accentsAt(num, [0, 3, 6, 9]) };
  }
  if (id === '7/8') return { beats: 7, unit: '♪', subdivision: 1, accents: accentsAt(7, [0, 2, 4]) };
  return { beats: num, unit: '♩', subdivision: 1, accents: accentsAt(num, [0]) };
}

/** Tap a beat: accent → normal → silent → accent. */
export function cycleAccent(a: Accent): Accent {
  return a === 'accent' ? 'normal' : a === 'normal' ? 'mute' : 'accent';
}

/** Accents for `beats` beats: the saved ones where they fit, the meter's defaults elsewhere. */
export function fitAccents(saved: unknown, fallback: Accent[]): Accent[] {
  if (!Array.isArray(saved) || saved.length !== fallback.length) return fallback.slice();
  return saved.map((a, i) => (a === 'accent' || a === 'normal' || a === 'mute' ? a : fallback[i]));
}

// ---- scheduling ----

export interface Rhythm {
  bpm: number;
  beats: number;
  subdivision: number;
  accents: Accent[];
}

/** Where the metronome is: the next click's time and place. Bars before 0 are the count-in. */
export interface Cursor {
  time: number;
  bar: number;
  beat: number;
  sub: number;
}

export interface Click {
  time: number;
  bar: number;
  beat: number;
  sub: number;
  /** null: a silent beat (still shown). */
  sound: ClickSound | null;
  countIn: boolean;
}

/** Start at `time`, with `countInBars` bars of count-in first. */
export function startCursor(time: number, countInBars = 0): Cursor {
  return { time, bar: countInBars >= 1 ? -Math.floor(countInBars) : 0, beat: 0, sub: 0 };
}

/** The sound of a click (null: silent). The count-in sounds every beat and no subdivisions. */
export function clickSound(c: Pick<Cursor, 'bar' | 'beat' | 'sub'>, r: Rhythm): ClickSound | null {
  if (c.bar < 0) return c.sub ? null : c.beat === 0 ? 'down' : 'beat';
  const a = r.accents[c.beat] ?? 'normal';
  if (a === 'mute') return null;
  if (c.sub) return 'sub';
  if (a === 'accent') return c.beat === 0 ? 'down' : 'accent';
  return 'beat';
}

/**
 * The clicks due before `until`, and where to carry on from. `rhythmFor`
 * gives the rhythm for a bar (the speed trainer speeds bars up); it's read
 * at every click, so a tempo change applies from the next one.
 */
export function clicksUntil(cursor: Cursor, rhythmFor: (bar: number) => Rhythm, until: number): { clicks: Click[]; cursor: Cursor } {
  const clicks: Click[] = [];
  let c = { ...cursor };
  for (let guard = 0; c.time < until && guard < 2048; guard++) {
    const r = rhythmFor(c.bar);
    const subs = c.bar < 0 ? 1 : Math.max(1, Math.round(r.subdivision));
    const beats = Math.max(1, r.beats);
    // A meter or subdivision changed under us: carry on from the next beat or bar.
    if (c.sub >= subs) c = { ...c, sub: 0, beat: c.beat + 1 };
    if (c.beat >= beats) c = { ...c, beat: 0, bar: c.bar + 1 };
    clicks.push({ time: c.time, bar: c.bar, beat: c.beat, sub: c.sub, sound: clickSound(c, r), countIn: c.bar < 0 });
    const step = 60 / r.bpm / subs;
    let { bar, beat, sub } = c;
    sub++;
    if (sub >= subs) {
      sub = 0;
      beat++;
      if (beat >= beats) {
        beat = 0;
        bar++;
      }
    }
    c = { time: c.time + step, bar, beat, sub };
  }
  return { clicks, cursor: c };
}

// ---- speed trainer ----

export interface Trainer {
  on: boolean;
  /** BPM added each time. */
  step: number;
  /** Every this many bars. */
  every: number;
  /** Up to this BPM. */
  max: number;
}

export const DEFAULT_TRAINER: Trainer = { on: false, step: 5, every: 4, max: 160 };

/** The tempo of bar `bar` (0 = the first after the count-in). */
export function trainerBpm(base: number, t: Trainer, bar: number): number {
  if (!t.on || bar < 0 || t.every < 1 || t.step === 0) return base;
  const v = base + t.step * Math.floor(bar / t.every);
  return t.step > 0 ? Math.min(Math.max(base, t.max), v) : Math.max(Math.min(base, t.max), v);
}

// ---- display ----

/** The Italian tempo marking for a BPM. */
export function tempoName(bpm: number): string {
  if (bpm < 40) return 'Grave';
  if (bpm < 60) return 'Largo';
  if (bpm < 66) return 'Larghetto';
  if (bpm < 76) return 'Adagio';
  if (bpm < 108) return 'Andante';
  if (bpm < 120) return 'Moderato';
  if (bpm < 156) return 'Allegro';
  if (bpm < 176) return 'Vivace';
  if (bpm < 200) return 'Presto';
  return 'Prestissimo';
}

/** BPM change for a vertical drag of `dy` px (up is faster): 1 BPM per 6 px, quicker for long drags. */
export function dragBpm(start: number, dy: number): number {
  const d = -dy / 6;
  const fast = Math.sign(d) * Math.max(0, Math.abs(d) - 20) * 1; // past 20 BPM, twice as fast
  return start + Math.round(d + fast);
}
