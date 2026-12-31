// The songwriter's notebook: what a draft is (see drafts.go for the server
// side, which checks the same shape strictly: no fields beyond these).

import type { Access, Person } from '../api';
import type { SongFacts } from './album/types';

export type SectionKind = 'intro' | 'verse' | 'prechorus' | 'chorus' | 'bridge' | 'solo' | 'interlude' | 'outro' | 'tag' | 'other';

export const SECTION_KINDS: {
  id: SectionKind;
  label: string;
  letter: string;
}[] = [
  { id: 'intro', label: 'Intro', letter: 'I' },
  { id: 'verse', label: 'Verse', letter: 'V' },
  { id: 'prechorus', label: 'Pre-Chorus', letter: 'P' },
  { id: 'chorus', label: 'Chorus', letter: 'C' },
  { id: 'bridge', label: 'Bridge', letter: 'B' },
  { id: 'solo', label: 'Solo', letter: 'S' },
  { id: 'interlude', label: 'Interlude', letter: 'N' },
  { id: 'outro', label: 'Outro', letter: 'O' },
  { id: 'tag', label: 'Tag', letter: 'T' },
  { id: 'other', label: 'Section', letter: 'X' },
];

/** A colour for each kind of section (the structure strip, section headers). */
export const KIND_COLORS: Record<SectionKind, string> = {
  intro: '#7c8cd9',
  verse: '#4fa3c7',
  prechorus: '#4fb889',
  chorus: '#ec8a4c',
  bridge: '#b07cd9',
  solo: '#d4a93c',
  interlude: '#5fb3ad',
  outro: '#8a919b',
  tag: '#c97a9c',
  other: '#8a919b',
};

export const kindLabel = (k: SectionKind) => SECTION_KINDS.find((x) => x.id === k)?.label ?? 'Section';
export const kindLetter = (k: SectionKind) => SECTION_KINDS.find((x) => x.id === k)?.letter ?? 'X';

/** A chord over the character at `at` (0-based; at or past the end = after the words). */
export interface LyricChord {
  at: number;
  chord: string;
}

export interface LyricLine {
  text: string;
  chords: LyricChord[];
}

/**
 * Changes to the backing jam for one section, or (in the arrangement) one
 * time it's played ('' or absent = the song's).
 */
export interface SectionJam {
  drums?: string;
  strum?: string;
  bass?: string;
  perc?: string;
  keys?: string;
  /** The riff part's voice. */
  riff?: string;
  fill?: boolean;
  /** The drums' fill at the end: auto (down the toms), snare, toms, build (a whole bar), kick, none. */
  filltype?: FillType;
  /** A crash on the first downbeat (default: when a new section starts). */
  crash?: boolean;
  /** How busy the drums are, 1..5 (3 = as written). */
  density?: number;
  /** Parts left out here. */
  mute?: PartName[];
}

export type FillType = 'auto' | 'snare' | 'toms' | 'build' | 'kick' | 'none';

/** A riff note's techniques, as tab writes them. */
export type Tech = 'h' | 'p' | '/' | '\\' | 'b' | 'r' | '~' | 'x' | 'pm' | '<>';
export const TECHS: { id: Tech; label: string; key: string }[] = [
  { id: 'h', label: 'Hammer-on', key: 'h' },
  { id: 'p', label: 'Pull-off', key: 'p' },
  { id: '/', label: 'Slide up', key: '/' },
  { id: '\\', label: 'Slide down', key: '\\' },
  { id: 'b', label: 'Bend', key: 'b' },
  { id: 'r', label: 'Release', key: 'r' },
  { id: '~', label: 'Vibrato', key: '~' },
  { id: 'x', label: 'Dead note', key: 'x' },
  { id: 'pm', label: 'Palm mute', key: 'm' },
  { id: '<>', label: 'Harmonic', key: '<' },
];

/**
 * A note of a riff: when (ticks from the riff's first downbeat, 12 to a
 * grid cell, as the jam counts), how long, which pitch (as it sounds),
 * how hard (1..127), and where it's played: string (1 = the highest) and
 * fret (counted from the capo). Both or neither.
 */
export interface RiffNote {
  start: number;
  dur: number;
  midi: number;
  vel: number;
  string?: number;
  fret?: number;
  /** Carries on the note before it on this string (no new attack). */
  tie?: boolean;
  tech?: Tech[];
  /** Half steps, for a bend or release (default a whole step: 2). */
  bend?: number;
}

/**
 * A riff lane: notes heard (Listen) or written, with the instrument and
 * grid they're in. Rests are the gaps between notes.
 */
export interface Riff {
  /** "Lead", "Bass line" (optional). */
  name?: string;
  inst: 'guitar' | 'bass';
  /** Open strings, lowest first (MIDI). */
  tuning: number[];
  capo: number;
  /** The grid the ticks count in: cells a bar and the cell's note value (the time signature it was made in). */
  cells: number;
  den: number;
  /** Length in bars (it loops over a longer section). */
  bars: number;
  notes: RiffNote[];
}

export interface Section {
  /** Short, stable, unique in the draft (recordings point at it). */
  id: string;
  name: string;
  kind: SectionKind;
  /** chords[bar][beat]: the chord that starts on that beat; '' = the one before rings on. */
  chords: string[][];
  lyrics: LyricLine[];
  /** Played this many times in a row. */
  repeat: number;
  /** Plays another section's chords and words (the chorus again). */
  of?: string;
  notes?: string;
  jam?: SectionJam;
  /** Riff lanes (tab), from Listen or written: a lead line, a bass line… */
  riffs?: Riff[];
}

/**
 * One time a section is played, in the arrangement: what's different that
 * time. Tempo and time signature hold from there on.
 */
export interface ArrangeItem {
  id: string;
  /** The section played. */
  section: string;
  /** Tells it apart ("last" → "Chorus (last)"). */
  label?: string;
  /** Times in a row (absent: the section's own). */
  repeat?: number;
  /** Semitones, this time only. */
  transpose?: number;
  /** BPM from here on. */
  tempo?: number;
  /** Over the last `bars` bars, the tempo moves evenly to `to` (and stays). */
  ramp?: { to: number; bars: number };
  /** Time signature from here on. */
  ts?: string;
  /** 1..5: what the parts play follows it. */
  energy?: number;
  jam?: SectionJam;
  /** The last bar's first chord is held (a fermata: the bar lasts twice as long). */
  hold?: boolean;
  /** The band hits the last bar's downbeat and stops. */
  stop?: boolean;
  /** The ending starts here (a marker). */
  coda?: boolean;
}

export type PartName = 'guitar' | 'bass' | 'drums' | 'perc' | 'keys' | 'riff';
export const PARTS: PartName[] = ['guitar', 'bass', 'drums', 'perc', 'keys', 'riff'];

export interface JamPart {
  pattern?: string;
  vol: number;
  mute?: boolean;
  solo?: boolean;
}

export interface JamSettings {
  parts?: Partial<Record<PartName, JamPart>>;
  count_in: number;
  click: boolean;
  fills: boolean;
}

export interface DraftStructure {
  v: 2;
  sections: Section[];
  /** The song as played (absent: the sections in order, each once). */
  arrangement?: ArrangeItem[];
  jam?: JamSettings;
  /** The word bank: words and phrases kept for later (not in the song's text). */
  words?: string[];
  /** Recorded audio tracks (up to 8), and the master strip. */
  tracks?: Track[];
  mix?: MixSettings;
  /** What the last rough mix set, to know what's been changed by hand since. */
  rough?: RoughMark;
}

// ---- audio tracks (tracks.go checks the same shape) ----

export type TrackKind = 'vocal' | 'acoustic' | 'electric' | 'bass' | 'keys' | 'drums' | 'other';

export interface Track {
  id: string;
  name: string;
  kind: TrackKind;
  color?: string;
  /** The fader, 0..1.5 (1 = as recorded), and pan -1..1. */
  vol: number;
  pan: number;
  mute?: boolean;
  solo?: boolean;
  /**
   * This song doesn't need the part (a template's track nobody will record
   * on). Only says something while nothing's heard on the track; recording
   * on it takes it off.
   */
  unused?: boolean;
  fx?: TrackFX;
  regions: Region[];
}

/**
 * A piece of recorded audio on the timeline. It starts at a musical
 * position: an arrangement item, a bar within it, a tick and `ms` on top, so
 * it moves with its section; from there it plays `dur` seconds of the picked
 * take, never stretched. `at` is the second of each take heard at the
 * region's start: the takes stay lined up whatever is trimmed or split.
 */
export interface Region {
  id: string;
  item: string;
  bar: number;
  tick: number;
  ms?: number;
  dur: number;
  takes: RegionTake[];
  pick: number;
  /** dB. */
  gain?: number;
  fade_in?: number;
  fade_out?: number;
  /** Pieces cut from one region (their takes are compared as one). */
  group?: string;
  mute?: boolean;
}

export interface RegionTake {
  /** The take's uid (it may still be on its way to the server). */
  take: string;
  at: number;
}

/** Effects: absent = off, with defaults (studio/fx.ts). */
export interface TrackFX {
  eq?: { on: boolean; low: number; mid: number; high: number; freq: number; cut: number };
  comp?: { on: boolean; thresh: number; ratio: number; makeup: number };
  amp?: { on: boolean; model: AmpModel; drive: number; bass: number; mid: number; treble: number; level: number; cab: boolean };
  delay?: { on: boolean; note: '16' | '8' | '8d' | '4'; fb: number; mix: number };
  reverb?: { on: boolean; kind: 'room' | 'hall'; mix: number };
}
export type AmpModel = 'clean' | 'crunch' | 'lead' | 'bass';

export interface MixSettings {
  vol: number;
  limiter: boolean;
}

/** What a rough mix set (studio/roughmix.ts): only what it set, by track and jam part; `fx` stands for the effects. */
export interface RoughMark {
  tracks?: Record<string, { vol?: number; pan?: number; fx?: string }>;
  jam?: Partial<Record<PartName, number>>;
  mix?: MixSettings;
}

/** Where and how a take was recorded (takes.go TakeRec). */
export interface TakeRec {
  track?: string;
  item?: string;
  bar?: number;
  tick?: number;
  ms?: number;
  /** Seconds into the audio of what sat at that position, and for how long. */
  at?: number;
  dur?: number;
  /** Seconds a pass, for a loop recording. */
  loop?: number;
  latency_ms?: number;
  latency?: 'measured' | 'reported' | 'manual';
  /** [seconds into the audio, BPM] where the tempo changes. */
  tempo?: [number, number][];
}

/** A recording on the server. */
export interface Take {
  id: number;
  uid: string;
  kind: 'take' | 'mix';
  name: string;
  mime: string;
  size: number;
  duration_ms: number;
  sample_rate: number;
  channels: number;
  bits: number;
  rec: TakeRec;
  /** When it reached the server. */
  created_at: string;
  /** When it was played, as the device that recorded it had it (older takes: not known). */
  recorded_at?: string;
  /** In the trash since. */
  deleted_at?: string;
  /** Who recorded it (null: their account is gone). */
  by: Person | null;
  url: string;
  has_peaks: boolean;
  can_delete: boolean;
  /** A mixdown's: a code for what it was made from (album/print.ts); absent: not known. */
  print?: string;
}

export interface TakeUpload {
  id?: number;
  offset: number;
  take?: Take;
}

export type Feel = 'straight' | 'swing' | 'shuffle';
/** How far along a song is, set by hand; '': worked out from what's in it (album/stage.ts). */
export type Stage = '' | 'idea' | 'written' | 'arranged' | 'tracked' | 'mixed' | 'done';

/** Who may change a song. */
export const canEdit = (a: Access) => a === 'owner' || a === 'edit';

export interface Clip {
  id: number;
  song_id: number | null;
  idea_id: number | null;
  section_id: string;
  name: string;
  mime: string;
  size: number;
  duration_ms: number;
  created_at: string;
  recorded_at?: string;
  owner: Person;
  url: string;
  mine: boolean;
}

export interface Draft {
  id: number;
  title: string;
  artist: string;
  key: string;
  capo: number;
  bpm: number | null;
  time_signature: string;
  feel: Feel;
  stage: Stage;
  /** Still private in the notebook (not promoted to a song). */
  draft: boolean;
  structure: DraftStructure;
  rev: number;
  created_at: string;
  updated_at: string;
  updated_by: Person | null;
  access: Access;
  owner: Person;
  share_count: number;
  clips: Clip[];
  /** Recordings on the audio tracks, and the attached mixdown (absent on copies kept offline from before). */
  takes?: Take[];
  mix?: Take | null;
}

/** What the editor edits (and what undo/redo and revisions hold). */
export type DraftFields = Pick<Draft, 'title' | 'artist' | 'key' | 'capo' | 'bpm' | 'time_signature' | 'feel' | 'stage' | 'structure'>;

export interface DraftSummary {
  id: number;
  title: string;
  artist: string;
  key: string;
  bpm: number | null;
  time_signature: string;
  feel: Feel;
  stage: Stage;
  draft: boolean;
  updated_at: string;
  created_at: string;
  preview: string[];
  strip: string;
  bars: number;
  lines: number;
  clips: number;
  shared: boolean;
  owner: Person;
  mine: boolean;
  access: Access;
  /** What's in it (absent on copies kept offline from before). */
  facts?: SongFacts;
  /** What others did since this person last looked (absent: nothing). */
  news?: DraftNews;
}

export interface Idea {
  id: number;
  kind: 'text' | 'progression' | 'audio';
  title: string;
  body: string;
  key: string;
  created_at: string;
  updated_at: string;
  clips: Clip[];
}

export interface ClipUsage {
  bytes: number;
  quota: number;
  count: number;
}

export interface Notebook {
  drafts: DraftSummary[];
  shared: DraftSummary[];
  ideas: Idea[];
  usage: ClipUsage;
}

/** An entry in a draft's history (id 0: the song as it is now). */
export interface DraftRevision {
  id: number;
  rev: number;
  reason: 'now' | 'created' | 'auto' | 'named' | 'conflict' | 'before-restore' | 'restore' | 'promoted';
  /** Given by someone: kept for good. */
  name: string;
  saved_at: string;
  saved_by: Person | null;
  title: string;
  key: string;
  sections: number;
  bars: number;
  preview: string;
  /** Who made it from the entry before, and what they changed. */
  authors: Person[];
  changes: string[];
}

export interface RevisionDetail extends DraftRevision {
  fields: DraftFields;
  /** What putting it back would change. */
  back: string[];
  /** Recordings it played that are gone for good. */
  missing_takes: number;
}

export interface SaveResult {
  draft: Draft;
}

// ---- writing together (collab.go) ----

/** Where a comment sits: bars bar..to (from 0, `to` included) of a time through a section. */
export interface Pin {
  item: string;
  section?: string;
  bar: number;
  to: number;
  track?: string;
  line?: number;
  /** The line's words, to find it again. */
  text?: string;
  /** In words, for when the place is gone. */
  where?: string;
}

export interface DraftComment {
  id: number;
  uid: string;
  parent: number | null;
  n: number;
  /** null: their account is gone. */
  by: Person | null;
  body: string;
  pin: Pin | null;
  /** A request for a part: the kind of track, and who's asked. */
  ask?: TrackKind;
  for?: Person;
  created_at: string;
  edited_at?: string;
  deleted?: boolean;
  resolved_at?: string;
  resolved_by?: Person;
  can_edit: boolean;
  can_delete: boolean;
}

export interface CommentInput {
  uid?: string;
  parent?: number;
  body?: string;
  pin?: Pin;
  ask?: TrackKind;
  for?: number;
  resolved?: boolean;
}

/** What goes with a take that's a suggested part. */
export interface PartInput {
  track: Track;
  note: string;
  ask?: number;
}

/** A part somebody recorded for the song, waiting for an answer (or answered). */
export interface DraftPart {
  id: number;
  n: number;
  by: Person | null;
  track: Track;
  note: string;
  ask: number | null;
  status: 'new' | 'added' | 'declined';
  reply: string;
  decided_n: number;
  decided_by: Person | null;
  decided_at?: string;
  created_at: string;
  mine: boolean;
  /** null: deleted since. */
  take: Take | null;
}

export interface DraftLive {
  rev: number;
  /** Counts comments and parts coming and going. */
  n: number;
  access: Access;
  shared: boolean;
  /** Others with it open. */
  here: Person[];
}

export interface DraftCollab extends DraftLive {
  comments: DraftComment[];
  parts: DraftPart[];
  /** Who could record a part. */
  people: Person[];
  seen_n: number;
  seen_rev: number;
  seen_at: string;
  since: { by: Person[]; changes: string[] }[];
}

export interface DraftNews {
  fresh?: boolean;
  comments?: number;
  parts?: number;
  answers?: number;
  changed?: boolean;
}

export interface BandIdea {
  id: number;
  title: string;
  owner: Person;
  updated_at: string;
  news?: DraftNews;
}

/** A new section id, unlike those taken. */
export function newSectionId(taken: Iterable<string>): string {
  const have = new Set(taken);
  for (;;) {
    const id = Math.random().toString(36).slice(2, 8);
    if (!have.has(id)) return id;
  }
}

export function emptyStructure(): DraftStructure {
  return { v: 2, sections: [] };
}

export const STRUCTURE_V = 2;

/** A section as v1 stored it: one riff lane. */
type SectionV1 = Omit<Section, 'riffs'> & { riff?: Riff; riffs?: Riff[] };

/**
 * A structure as stored by any version, as v2 (drafts.go migrates the same
 * way): v1's single riff lane goes into riffs. Nothing else changes.
 */
export function migrateStructure(st: { v?: number; sections?: SectionV1[] } & Partial<Omit<DraftStructure, 'v' | 'sections'>>): DraftStructure {
  if (st && st.v === STRUCTURE_V) return st as DraftStructure;
  const sections = (st?.sections ?? []).map((s): Section => {
    const { riff, ...rest } = s;
    return riff ? { ...rest, riffs: [riff, ...(rest.riffs ?? [])] } : (rest as Section);
  });
  return { ...(st as object), v: STRUCTURE_V, sections } as DraftStructure;
}

/** A section's riff lanes. */
export const riffsOf = (s: Section): Riff[] => s.riffs ?? [];

/** The section whose chords and words a section plays (itself, or the one it repeats). */
export function sourceOf(st: DraftStructure, s: Section): Section {
  if (!s.of) return s;
  return st.sections.find((x) => x.id === s.of && !x.of) ?? s;
}
