// The whole arrangement as tracks of notes, bar by bar: what the exports
// (MIDI, Guitar Pro 7, MusicXML) write. Made from the jam's own plan (the
// timeline over the arrangement and each bar's events), so the files play
// what the jam plays: the guitar part as strummed or picked, the bass line
// (or the section's bass riff, as tabbed), drums and percussion, keys, and
// each riff lane as tabbed (techniques kept). Plus, per bar: the time
// signature, the tempo (from the tempo map), the section markers, the chord
// changes and the words (each lyric line gets its share of the section's
// bars, its words spread over it, as the lyric tools' Fit does).

import { lookupChord } from '../../chorddb';
import { chordMidi } from '../../audio/voicing';
import { fingerRiff, fitRange, type Fretboard } from '../../listen/fingering';
import type { TimeSig } from '../../strum';
import { itemLabel } from '../arrange/arrangement';
import type { TempoMap } from '../arrange/tempo';
import { played, riffPlace } from '../content';
import { barEvents, partGains, partMuted, powerChord, resolvePattern, tempoMapOf, timeline, TPC, type JamBar, type JamEvent } from '../jam/plan';
import type { DrumInst } from '../jam/grooves';
import { migrateStructure, type DraftStructure, type Feel, type JamSettings, type PartName, type Riff, type RiffNote } from '../types';

export interface ExportSource {
  title: string;
  artist?: string;
  capo: number;
  bpm: number;
  timeSig: string;
  feel: Feel;
  structure: DraftStructure;
}

/** A note in a bar: ticks from the bar's start (12 a cell), velocity 1..127, where it's played (tab tracks). */
export interface XNote extends RiffNote {}

export interface XBar {
  i: number;
  ts: TimeSig;
  cells: number;
  ticks: number;
  bpm0: number;
  bpm1: number;
  stretch: number;
  /** "Chorus (last) ×2" where a time through starts. */
  marker: string | null;
  coda: boolean;
  /** The held bar (a fermata on its first beat). */
  hold: boolean;
  chords: { tick: number; name: string }[];
  lyrics: { tick: number; text: string }[];
}

export type XKind = 'guitar' | 'bass' | 'drums' | 'keys' | 'riff';

export interface XTrack {
  key: string;
  name: string;
  kind: XKind;
  /** General MIDI program (0-based) and channel (9: drums). */
  program: number;
  channel: number;
  /** Written as tab (string and fret on every note). */
  tab: boolean;
  tuning: number[];
  capo: number;
  bars: XNote[][];
}

export interface XSong {
  title: string;
  artist: string;
  bpm: number;
  bars: XBar[];
  tracks: XTrack[];
  map: TempoMap;
}

export const GUITAR_TUNING = [40, 45, 50, 55, 59, 64];
export const BASS_TUNING = [28, 33, 38, 43];

/** General MIDI drum notes (channel 10) for the kit's sounds. */
export const GM_DRUMS: Record<DrumInst, number> = {
  kick: 36,
  snare: 38,
  rim: 37,
  hat: 42,
  hatOpen: 46,
  ride: 51,
  crash: 49,
  tomHi: 50,
  tomMid: 47,
  tomLo: 43,
  shaker: 70,
  tambourine: 54,
  clap: 39,
  cowbell: 56,
};

const vel127 = (v: number) => Math.max(1, Math.min(127, Math.round(v <= 1 ? v * 127 : v)));

/** Library shapes for fingering strummed chords (when the chord library is loaded). */
const shapesOf = (chord: string) => (lookupChord(chord, 'guitar')?.shapes ?? []).map((s) => ({ frets: s.frets, baseFret: s.baseFret }));

function guitarNotes(bar: JamBar, ev: JamEvent[], capo: number): XNote[] {
  const g = ev.filter((e): e is Extract<JamEvent, { part: 'guitar' }> => e.part === 'guitar');
  const len = bar.cells * TPC;
  const out: XNote[] = [];
  g.forEach((e, k) => {
    if (!e.chord || e.sound.silent || e.sound.stop) return;
    const start = Math.round(e.tick);
    const next = Math.round(g.slice(k + 1).find((x) => x.pick === undefined || e.pick !== undefined)?.tick ?? len);
    const all = e.power ? powerChord(e.chord).map((m) => m + capo) : chordMidi(e.chord, 'guitar', { capo }).notes;
    const notes = e.pick !== undefined ? (all.length ? [all[Math.min(all.length - 1, e.pick)]] : []) : all;
    let dur = e.ring !== undefined ? Math.min(Math.round(e.ring), len - start) : next - start;
    if (e.sound.muted || e.sound.palm) dur = Math.min(dur, 3);
    for (const midi of notes) out.push({ start, dur: Math.max(1, dur), midi, vel: vel127(e.sound.level * 0.9 + 0.1), ...(e.sound.palm ? { tech: ['pm'] } : e.sound.muted ? { tech: ['x'] } : {}) });
  });
  // No guitar part here: the chords, held, so the score still says them.
  if (!out.length)
    for (let k = 0; k < bar.cells; k++) {
      const c = bar.chords[k];
      if (!c || !bar.starts[k]) continue;
      let end = k + 1;
      while (end < bar.cells && !bar.starts[end]) end++;
      for (const midi of chordMidi(c, 'guitar', { capo }).notes) out.push({ start: k * TPC, dur: (end - k) * TPC, midi, vel: 70 });
    }
  return finger(out, { tuning: GUITAR_TUNING, capo, maxFret: 22 }, (t) => bar.chords[Math.min(bar.cells - 1, Math.floor(t / TPC))] ?? null);
}

/** Strings and frets for notes without them (strums: the library's shapes where they fit). */
function finger(notes: XNote[], fb: Fretboard, chordAt?: (tick: number) => string | null): XNote[] {
  if (!notes.length) return notes;
  return fingerRiff(fitRange(notes, fb), fb, { chordAt, shapes: chordAt ? shapesOf : undefined, together: 3 }).sort((a, b) => a.start - b.start || b.midi - a.midi);
}

/** Notes from a riff, placed on a track's strings (its own place when the tunings agree). */
function onTrack(notes: RiffNote[], from: Riff, track: { tuning: number[]; capo: number }): XNote[] {
  const same = from.tuning.join() === track.tuning.join() && from.capo === track.capo;
  const r: Riff = { ...from, tuning: track.tuning, capo: track.capo, notes };
  return notes
    .map((n) => {
      if (same && n.string !== undefined) return n;
      const p = riffPlace(r, { ...n, string: undefined, fret: undefined });
      return p ? { ...n, string: p.string, fret: p.fret } : null;
    })
    .filter((n): n is XNote => n !== null);
}

/** The words of each time through, as (bar, tick) pieces: lines share the section's first pass, words spread along each. */
function placeLyrics(st: DraftStructure, tl: JamBar[], bars: XBar[]) {
  const ps = played(st);
  const firstPass = new Map<number, JamBar[]>();
  for (const b of tl) if (b.rep === 0) firstPass.set(b.inst, [...(firstPass.get(b.inst) ?? []), b]);
  for (const [inst, pass] of firstPass) {
    const p = ps[inst];
    if (!p) continue;
    const lines = p.src.lyrics.map((l) => l.text.trim()).filter(Boolean);
    if (!lines.length) continue;
    const cells: { bar: number; tick: number }[] = [];
    for (const b of pass) for (let k = 0; k < b.cells; k++) cells.push({ bar: b.i, tick: k * TPC });
    const n = cells.length;
    lines.forEach((line, li) => {
      const a = Math.floor((li * n) / lines.length);
      const z = Math.max(a + 1, Math.floor(((li + 1) * n) / lines.length));
      const words = line.split(/\s+/);
      const at = new Map<number, string[]>();
      words.forEach((w, wi) => {
        const c = a + Math.floor((wi * (z - a)) / words.length);
        at.set(c, [...(at.get(c) ?? []), w]);
      });
      for (const [c, ws] of at) {
        const cell = cells[Math.min(n - 1, c)];
        bars[cell.bar].lyrics.push({ tick: cell.tick, text: ws.join(' ') });
      }
    });
  }
}

export interface BuildOptions {
  /** Leave out parts (mixer mutes are left out anyway). */
  without?: XKind[];
}

/** The arrangement as tracks and bars, ready to write. */
export function buildExport(src: ExportSource, o: BuildOptions = {}): XSong {
  const st = migrateStructure(src.structure);
  const jam: JamSettings | undefined = st.jam;
  const tl = timeline(st, src.timeSig, src.bpm);
  const map = tempoMapOf(tl);
  const gains = partGains(jam);
  const ps = played(st);
  const on = (p: PartName) => gains[p] > 0;
  const bars: XBar[] = tl.map((b) => {
    const p = ps[b.inst];
    const chords: XBar['chords'] = [];
    for (let k = 0; k < b.cells; k++) if (b.starts[k] && b.chords[k]) chords.push({ tick: k * TPC, name: b.chords[k]! });
    return {
      i: b.i,
      ts: b.ts,
      cells: b.cells,
      ticks: b.cells * TPC,
      bpm0: b.bpm0,
      bpm1: b.bpm1,
      stretch: b.stretch,
      marker: b.first && b.rep === 0 && p ? (p.item.coda ? 'Coda: ' : '') + itemLabel(p.sec, p.item, p.repeat) : null,
      coda: b.first && !!p?.item.coda,
      hold: b.hold,
      chords,
      lyrics: [],
    };
  });
  placeLyrics(st, tl, bars);
  const empty = () => tl.map(() => [] as XNote[]);
  const guitar: XTrack = { key: 'guitar', name: 'Guitar', kind: 'guitar', program: 25, channel: 0, tab: true, tuning: GUITAR_TUNING, capo: src.capo, bars: empty() };
  const firstBassRiff = tl.flatMap((b) => b.riffs).find((r) => r.inst === 'bass')?.riff;
  const bass: XTrack = { key: 'bass', name: 'Bass', kind: 'bass', program: 33, channel: 1, tab: true, tuning: firstBassRiff?.tuning ?? BASS_TUNING, capo: 0, bars: empty() };
  const keys: XTrack = { key: 'keys', name: 'Keys', kind: 'keys', program: 0, channel: 2, tab: false, tuning: [], capo: 0, bars: empty() };
  const drums: XTrack = { key: 'drums', name: 'Drums', kind: 'drums', program: 0, channel: 9, tab: false, tuning: [], capo: 0, bars: empty() };
  const riffTracks = new Map<string, XTrack>();
  const ctx = { ts: tl[0]?.ts ?? { num: 4, den: 4 }, feel: src.feel, jam, click: false };
  for (const b of tl) {
    const ev = barEvents(b, ctx);
    if (on('guitar')) guitar.bars[b.i] = guitarNotes(b, ev, src.capo);
    // The bass: the section's bass riff as tabbed, else the line played.
    const bassRiffs = b.riffs.filter((r) => r.inst === 'bass');
    if (on('bass') && !partMuted('bass', b)) {
      if (resolvePattern('bass', b, jam, b.ts, src.feel) === 'custom' && bassRiffs.length) bass.bars[b.i] = bassRiffs.flatMap((r) => onTrack(r.raw, r.riff, bass));
      else
        bass.bars[b.i] = finger(
          ev.flatMap((e) => (e.part === 'bass' ? [{ start: Math.round(e.tick), dur: Math.max(1, Math.round(e.dur)), midi: e.midi + src.capo, vel: vel127(e.vel), ...(e.dead ? { tech: ['x' as const] } : {}) }] : [])),
          { tuning: bass.tuning, capo: 0, maxFret: 20 },
        );
    }
    if (on('keys'))
      keys.bars[b.i] = ev.flatMap((e) => {
        if (e.part !== 'keys') return [];
        const ns = chordMidi(e.chord, 'piano', { capo: src.capo }).notes;
        const pick = e.pick !== undefined && ns.length ? [ns[e.pick % ns.length]] : ns;
        return pick.map((midi) => ({ start: Math.round(e.tick), dur: Math.max(1, Math.round(e.dur)), midi, vel: vel127(e.vel) }));
      });
    drums.bars[b.i] = ev.flatMap((e) => ((e.part === 'drums' && on('drums')) || (e.part === 'perc' && on('perc')) ? [{ start: Math.round(e.tick), dur: 3, midi: GM_DRUMS[e.hit], vel: vel127(e.vel) }] : []));
    // Riff lanes, each its own track (by name and instrument); bass lanes are the bass part's.
    if (on('riff') && resolvePattern('riff', b, jam, b.ts, src.feel) !== 'off' && !partMuted('riff', b))
      for (const r of b.riffs) {
        if (r.inst === 'bass') continue;
        const key = `${r.inst}:${r.name}:${r.riff.tuning.join('.')}:${r.riff.capo}`;
        let t = riffTracks.get(key);
        if (!t) {
          const n = riffTracks.size;
          t = { key, name: r.name || (n ? `Riff ${n + 1}` : 'Riff'), kind: 'riff', program: 27, channel: n + 3 >= 9 ? n + 4 : n + 3, tab: true, tuning: r.riff.tuning, capo: r.riff.capo, bars: empty() };
          riffTracks.set(key, t);
        }
        t.bars[b.i] = [...t.bars[b.i], ...r.raw.filter((n) => n.string !== undefined || riffPlace(r.riff, n))];
      }
  }
  const has = (t: XTrack) => t.bars.some((b) => b.length);
  const skip = new Set(o.without ?? []);
  const tracks = [guitar, ...riffTracks.values(), bass, keys, drums].filter((t) => !skip.has(t.kind) && (t === guitar || has(t)));
  return { title: src.title || 'Untitled', artist: src.artist ?? '', bpm: tl[0]?.bpm0 ?? src.bpm, bars, tracks, map };
}

/** A filename-safe title. */
export const fileTitle = (s: string) => s.replace(/[\\/:*?"<>|]+/g, '').trim() || 'song';
