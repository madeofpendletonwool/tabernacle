// Pure helpers for the score view (Guitar Pro, MusicXML, alphaTex files,
// drawn and played by alphaTab): which tracks to show, the layout for the
// screen, the A–B loop by tapping bars, tempo, and alphaTab's colours from
// the app's theme. The component (ScoreReader.svelte) does the rest.

import type { ScoreInstrument, ScoreTrack } from '../api';

// ---- Tracks ----

/** The icon for a track (Icon.svelte names). */
export function trackIcon(t: Pick<ScoreTrack, 'instrument' | 'percussion'>): string {
  if (t.percussion) return 'drums';
  const map: Record<ScoreInstrument, string> = {
    guitar: 'guitar',
    bass: 'bass',
    ukulele: 'ukulele',
    drums: 'drums',
    keys: 'keys',
    vocals: 'mic',
    other: 'music',
  };
  return map[t.instrument] ?? 'music';
}

/**
 * What a track is, when the server's list doesn't match the file alphaTab
 * read: by its name first ("Bass", "Uke", "Vocals"), then General MIDI.
 */
export function instrumentOf(name: string, program: number, percussion: boolean): ScoreInstrument {
  if (percussion) return 'drums';
  const n = name.toLowerCase();
  if (/\b(uke|ukulele)\b/.test(n)) return 'ukulele';
  if (/\bbass\b/.test(n)) return 'bass';
  if (/\b(drum|drums|perc|kit)\b/.test(n)) return 'drums';
  if (/\b(vox|vocals?|voice|singer|lead vocal)\b/.test(n)) return 'vocals';
  if (/\b(piano|keys|keyboard|organ|synth)\b/.test(n)) return 'keys';
  if (/\bguitar|gtr\b/.test(n)) return 'guitar';
  if (program >= 24 && program <= 31) return 'guitar';
  if (program >= 32 && program <= 39) return 'bass';
  if (program <= 7 || (program >= 16 && program <= 23)) return 'keys';
  if (program >= 52 && program <= 54) return 'vocals';
  if (program === 105) return 'guitar'; // banjo
  return 'other';
}

/** A short line under a track's name: "6 strings · Drop D · capo 2". */
export function trackDetail(t: ScoreTrack): string {
  if (t.percussion) return 'Drum kit';
  const out: string[] = [];
  if (t.strings) out.push(`${t.strings} strings`);
  const tn = tuningName(t.tuning ?? []);
  if (tn) out.push(tn);
  if (t.capo) out.push(`capo ${t.capo}`);
  return out.join(' · ');
}

const NOTE = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const KNOWN: Record<string, string> = {
  '64 59 55 50 45 40': 'Standard',
  '64 59 55 50 45 38': 'Drop D',
  '63 58 54 49 44 39': 'Eb standard',
  '62 57 53 48 43 38': 'D standard',
  '62 59 55 50 45 38': 'Double drop D',
  '62 57 55 50 45 38': 'DADGAD',
  '62 59 55 50 43 38': 'Open G',
  '64 59 56 52 47 40': 'Open E',
  '62 57 54 50 45 38': 'Open D',
  '43 38 33 28': 'Standard',
  '43 38 33 26': 'Drop D',
  '43 38 33 28 23': 'Standard (5)',
  '69 64 60 67': 'Standard',
};

/** A tuning's common name, or its notes low to high ("D A D G B E"); '' for none. */
export function tuningName(pitches: number[]): string {
  if (!pitches.length) return '';
  const known = KNOWN[pitches.join(' ')];
  if (known) return known;
  return [...pitches]
    .reverse()
    .map((p) => NOTE[((p % 12) + 12) % 12])
    .join(' ');
}

/** The track to show first: the first guitar, else the first pitched one, else the first. */
export function mainTrack(tracks: Pick<ScoreTrack, 'instrument' | 'percussion'>[]): number {
  const g = tracks.findIndex((t) => !t.percussion && t.instrument === 'guitar');
  if (g >= 0) return g;
  const p = tracks.findIndex((t) => !t.percussion && t.instrument !== 'vocals');
  return p >= 0 ? p : 0;
}

/**
 * The tracks to open with: the ones this person picked last time (if they
 * still exist), else the main track. On a phone, one track only.
 */
export function initialTracks(count: number, saved: number[] | null | undefined, main: number, phone: boolean): number[] {
  const ok = (saved ?? []).filter((i, k, a) => Number.isInteger(i) && i >= 0 && i < count && a.indexOf(i) === k);
  const pick = ok.length ? ok.sort((a, b) => a - b) : [Math.min(Math.max(main, 0), Math.max(count - 1, 0))];
  return phone ? pick.slice(0, 1) : pick;
}

/**
 * Picking a track. One at a time: that track. Several (multi-track): add
 * or remove it, never leaving none.
 */
export function pickTrack(current: number[], i: number, multi: boolean): number[] {
  if (!multi) return [i];
  if (current.includes(i)) return current.length > 1 ? current.filter((x) => x !== i) : current;
  return [...current, i].sort((a, b) => a - b);
}

const TRACKS_KEY = 'tbn.score.tracks';

/** Where a person's track choice for a song is kept (per user, per song). */
export const tracksKey = (user: number, song: number) => `${TRACKS_KEY}.u${user}.s${song}`;

export function loadTracks(store: Pick<Storage, 'getItem'>, user: number, song: number): number[] | null {
  try {
    const v = JSON.parse(store.getItem(tracksKey(user, song)) || 'null');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'number') : null;
  } catch {
    return null;
  }
}

export function saveTracks(store: Pick<Storage, 'setItem'>, user: number, song: number, tracks: number[]) {
  try {
    store.setItem(tracksKey(user, song), JSON.stringify(tracks));
  } catch {}
}

// ---- Layout ----

export type Stave = 'tab' | 'score' | 'both';
export type Flow = 'page' | 'horizontal';

export interface ScoreLayout {
  stave: Stave;
  /** alphaTab's scale: 1 = its default size. */
  zoom: number;
  flow: Flow;
}

export const PHONE_MAX = 600;
export const ZOOMS = [0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.35, 1.5, 1.75, 2];

/** Defaults for a screen this wide: a phone gets tab only, bigger, wrapped to the page. */
export function defaultLayout(width: number): ScoreLayout {
  if (width <= PHONE_MAX) return { stave: 'tab', zoom: 1.2, flow: 'page' };
  if (width <= 900) return { stave: 'both', zoom: 0.9, flow: 'page' };
  return { stave: 'both', zoom: 1, flow: 'page' };
}

/** The saved layout over the defaults for this width (a bad saved value falls back). */
export function layoutFor(width: number, saved: Partial<ScoreLayout> | null | undefined): ScoreLayout {
  const d = defaultLayout(width);
  const s = saved ?? {};
  return {
    stave: s.stave === 'tab' || s.stave === 'score' || s.stave === 'both' ? s.stave : d.stave,
    zoom: typeof s.zoom === 'number' && s.zoom >= ZOOMS[0] && s.zoom <= ZOOMS[ZOOMS.length - 1] ? s.zoom : d.zoom,
    flow: s.flow === 'page' || s.flow === 'horizontal' ? s.flow : d.flow,
  };
}

/** One zoom step in or out. */
export function stepZoom(z: number, dir: 1 | -1): number {
  const i = ZOOMS.findIndex((x) => x >= z - 0.001);
  const at = i < 0 ? ZOOMS.length - 1 : i;
  const exact = Math.abs(ZOOMS[at] - z) < 0.001;
  const next = dir > 0 ? (exact ? at + 1 : at) : at - 1;
  return ZOOMS[Math.min(Math.max(next, 0), ZOOMS.length - 1)];
}

/** Layouts are kept per device class (phone or not), so a phone's choice doesn't follow to a desktop. */
export const layoutKey = (user: number, phone: boolean) => `tbn.score.layout.u${user}.${phone ? 'phone' : 'wide'}`;

/** alphaTab's StaveProfile number for a stave choice (Default 0, ScoreTab 1, Score 2, Tab 3). */
export const staveProfile = (s: Stave) => (s === 'both' ? 1 : s === 'score' ? 2 : 3);
/** alphaTab's LayoutMode number (Page 0, Horizontal 1). */
export const layoutMode = (f: Flow) => (f === 'horizontal' ? 1 : 0);

// ---- Playback ----

export const SPEED_MIN = 0.5;
export const SPEED_MAX = 1.25;

export function clampSpeed(v: number): number {
  if (!Number.isFinite(v)) return 1;
  return Math.round(Math.min(SPEED_MAX, Math.max(SPEED_MIN, v)) * 100) / 100;
}

export function stepSpeed(v: number, dir: 1 | -1): number {
  return clampSpeed(Math.round((v + dir * 0.05) * 20) / 20);
}

export const speedLabel = (v: number) => `${Math.round(v * 100)}%`;

/** The A–B loop, by bar index; b >= a. */
export interface BarLoop {
  a: number | null;
  b: number | null;
}

/**
 * Tapping bars while the loop is being set: the first tap is A, the second
 * B (either order), a third starts again from that bar. Tapping the only
 * bar again makes a one-bar loop.
 */
export function tapBar(l: BarLoop, bar: number): BarLoop {
  if (l.a === null || l.b !== null) return { a: bar, b: null };
  return { a: Math.min(l.a, bar), b: Math.max(l.a, bar) };
}

export const loopSet = (l: BarLoop): l is { a: number; b: number } => l.a !== null && l.b !== null;

export function loopLabel(l: BarLoop): string {
  if (l.a === null) return 'Tap the first bar';
  if (l.b === null) return `Bar ${l.a + 1} → tap the last bar`;
  return l.a === l.b ? `Bar ${l.a + 1}` : `Bars ${l.a + 1}–${l.b + 1}`;
}

/** Transpose for the score: −12…+12 semitones. */
export const clampTranspose = (v: number) => Math.max(-12, Math.min(12, Math.round(v) || 0));

/** "1:05" for a time in ms. */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// ---- Theme ----

/** alphaTab colours from the app's theme variables (read from the page). */
export function scoreColors(css: (name: string) => string): Record<string, string> {
  const v = (n: string, f: string) => css(n).trim() || f;
  const text = v('--text', '#e6e8eb');
  const muted = v('--muted', '#8a919b');
  const line = v('--line-strong', '#3a4049');
  return {
    mainGlyphColor: text,
    secondaryGlyphColor: muted,
    scoreInfoColor: text,
    staffLineColor: line,
    barSeparatorColor: line,
    barNumberColor: v('--accent', '#ec8a4c'),
  };
}

// ---- Files ----

/** The file name to save the original as. */
export function downloadName(title: string, artist: string, original: string): string {
  const ext = (original.match(/\.[a-z0-9]{1,9}$/i)?.[0] ?? '.gp').toLowerCase();
  const base = [artist, title].filter((x) => x.trim()).join(' - ') || 'score';
  return base.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim() + ext;
}
