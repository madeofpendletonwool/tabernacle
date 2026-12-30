// The backing jam's plan: a draft as played (its arrangement, or the
// sections in order) laid out as bars (repeats played out, "of" sections
// playing their source), with each bar's time signature, tempo and
// transposition, which pattern each part plays where (the time it's
// played, then the section, then its energy, then the song), and what every
// part plays in a bar, as events on a tick grid. Pure functions: the engine
// (engine.svelte.ts) turns events into sound, the tests check the music.

import { parseTimeSig, PRESETS, parseCode, slotsPerBar, slotsPerBeat, strokeSound, type StrokeSound, type TimeSig } from '../../strum';
import { chordChanges, soundingChords } from '../grid';
import { played, transposeChordName, transposeRiffForText } from '../content';
import { cellFactor, clampTempo, isCompoundTs, TempoMap, TPC as MAP_TPC } from '../arrange/tempo';
import { migrateStructure, PARTS, type DraftStructure, type Feel, type FillType, type JamPart, type JamSettings, type PartName, type Riff, type RiffNote, type SectionJam, type SectionKind } from '../types';
import { drumBar, percBar, type DrumHit } from './grooves';

/** Ticks in one grid cell (a beat of the time signature: a quarter in 4/4, an eighth in 6/8). */
export const TPC = MAP_TPC;

/** x/8 with a multiple of three beats (6/8, 9/8, 12/8): felt in dotted quarters. */
export const isCompound = isCompoundTs;

/**
 * Seconds per grid cell at a tempo, counted as people tap it (tempo.ts):
 * quarters in x/4, dotted quarters in 6/8 (three cells a beat), eighths in 7/8.
 */
export function cellSeconds(bpm: number, ts: TimeSig): number {
  return cellFactor(ts) / clampTempo(bpm);
}

/** Cells in one counted beat (3 in compound time, else 1): for clicks and count-ins. */
export const cellsPerBeat = (ts: TimeSig) => (isCompound(ts) ? 3 : 1);

/** A riff note as the jam plays it (ties joined, techniques turned into sound). */
export interface PlayNote {
  tick: number;
  midi: number;
  dur: number;
  vel: number;
  /** Bend up to (cents) over the note's first half; a release starts there and comes down. */
  bend?: number;
  release?: boolean;
  vib?: boolean;
  /** Dead (a muted click) or palm-muted (short, damped). */
  dead?: boolean;
  pm?: boolean;
}

export interface BarRiff {
  lane: number;
  inst: Riff['inst'];
  name: string;
  notes: PlayNote[];
  /** The lane's own notes in the bar (string, fret, techniques; ticks from the bar's start), for tab exports. */
  raw: RiffNote[];
  riff: Riff;
}

export interface JamBar {
  /** Index into the timeline. */
  i: number;
  /** Section index in the draft, its id. */
  sec: number;
  sectionId: string;
  /** Which time through the song's arrangement (index into played()), its item's id. */
  inst: number;
  instId: string;
  /** Which repeat of it (0-based), and the bar in the section. */
  rep: number;
  inSec: number;
  barsInSec: number;
  /** First bar of this time through (a crash lands here, after the first). */
  first: boolean;
  /** Last bar of this time through (a fill goes here). */
  last: boolean;
  cells: number;
  ts: TimeSig;
  /** Tempo at the bar's start and end (they differ in a gradual change), and its stretch (a held bar: 2). */
  bpm0: number;
  bpm1: number;
  stretch: number;
  /** The chord sounding on each cell (null: none, N.C.), transposed as this time says. */
  chords: (string | null)[];
  /** Whether a chord starts on each cell (always on cell 0 when one is sounding). */
  starts: boolean[];
  /** The first chord of the bar after (for walking bass and fills). */
  next: string | null;
  /** The section's jam changes, and this time's. */
  over: SectionJam;
  item: SectionJam;
  /** 1..5, or 0: not set. */
  energy: number;
  transpose: number;
  /** The held last bar (a fermata), or the stop. */
  hold: boolean;
  stop: boolean;
  /** The riff lanes' notes in this bar (ticks from the bar's start). */
  riffs: BarRiff[];
}

// ---- riffs as played ----

const prepared = new WeakMap<Riff, PlayNote[]>();

/** Harmonic pitch over the open string for a fret (natural harmonics). */
const HARMONIC: Record<number, number> = { 12: 12, 7: 19, 19: 19, 5: 24, 24: 24, 4: 28, 9: 28, 16: 28, 3: 31 };

/**
 * A riff's notes as they sound: a tied note lengthens the one before it on
 * its string (or of its pitch); a dead note is a short click; palm-muted
 * notes are short and soft; a hammer-on or pull-off lands softer; a bend or
 * release bends; a harmonic sounds its harmonic.
 */
export function playNotes(r: Riff): PlayNote[] {
  const hit = prepared.get(r);
  if (hit) return hit;
  const order = r.notes.map((n, i) => ({ n, i })).sort((a, b) => a.n.start - b.n.start || a.i - b.i);
  const out: (PlayNote & { string?: number; legatoNext?: boolean })[] = [];
  for (const { n } of order) {
    if (n.tie) {
      for (let k = out.length - 1; k >= 0; k--) {
        const p = out[k];
        if ((n.string !== undefined ? p.string === n.string : p.midi === n.midi) && p.tick <= n.start) {
          p.dur = Math.max(p.dur, n.start + n.dur - p.tick);
          break;
        }
      }
      continue;
    }
    const t = n.tech ?? [];
    const note: PlayNote & { string?: number; legatoNext?: boolean } = { tick: n.start, midi: n.midi, dur: n.dur, vel: n.vel / 127, string: n.string };
    if (t.includes('<>')) {
      const open = n.string !== undefined ? r.tuning[r.tuning.length - n.string] + r.capo : n.midi - (n.fret ?? 0);
      note.midi = Math.min(127, open + (HARMONIC[n.fret ?? 12] ?? 12));
    }
    if (t.includes('x')) {
      note.dead = true;
      note.dur = Math.min(n.dur, 2);
      note.vel *= 0.6;
    } else if (t.includes('pm')) {
      note.pm = true;
      note.dur = Math.min(n.dur, 5);
      note.vel *= 0.8;
    }
    if (t.includes('b')) note.bend = (n.bend || 2) * 100;
    else if (t.includes('r')) {
      note.bend = (n.bend || 2) * 100;
      note.release = true;
    }
    if (t.includes('~')) note.vib = true;
    const prev = out[out.length - 1];
    if (prev?.legatoNext) note.vel *= 0.65;
    note.legatoNext = t.includes('h') || t.includes('p') || t.includes('/') || t.includes('\\');
    out.push(note);
  }
  const notes = out.map(({ string: _s, legatoNext: _l, ...n }) => n);
  prepared.set(r, notes);
  return notes;
}

/** A riff's written notes in [from, to) ticks of its section (looping), from `from`, transposed (frets moved). */
export function riffRawSlice(r: Riff, from: number, to: number, semis = 0): RiffNote[] {
  const period = Math.max(1, r.bars) * Math.max(1, r.cells) * TPC;
  const src = semis ? transposeRiffForText(r, semis).notes : r.notes;
  const out: RiffNote[] = [];
  for (let m = Math.floor(from / period); m * period < to; m++)
    for (const n of src) {
      const at = m * period + n.start;
      if (at >= from && at < to) out.push({ ...n, start: at - from, dur: Math.min(n.dur, to - at) });
    }
  return out.sort((a, b) => a.start - b.start);
}

/** A riff's notes falling in [from, to) ticks of its section (it loops every riff.bars), from `from`. */
export function riffSlice(r: Riff, from: number, to: number, semis = 0): PlayNote[] {
  const period = Math.max(1, r.bars) * Math.max(1, r.cells) * TPC;
  const out: PlayNote[] = [];
  const notes = playNotes(r);
  for (let m = Math.floor(from / period); m * period < to; m++) {
    for (const n of notes) {
      const at = m * period + n.tick;
      if (at >= from && at < to) out.push({ ...n, tick: at - from, midi: Math.max(0, Math.min(127, n.midi + semis)) });
    }
  }
  return out.sort((a, b) => a.tick - b.tick);
}

// ---- the timeline ----

/**
 * The draft as bars, as the arrangement plays it. A section with no grid
 * plays its lyric chords, a bar each; one with neither (and no riff) is left
 * out (nothing to play). `bpm` is the song's tempo (the first bar's).
 */
export function timeline(structure: DraftStructure, timeSig: string, bpm = 90): JamBar[] {
  const st = migrateStructure(structure);
  let ts = parseTimeSig(timeSig);
  let tempo = clampTempo(bpm);
  const out: JamBar[] = [];
  let carry: string | null = null;
  const secIndex = new Map(st.sections.map((s, i) => [s.id, i]));
  const items = played(st);
  items.forEach((p, ii) => {
    const it = p.item;
    if (it.ts) ts = parseTimeSig(it.ts);
    if (it.tempo) tempo = clampTempo(it.tempo);
    const n = Math.max(1, Math.min(16, ts.num));
    const src = p.src;
    let grid = src.chords.filter((b) => b.length);
    if (!grid.some((b) => b.some(Boolean))) {
      const cs = chordChanges(src.lyrics.map((l) => l.chords.map((c) => c.chord)));
      grid = cs.length ? cs.map((c) => [c, ...Array.from({ length: n - 1 }, () => '')]) : grid;
    }
    const riffs = (src.riffs ?? []).filter((r) => r.notes.length);
    // A section with only riffs plays them (over its own bars, or the longest riff's length).
    if (riffs.length && !grid.length) {
      const longest = Math.max(...riffs.map((r) => r.bars));
      grid = Array.from({ length: longest }, () => Array.from({ length: n }, () => ''));
    }
    if (!grid.length || (!grid.some((b) => b.some(Boolean)) && !riffs.length)) {
      if (it.ramp) tempo = clampTempo(it.ramp.to);
      return;
    }
    const semis = it.transpose ?? 0;
    const reps = Math.max(1, Math.min(16, p.repeat));
    const total = reps * grid.length;
    const rampBars = it.ramp ? Math.max(1, Math.min(total, it.ramp.bars)) : 0;
    const from = tempo;
    const to = it.ramp ? clampTempo(it.ramp.to) : tempo;
    const tempoAt = (j: number) => (j <= total - rampBars ? from : from + ((to - from) * (j - (total - rampBars))) / rampBars);
    const grid2 = grid.map((b) => fit(b, n).map((c) => transposeChordName(c, semis)));
    let j = 0;
    for (let r = 0; r < reps; r++) {
      const sounding = soundingChords(grid2, carry);
      sounding.forEach((chords, bi) => {
        const raw = grid2[bi];
        const starts = chords.map((c, k) => !!raw[k] || (k === 0 && c !== null));
        const lastBar = r === reps - 1 && bi === grid.length - 1;
        out.push({
          i: out.length,
          sec: secIndex.get(p.sec.id) ?? 0,
          sectionId: p.sec.id,
          inst: ii,
          instId: it.id,
          rep: r,
          inSec: bi,
          barsInSec: grid.length,
          first: r === 0 && bi === 0,
          last: lastBar,
          cells: n,
          ts,
          bpm0: tempoAt(j),
          bpm1: tempoAt(j + 1),
          stretch: lastBar && it.hold ? 2 : 1,
          chords,
          starts,
          next: null,
          over: p.sec.jam ?? {},
          item: it.jam ?? {},
          energy: it.energy ?? 0,
          transpose: semis,
          hold: lastBar && !!it.hold,
          stop: lastBar && !!it.stop,
          riffs: riffs.map((rf, lane) => ({
            lane,
            inst: rf.inst,
            name: rf.name ?? '',
            riff: rf,
            notes: riffSlice(rf, bi * n * TPC, (bi + 1) * n * TPC, semis),
            raw: riffRawSlice(rf, bi * n * TPC, (bi + 1) * n * TPC, semis),
          })),
        });
        j++;
      });
      carry = sounding[sounding.length - 1][n - 1];
    }
    tempo = to;
  });
  for (let k = 0; k < out.length; k++) out[k].next = out[k + 1]?.chords[0] ?? out[0]?.chords[0] ?? null;
  return out;
}

/** The tempo map of a timeline: where each bar is in seconds. */
export function tempoMapOf(tl: JamBar[]): TempoMap {
  return new TempoMap(tl.map((b) => ({ cells: b.cells, ts: b.ts, bpm0: b.bpm0, bpm1: b.bpm1, stretch: b.stretch })));
}

function fit(bar: string[], n: number): string[] {
  if (bar.length === n) return bar;
  const out = Array.from({ length: n }, () => '');
  bar.forEach((c, k) => {
    if (c) out[Math.min(n - 1, Math.floor((k * n) / bar.length))] = c;
  });
  return out;
}

/** The bars of the first time section index `sec` is played (all its repeats), as a [from, to) range. */
export function sectionRange(tl: JamBar[], sec: number): [number, number] | null {
  const first = tl.find((b) => b.sec === sec);
  return first ? instanceRange(tl, first.inst) : null;
}

/** The bars of one time through (arrangement index), as a [from, to) range. */
export function instanceRange(tl: JamBar[], inst: number): [number, number] | null {
  let a = -1;
  let b = -1;
  for (const bar of tl) {
    if (bar.inst !== inst) continue;
    if (a < 0) a = bar.i;
    b = bar.i + 1;
  }
  return a >= 0 ? [a, b] : null;
}

// ---- patterns ----

export interface PatternChoice {
  id: string;
  label: string;
}

export const DRUM_GROOVES: PatternChoice[] = [
  { id: 'rock', label: 'Rock 8ths' },
  { id: 'halftime', label: 'Half-time' },
  { id: 'four', label: 'Four on the floor' },
  { id: 'shuffle', label: 'Shuffle' },
  { id: 'ballad', label: 'Ballad' },
  { id: 'sidestick', label: 'Side-stick' },
  { id: 'six8', label: '6/8' },
  { id: 'waltz', label: '3/4 waltz' },
  { id: 'tom', label: 'Floor-tom pulse' },
  { id: 'off', label: 'Off' },
];
export const BASS_LINES: PatternChoice[] = [
  { id: 'rootfifth', label: 'Root and fifth' },
  { id: 'root', label: 'Roots, held' },
  { id: 'eighths', label: 'Driving 8ths' },
  { id: 'octave', label: 'Octaves' },
  { id: 'walk', label: 'Walking' },
  { id: 'follow', label: 'Follow the riff' },
  { id: 'custom', label: 'Bass riff (tab)' },
  { id: 'off', label: 'Off' },
];
export const PERC_PATTERNS: PatternChoice[] = [
  { id: 'shaker', label: 'Shaker' },
  { id: 'tambourine', label: 'Tambourine' },
  { id: 'shakertamb', label: 'Shaker and tambourine' },
  { id: 'clap', label: 'Claps' },
  { id: 'cowbell', label: 'Cowbell' },
  { id: 'off', label: 'Off' },
];
export const KEYS_PATTERNS: PatternChoice[] = [
  { id: 'pad', label: 'Pad' },
  { id: 'piano', label: 'Piano chords' },
  { id: 'pulse', label: 'Piano pulse' },
  { id: 'stabs', label: 'Stabs (off-beats)' },
  { id: 'arp', label: 'Arpeggio' },
  { id: 'off', label: 'Off' },
];
/** Guitar beyond strumming: picked patterns, a palm-muted chug, power chords. */
export const GUITAR_EXTRAS: PatternChoice[] = [
  { id: 'arp', label: 'Arpeggio (up and down)' },
  { id: 'travis', label: 'Fingerpicked (Travis)' },
  { id: 'muted', label: 'Palm-muted chug' },
  { id: 'power', label: 'Power chords' },
];
export const STRUM_PATTERNS: PatternChoice[] = [...PRESETS.map((p) => ({ id: p.id, label: p.label })), ...GUITAR_EXTRAS, { id: 'off', label: 'Off' }];
/** The riff lane's sound: its own instrument by default. */
export const RIFF_VOICES: PatternChoice[] = [
  { id: 'inst', label: 'its instrument' },
  { id: 'guitar', label: 'Guitar' },
  { id: 'bass', label: 'Bass' },
  { id: 'piano', label: 'Piano' },
  { id: 'off', label: 'Off' },
];
export const FILL_TYPES: { id: FillType; label: string }[] = [
  { id: 'auto', label: 'Down the toms' },
  { id: 'snare', label: 'Snare roll' },
  { id: 'build', label: 'Build (whole bar)' },
  { id: 'kick', label: 'Kick and snare pickup' },
  { id: 'toms', label: 'Toms only' },
  { id: 'none', label: 'No fill' },
];

export const PART_LABELS: Record<PartName, string> = {
  guitar: 'Guitar',
  bass: 'Bass',
  drums: 'Drums',
  perc: 'Percussion',
  keys: 'Keys',
  riff: 'Riff',
};

export function patternsFor(part: PartName): PatternChoice[] {
  return {
    guitar: STRUM_PATTERNS,
    bass: BASS_LINES,
    drums: DRUM_GROOVES,
    perc: PERC_PATTERNS,
    keys: KEYS_PATTERNS,
    riff: RIFF_VOICES,
  }[part];
}

export const patternLabel = (part: PartName, id: string) => patternsFor(part).find((p) => p.id === id)?.label ?? id;

/** What a part plays when nobody has picked: suited to the time signature and feel. */
export function defaultPattern(part: PartName, ts: TimeSig, feel: Feel): string {
  const compound = isCompound(ts);
  const three = ts.num === 3;
  const swung = feel !== 'straight';
  switch (part) {
    case 'guitar':
      return compound ? 'six8' : three ? 'waltz' : swung ? 'shuffle' : 'ddu';
    case 'drums':
      return compound ? 'six8' : three ? 'waltz' : swung ? 'shuffle' : 'rock';
    case 'bass':
      return 'rootfifth';
    case 'perc':
    case 'keys':
      return 'off';
    case 'riff':
      return 'inst';
  }
}

export const DEFAULT_VOLUME: Record<PartName, number> = {
  guitar: 0.8,
  bass: 0.75,
  drums: 0.7,
  perc: 0.55,
  keys: 0.5,
  riff: 0.8,
};

export function defaultJam(): JamSettings {
  return { count_in: 1, click: false, fills: true };
}

export function partSettings(jam: JamSettings | undefined, part: PartName): JamPart {
  return { vol: DEFAULT_VOLUME[part], ...(jam?.parts?.[part] ?? {}) };
}

// ---- energy ----

/** Where each kind of section usually sits, 1..5 (the last chorus goes to 5). */
export const KIND_ENERGY: Record<SectionKind, number> = {
  intro: 2,
  verse: 2,
  prechorus: 3,
  chorus: 4,
  bridge: 3,
  solo: 4,
  interlude: 2,
  outro: 2,
  tag: 3,
  other: 3,
};

export const ENERGY_LABELS = ['', 'Sparse', 'Laid back', 'Steady', 'Driving', 'Full'];

/**
 * What a part plays at an energy, from what it would play otherwise (`base`):
 * low energy thins things out (held roots, an arpeggio, a pad), high energy
 * fills them in (driving eighths, octaves, a tambourine, piano).
 */
export function energyPattern(part: PartName, e: number, base: string, ts: TimeSig): string {
  if (!e || base === 'off' && (part === 'guitar' || part === 'bass' || part === 'drums')) return base;
  const simple = ts.den === 4 && ts.num % 3 !== 0;
  switch (part) {
    case 'guitar':
      if (e <= 1) return 'arp';
      if (e >= 5 && simple && PRESETS.some((p) => p.id === base)) return 'eighths';
      return base;
    case 'bass':
      if (base === 'custom' || base === 'follow') return base;
      if (e <= 2) return 'root';
      if (e === 4) return simple ? 'eighths' : base;
      if (e >= 5) return simple ? 'octave' : 'eighths';
      return base;
    case 'perc':
      if (base !== 'off' || e <= 2) return base;
      return e === 3 ? 'shaker' : e === 4 ? 'tambourine' : 'shakertamb';
    case 'keys':
      if (base !== 'off') return e <= 1 ? 'pad' : base;
      return e <= 1 ? 'pad' : e === 4 ? 'piano' : e >= 5 ? 'pad' : base;
    default:
      return base;
  }
}

/** Drum density 1..5 from energy (3 = as written). */
const energyDensity = (e: number) => (e ? Math.max(1, Math.min(5, e)) : 3);

const JAM_KEY: Record<PartName, keyof SectionJam> = { guitar: 'strum', bass: 'bass', drums: 'drums', perc: 'perc', keys: 'keys', riff: 'riff' };

/**
 * The pattern a part plays in a bar: this time's own, else the section's,
 * else (bass, when the section has a bass riff) the riff, else the song's
 * moved by this time's energy, else the default.
 */
export function resolvePattern(part: PartName, bar: JamBar, jam: JamSettings | undefined, ts: TimeSig, feel: Feel): string {
  const key = JAM_KEY[part];
  const own = bar.item?.[key] ?? bar.over?.[key];
  if (typeof own === 'string' && own) return own;
  if (part === 'bass' && bar.riffs?.some((r) => r.inst === 'bass')) return 'custom';
  const base = jam?.parts?.[part]?.pattern || defaultPattern(part, ts, feel);
  return energyPattern(part, bar.energy ?? 0, base, ts);
}

/** Whether a part is left out of a bar (this time, or the section, says so). */
export const partMuted = (part: PartName, bar: JamBar) => !!(bar.item?.mute?.includes(part) || bar.over?.mute?.includes(part));

/** The drums' options in a bar: density, fill and crash, as this time, the section and the energy say. */
export function drumOptions(bar: JamBar, jam: JamSettings | undefined): { density: number; fill: FillType | null; crash: boolean } {
  const pick = <K extends keyof SectionJam>(k: K) => bar.item?.[k] ?? bar.over?.[k];
  const density = pick('density') || energyDensity(bar.energy);
  const fillsOn = (jam?.fills ?? true) && pick('fill') !== false;
  let fill: FillType | null = null;
  if (bar.last && fillsOn && !bar.hold && !bar.stop) {
    const t = pick('filltype') || (bar.energy === 1 ? 'none' : 'auto');
    fill = t === 'none' ? null : t;
  }
  const crash = pick('crash') ?? (bar.first && (bar.inst > 0 || bar.energy >= 5));
  return { density, fill, crash: bar.first && !!crash };
}

/** The loudness each part plays at: muted parts silent; when any part is soloed, only those. */
export function partGains(jam: JamSettings | undefined): Record<PartName, number> {
  const parts = PARTS.map((p) => [p, partSettings(jam, p)] as const);
  const solo = parts.some(([, s]) => s.solo);
  return Object.fromEntries(parts.map(([p, s]) => [p, (solo ? s.solo : !s.mute) ? Math.max(0, Math.min(1, s.vol)) : 0])) as Record<PartName, number>;
}

// ---- events ----

export type JamEvent =
  | { part: 'drums' | 'perc'; tick: number; hit: DrumHit['inst']; vel: number }
  | {
      part: 'guitar';
      tick: number;
      chord: string | null;
      sound: StrokeSound;
      /** Pick one note of the chord (0 = lowest), for picked patterns. */
      pick?: number;
      /** Ring for this many ticks (a picked note; a held chord). */
      ring?: number;
      power?: boolean;
    }
  | { part: 'bass'; tick: number; midi: number; dur: number; vel: number; dead?: boolean }
  | {
      part: 'keys';
      tick: number;
      chord: string;
      dur: number;
      vel: number;
      style: 'pad' | 'piano';
      /** One note of the chord (an arpeggio). */
      pick?: number;
    }
  | { part: 'click'; tick: number; kind: 'down' | 'beat' | 'sub' }
  | ({ part: 'riff'; voice: 'guitar' | 'bass' | 'piano'; lane: number } & PlayNote);

export interface BarContext {
  /** The song's time signature (each bar has its own: bar.ts wins). */
  ts: TimeSig;
  feel: Feel;
  jam?: JamSettings;
  click: boolean;
}

/**
 * Where an off-beat lands with a swing: the half-way point of a beat moves
 * later (to 2/3, a triplet, for a shuffle; a bit less for swing). Straight
 * time and compound time stay as they are.
 */
export function swingTick(tick: number, feel: Feel, ts: TimeSig): number {
  if (feel === 'straight' || isCompound(ts) || ts.den === 8) return tick;
  const s = feel === 'shuffle' ? 8 : 7.4;
  const cell = Math.floor(tick / TPC);
  const t = tick - cell * TPC;
  const moved = t <= 6 ? (t / 6) * s : s + ((t - 6) / 6) * (TPC - s);
  return cell * TPC + moved;
}

/** Everything a bar plays, in tick order (ticks from the bar's start). */
export function barEvents(bar: JamBar, c0: BarContext): JamEvent[] {
  const c: BarContext = { ...c0, ts: bar.ts ?? c0.ts };
  const ev: JamEvent[] = [];
  const pat = (p: PartName) => (partMuted(p, bar) ? 'off' : resolvePattern(p, bar, c.jam, c.ts, c.feel));
  if (bar.hold || bar.stop) return endBar(bar, c, pat);
  const drums = pat('drums');
  if (drums !== 'off') {
    const o = drumOptions(bar, c.jam);
    for (const h of drumBar(drums, bar.cells, c.ts, o))
      ev.push({
        part: 'drums',
        tick: swingTick(h.tick, c.feel, c.ts),
        hit: h.inst,
        vel: h.vel,
      });
  }
  const perc = pat('perc');
  if (perc !== 'off')
    for (const h of percBar(perc, bar.cells, c.ts))
      ev.push({
        part: 'perc',
        tick: swingTick(h.tick, c.feel, c.ts),
        hit: h.inst,
        vel: h.vel,
      });
  const strum = pat('guitar');
  if (strum !== 'off') ev.push(...guitarEvents(bar, strum, c));
  const bass = pat('bass');
  if (bass !== 'off') ev.push(...bassEvents(bar, bass, c));
  const keys = pat('keys');
  if (keys !== 'off') ev.push(...keysEvents(bar, keys, c));
  const riff = pat('riff');
  if (riff !== 'off') ev.push(...riffEvents(bar, riff));
  if (c.click) ev.push(...clickEvents(bar.cells, c.ts));
  return ev.sort((a, b) => a.tick - b.tick);
}

/** The riff lanes: guitar lanes on the riff part (its voice); bass lanes go to the bass part. */
function riffEvents(bar: JamBar, riff: string): JamEvent[] {
  const out: JamEvent[] = [];
  for (const r of bar.riffs ?? []) {
    if (r.inst === 'bass' && riff === 'inst') continue;
    const voice = riff === 'guitar' || riff === 'bass' || riff === 'piano' ? riff : r.inst === 'bass' ? 'bass' : 'guitar';
    // Played as written: no swing (the riff has its own feel).
    for (const n of r.notes) out.push({ part: 'riff', voice, lane: r.lane, ...n });
  }
  return out;
}

/**
 * The held last bar (everyone on the downbeat, ringing: a fermata) or the
 * stop (everyone on the downbeat, then silence).
 */
function endBar(bar: JamBar, c: BarContext, pat: (p: PartName) => string): JamEvent[] {
  const ev: JamEvent[] = [];
  const len = bar.cells * TPC;
  const ring = bar.hold ? len : Math.min(len, TPC / 2);
  const chord = bar.chords[0];
  if (pat('drums') !== 'off') {
    ev.push({ part: 'drums', tick: 0, hit: 'kick', vel: 0.95 });
    ev.push({ part: 'drums', tick: 0, hit: 'crash', vel: bar.hold ? 0.8 : 0.9 });
    if (bar.stop) ev.push({ part: 'drums', tick: 0, hit: 'snare', vel: 0.85 });
  }
  if (pat('guitar') !== 'off' && chord) {
    ev.push({ part: 'guitar', tick: 0, chord, sound: { ...strokeSound({ stroke: 'D', accent: true }) }, ring, power: pat('guitar') === 'power' });
    if (bar.stop) ev.push({ part: 'guitar', tick: ring, chord: null, sound: { ...strokeSound({ stroke: 'rest' }) } });
  }
  const b = chord ? bassNotes(chord) : null;
  if (pat('bass') !== 'off' && b) ev.push({ part: 'bass', tick: 0, midi: b.root, dur: ring - 1, vel: 0.95 });
  if (pat('keys') !== 'off' && chord) ev.push({ part: 'keys', tick: 0, chord, dur: ring, vel: 0.8, style: pat('keys') === 'pad' ? 'pad' : 'piano' });
  const riff = pat('riff');
  if (riff !== 'off')
    for (const e of riffEvents(bar, riff)) if (e.tick === 0 && e.part === 'riff') ev.push({ ...e, dur: Math.max(e.dur, ring) });
  if (c.click) ev.push(...clickEvents(bar.cells, c.ts));
  return ev.sort((a, b) => a.tick - b.tick);
}

/** Clicks for a bar: the downbeat, the counted beats, quiet subdivisions in compound time. */
export function clickEvents(cells: number, ts: TimeSig): JamEvent[] {
  const per = cellsPerBeat(ts);
  const out: JamEvent[] = [];
  for (let k = 0; k < cells; k++)
    out.push({
      part: 'click',
      tick: k * TPC,
      kind: k === 0 ? 'down' : k % per === 0 ? 'beat' : 'sub',
    });
  return out;
}

const chordAt = (bar: JamBar, tick: number) => bar.chords[Math.min(bar.cells - 1, Math.floor(tick / TPC))] ?? null;

function guitarEvents(bar: JamBar, id: string, c: BarContext): JamEvent[] {
  switch (id) {
    case 'arp':
    case 'travis':
      return pickedEvents(bar, id, c);
    case 'muted':
    case 'power':
      return powerEvents(bar, id, c);
  }
  return strumEvents(bar, id, c);
}

function strumEvents(bar: JamBar, id: string, c: BarContext): JamEvent[] {
  const found = PRESETS.find((p) => p.id === id);
  if (!found) return [];
  const pr = { ...found, triplet: !!found.triplet };
  const beats = parseCode(pr.code);
  const n = slotsPerBar(pr, c.ts);
  const per = slotsPerBeat(pr, c.ts);
  const step = TPC / per;
  const out: JamEvent[] = [];
  for (let k = 0; k < n; k++) {
    const b = beats[k % beats.length];
    const raw = k * step;
    if (raw >= bar.cells * TPC) break;
    const sound = strokeSound(b);
    // A chord change on a beat the pattern leaves silent still sounds: a guitarist moves and strums.
    const cell = Math.floor(raw / TPC);
    if (sound.silent && !sound.stop && raw === cell * TPC && bar.starts[cell] && cell > 0) {
      out.push({
        part: 'guitar',
        tick: raw,
        chord: chordAt(bar, raw),
        sound: { ...strokeSound({ stroke: 'D' }), level: 0.7 },
      });
      continue;
    }
    if (sound.silent && !sound.stop) continue;
    const tick = pr.triplet ? raw : swingTick(raw, c.feel, c.ts);
    out.push({ part: 'guitar', tick, chord: chordAt(bar, raw), sound });
  }
  return out;
}

/** The order an arpeggio picks a 6-note chord in, an eighth each (low → high → back). */
const ARP_ORDER = [0, 2, 3, 4, 5, 4, 3, 2];
/** Travis picking: the thumb alternates the bass (0, 1 → 0, 2), fingers on the off-beats. */
const TRAVIS = [
  [0, 4],
  [5, null],
  [1, 3],
  [4, null],
] as const;

/** Picked patterns: a note of the chord at a time, ringing. */
function pickedEvents(bar: JamBar, id: string, c: BarContext): JamEvent[] {
  const out: JamEvent[] = [];
  const compound = isCompound(c.ts) || c.ts.den === 8;
  const step = compound ? TPC : TPC / 2;
  const len = bar.cells * TPC;
  const soft = strokeSound({ stroke: 'D' });
  let k = 0;
  for (let t = 0; t < len; t += step, k++) {
    const chord = chordAt(bar, t);
    if (!chord) continue;
    const tick = swingTick(t, c.feel, c.ts);
    if (id === 'arp') {
      out.push({ part: 'guitar', tick, chord, sound: { ...soft, level: k % 4 === 0 ? 0.75 : 0.55 }, pick: ARP_ORDER[k % ARP_ORDER.length], ring: step * 4 });
    } else {
      const [thumb, finger] = TRAVIS[k % TRAVIS.length];
      out.push({ part: 'guitar', tick, chord, sound: { ...soft, level: 0.7 }, pick: thumb, ring: step * 2 });
      if (finger !== null) out.push({ part: 'guitar', tick, chord, sound: { ...soft, level: 0.5 }, pick: finger, ring: step * 2 });
    }
  }
  return out;
}

/** Power chords in eighths (accents on the beat), or the same palm-muted (a chug). */
function powerEvents(bar: JamBar, id: string, c: BarContext): JamEvent[] {
  const out: JamEvent[] = [];
  const compound = isCompound(c.ts) || c.ts.den === 8;
  const step = compound ? TPC : TPC / 2;
  const len = bar.cells * TPC;
  for (let t = 0, k = 0; t < len; t += step, k++) {
    const chord = chordAt(bar, t);
    if (!chord) continue;
    const onBeat = t % (TPC * cellsPerBeat(c.ts)) === 0;
    const sound = id === 'muted' ? { ...strokeSound({ stroke: 'pm', accent: onBeat }) } : { ...strokeSound({ stroke: 'D', accent: onBeat }) };
    out.push({ part: 'guitar', tick: swingTick(t, c.feel, c.ts), chord, sound, power: true, ring: id === 'muted' ? undefined : step });
  }
  return out;
}

const mod12 = (n: number) => ((n % 12) + 12) % 12;

/** A chord's bass note (E1–D♯2) and its third and fifth above, as MIDI. */
export function bassNotes(chord: string): { root: number; third: number; fifth: number } | null {
  const m = /^([A-G](?:#|b)?)([^/]*)(?:\/([A-G](?:#|b)?))?$/.exec(chord);
  if (!m) return null;
  const pcOf: Record<string, number> = {
    C: 0,
    D: 2,
    E: 4,
    F: 5,
    G: 7,
    A: 9,
    B: 11,
  };
  const pc = (s: string) => mod12(pcOf[s[0]] + (s[1] === '#' ? 1 : s[1] === 'b' ? -1 : 0));
  const note = m[3] ?? m[1];
  const root = 28 + mod12(pc(note) - 4);
  const suffix = m[2];
  const minor = /^m(?!aj)|^min|^dim|^°/.test(suffix);
  const fifth = /dim|°|b5|m7b5/.test(suffix) ? 6 : /aug|\+|#5/.test(suffix) ? 8 : 7;
  return { root, third: root + (minor ? 3 : 4), fifth: root + fifth };
}

/** A power chord for a chord name (root, fifth, octave; root on the low strings, E2–D#3). */
export function powerChord(chord: string): number[] {
  const b = bassNotes(chord.replace(/\/.*$/, ''));
  if (!b) return [];
  const r = b.root + 12;
  return [r, r + 7, r + 12];
}

/** Into the bass's range (E1 up to the D on the G string's fifth fret, MIDI 28–50). */
const bassRange = (m: number) => {
  while (m > 50) m -= 12;
  while (m < 28) m += 12;
  return m;
};

function bassEvents(bar: JamBar, id: string, c: BarContext): JamEvent[] {
  const out: JamEvent[] = [];
  const n = bar.cells;
  const compound = isCompound(c.ts);
  if (id === 'custom') {
    const lanes = bar.riffs?.filter((r) => r.inst === 'bass') ?? [];
    if (lanes.length) {
      // The bass riff, as written (no swing, its own feel).
      for (const r of lanes) for (const x of r.notes) out.push({ part: 'bass', tick: x.tick, midi: x.midi, dur: x.dur, vel: x.vel, dead: x.dead });
      return out;
    }
    id = 'root';
  }
  if (id === 'follow') {
    const guitar = bar.riffs?.filter((r) => r.inst === 'guitar').flatMap((r) => r.notes) ?? [];
    if (guitar.length) {
      // The lowest note at each start, down in the bass's range.
      const byTick = new Map<number, (typeof guitar)[number]>();
      for (const x of guitar) {
        const have = byTick.get(x.tick);
        if (!have || x.midi < have.midi) byTick.set(x.tick, x);
      }
      for (const x of [...byTick.values()].sort((a, b) => a.tick - b.tick)) out.push({ part: 'bass', tick: x.tick, midi: bassRange(x.midi), dur: x.dur, vel: Math.min(1, x.vel + 0.1) });
      return out;
    }
    id = 'rootfifth';
  }
  // Where each chord starts and how long it lasts in the bar.
  const spans: { from: number; to: number; chord: string }[] = [];
  for (let k = 0; k < n; k++) {
    const ch = bar.chords[k];
    if (!ch) continue;
    if (bar.starts[k] || !spans.length || spans[spans.length - 1].chord !== ch) spans.push({ from: k, to: k + 1, chord: ch });
    else spans[spans.length - 1].to = k + 1;
  }
  const note = (tick: number, midi: number, dur: number, vel: number) =>
    out.push({
      part: 'bass',
      tick: swingTick(tick, c.feel, c.ts),
      midi,
      dur,
      vel,
    });
  for (const [si, s] of spans.entries()) {
    const b = bassNotes(s.chord);
    if (!b) continue;
    const len = s.to - s.from;
    const next = spans[si + 1]?.chord ?? bar.next;
    switch (id) {
      case 'root':
        note(s.from * TPC, b.root, len * TPC - 1, 0.9);
        break;
      case 'eighths': {
        const step = compound ? TPC : TPC / 2;
        for (let t = s.from * TPC; t < s.to * TPC; t += step) note(t, b.root, step * 0.8, t % (TPC * cellsPerBeat(c.ts)) === 0 ? 0.9 : 0.7);
        break;
      }
      case 'octave': {
        const step = compound ? TPC : TPC / 2;
        let j = 0;
        for (let t = s.from * TPC; t < s.to * TPC; t += step, j++) note(t, j % 2 ? b.root + 12 : b.root, step * 0.7, j % 2 ? 0.7 : 0.9);
        break;
      }
      case 'walk': {
        const nb = next ? bassNotes(next) : null;
        const per = cellsPerBeat(c.ts);
        const beats: number[] = [];
        for (let k = s.from; k < s.to; k += per) beats.push(k);
        beats.forEach((k, j) => {
          let m = j === 0 ? b.root : j === beats.length - 1 && nb ? nb.root + (nb.root > b.root ? -1 : 1) : [b.root, b.third, b.fifth, b.root + 12][j % 4];
          if (j === 1 && beats.length === 2 && nb) m = nb.root + (nb.root > b.root ? -1 : 1);
          note(k * TPC, m, per * TPC * 0.9, j === 0 ? 0.9 : 0.75);
        });
        break;
      }
      default: {
        // Root and fifth: the root where the chord starts, the fifth half-way through when it lasts.
        const half = compound ? 3 : Math.ceil(len / 2);
        note(s.from * TPC, b.root, Math.min(len, half) * TPC - 1, 0.9);
        if (len >= 2) {
          const k = s.from + half;
          if (k < s.to) note(k * TPC, b.fifth > 39 ? b.fifth - 12 : b.fifth, (s.to - k) * TPC - 1, 0.75);
        }
      }
    }
  }
  return out;
}

function keysEvents(bar: JamBar, id: string, c: BarContext): JamEvent[] {
  const out: JamEvent[] = [];
  const compound = isCompound(c.ts) || c.ts.den === 8;
  if (id === 'stabs' || id === 'arp') {
    const step = compound ? TPC : TPC / 2;
    let j = 0;
    for (let t = 0; t < bar.cells * TPC; t += step, j++) {
      const ch = chordAt(bar, t);
      if (!ch) continue;
      const tick = swingTick(t, c.feel, c.ts);
      if (id === 'stabs') {
        if (j % 2 === 1) out.push({ part: 'keys', tick, chord: ch, dur: step * 0.45, vel: 0.65, style: 'piano' });
      } else out.push({ part: 'keys', tick, chord: ch, dur: step * 1.8, vel: j % 4 === 0 ? 0.7 : 0.55, style: 'piano', pick: [0, 1, 2, 3, 2, 1][j % 6] });
    }
    return out;
  }
  for (let k = 0; k < bar.cells; k++) {
    const ch = bar.chords[k];
    if (!ch) continue;
    if (id === 'pulse') {
      out.push({
        part: 'keys',
        tick: k * TPC,
        chord: ch,
        dur: TPC * 0.5,
        vel: k === 0 ? 0.8 : 0.6,
        style: 'piano',
      });
      continue;
    }
    if (!bar.starts[k]) continue;
    let end = k + 1;
    while (end < bar.cells && !bar.starts[end] && bar.chords[end] === ch) end++;
    out.push({
      part: 'keys',
      tick: k * TPC,
      chord: ch,
      dur: (end - k) * TPC,
      vel: 0.7,
      style: id === 'pad' ? 'pad' : 'piano',
    });
  }
  return out;
}

/** Seconds a run of bars lasts, at one tempo (without the arrangement's changes: use tempoMapOf). */
export function barsSeconds(bars: number, cells: number, bpm: number, ts: TimeSig): number {
  return bars * cells * cellSeconds(bpm, ts);
}
