// The setlist builder's music: what key and capo each song is played with in
// a set, how one song leads into the next, how long the set runs, and the
// one-tap key helpers. Pure functions (tested in setbuilder.test.ts).
//
// Who decides the key and capo, most important first:
//   1. the setlist entry (set by the setlist's editors, the same for everyone),
//   2. the person's own setting for the song (user_song_prefs),
//   3. the sheet (no transpose; the capo the tab is written for).
// The sounding key is the sheet's key moved by the transpose (and the tab's
// own capo); the shapes are the sounding key moved down by the capo, so a
// pianist and a capo'd guitarist agree on what it sounds in.

import type { EntryInput, SetlistEntry, Song } from './api';
import { rankCapos, type CapoOption } from './capo';
import { estimateKey, keyName, keyRelation, parseKey, relationTone, shiftKey, type ChordCount, type Key, type KeyRelation } from './keys';
import { chooseAccidentals, isStandardTuning, transposeChord } from './music';
import { tempoSeconds, validBpm } from './tempo';

/** The parts of a song the builder reads (a setlist's songs come without text). */
export type PlanSong = Pick<
  Song,
  'id' | 'title' | 'artist' | 'key' | 'capo' | 'tuning' | 'tuning_name' | 'bpm' | 'time_signature' | 'duration_sec'
> &
  Partial<Pick<Song, 'transpose' | 'my_capo'>>;

export type Source = 'set' | 'mine' | 'sheet';

export interface Resolved {
  transpose: number;
  transposeFrom: Source;
  capo: number;
  capoFrom: Source;
  /** The sheet's key (as written, i.e. the shapes of the tab), or a guess from its chords. */
  baseKey: string | null;
  keyGuessed: boolean;
  /** The key it sounds in, and the key of the shapes played under the capo. */
  sounding: Key | null;
  soundingName: string;
  shapesName: string;
  tuning: string;
  standardTuning: boolean;
  bpm: number | null;
  timeSignature: string;
  seconds: number;
  /** The length is a guess (from the tempo and the number of lines, or a default). */
  estimated: boolean;
}

/** The plain entry for a song (everyone uses their own settings). */
export const plainEntry = (songId: number): EntryInput => ({ song_id: songId, transpose: null, capo: null, notes: '', set_break: null });

export const toInput = (e: EntryInput): EntryInput => ({
  song_id: e.song_id,
  transpose: e.transpose,
  capo: e.capo,
  notes: e.notes,
  set_break: e.set_break,
});

export function chordCounts(e: SetlistEntry | undefined): ChordCount[] {
  const names = e?.chords ?? [];
  return names.map((name, i) => ({ name, count: e?.chord_counts?.[i] ?? 1 }));
}

/** The tuning as a short label: "Standard", "Drop D", "D A D G B E"… */
export function tuningLabel(tuning: string, name = ''): string {
  if (isStandardTuning(tuning)) return 'Standard';
  if (name.trim()) return name.trim();
  return tuning.trim();
}

/** Same tuning? Standard spellings all count as one. */
export function sameTuning(a: string, b: string): boolean {
  const norm = (t: string) => (isStandardTuning(t) ? '' : t.trim().toUpperCase().replace(/\s+/g, ''));
  return norm(a) === norm(b);
}

export const DEFAULT_SONG_SECONDS = 210;

/**
 * How long a song runs: its recorded length when known, else its lines at its
 * tempo (two bars a line, like the reader's tempo scroll), else its lines at
 * 100 BPM, else three and a half minutes.
 */
export function estimateSeconds(song: Pick<PlanSong, 'bpm' | 'time_signature' | 'duration_sec'>, lines = 0): { seconds: number; estimated: boolean } {
  if (song.duration_sec && song.duration_sec > 0) return { seconds: song.duration_sec, estimated: false };
  if (lines > 0) {
    const bpm = validBpm(song.bpm) ? song.bpm : 100;
    const s = tempoSeconds(lines, bpm, song.time_signature || '4/4');
    return { seconds: Math.round(Math.max(60, Math.min(900, s))), estimated: true };
  }
  return { seconds: DEFAULT_SONG_SECONDS, estimated: true };
}

/** Resolve one song's place in the set (see the precedence at the top). */
export function resolveEntry(song: PlanSong, entry?: SetlistEntry | EntryInput): Resolved {
  const transposeFrom: Source = entry?.transpose != null ? 'set' : song.transpose ? 'mine' : 'sheet';
  const transpose = entry?.transpose ?? song.transpose ?? 0;
  const capoFrom: Source = entry?.capo != null ? 'set' : song.my_capo != null ? 'mine' : 'sheet';
  const capo = entry?.capo ?? song.my_capo ?? song.capo ?? 0;
  const full = entry as SetlistEntry | undefined;
  const guessed = song.key ? null : estimateKey(chordCounts(full), full?.last_chord);
  const baseKey = song.key || guessed;
  const base = parseKey(baseKey);
  const sounding = base ? shiftKey(base, transpose + (song.capo || 0)) : null;
  const shapes = sounding ? shiftKey(sounding, -capo) : null;
  const len = estimateSeconds(song, full?.lines ?? 0);
  return {
    transpose,
    transposeFrom,
    capo,
    capoFrom,
    baseKey: baseKey || null,
    keyGuessed: !song.key && !!guessed,
    sounding,
    soundingName: sounding ? keyName(sounding) : '',
    shapesName: shapes ? keyName(shapes) : '',
    tuning: tuningLabel(song.tuning, song.tuning_name),
    standardTuning: isStandardTuning(song.tuning),
    bpm: validBpm(song.bpm) ? song.bpm : null,
    timeSignature: song.time_signature || '',
    seconds: len.seconds,
    estimated: len.estimated,
  };
}

/** "Sounds A · Capo 2 · G shapes", or "Sounds A · No capo". */
export function keyLine(r: Pick<Resolved, 'soundingName' | 'shapesName' | 'capo'>): string {
  if (!r.soundingName) return r.capo ? `Capo ${r.capo}` : '';
  return r.capo ? `Sounds ${r.soundingName} · Capo ${r.capo} · ${r.shapesName} shapes` : `Sounds ${r.soundingName} · No capo`;
}

/** The sheet's key, as it sounds (the tab's own capo included). */
export function originalSounding(song: PlanSong, entry?: SetlistEntry): string {
  const r = resolveEntry({ ...song, transpose: 0, my_capo: null }, entry ? { ...entry, transpose: null, capo: null } : undefined);
  return r.soundingName;
}

/** Shapes played at each capo, keeping the sounding key (for rankCapos). */
export function shapesAt(song: PlanSong, entry: SetlistEntry | undefined, transpose: number): (capo: number) => string[] {
  const chords = entry?.chords ?? [];
  const base = song.key || estimateKey(chordCounts(entry), entry?.last_chord);
  return (capo: number) => {
    const shift = transpose + (song.capo || 0) - capo;
    const acc = chooseAccidentals(base, shift, chords, 'auto');
    return [...new Set(chords.map((c) => transposeChord(c, shift, acc)))];
  };
}

/** Capo positions from easiest to hardest for a key (guitar in standard tuning only). */
export function capoOptions(song: PlanSong, entry: SetlistEntry | undefined, transpose: number, maxCapo = 7): CapoOption[] {
  if (!isStandardTuning(song.tuning) || !entry?.chords?.length) return [];
  return rankCapos(shapesAt(song, entry, transpose), maxCapo);
}

/** Normalise a transpose to the range a set key can take (−11..11), the short way round. */
export function wrapTranspose(t: number): number {
  const m = ((t % 12) + 12) % 12;
  return m > 6 ? m - 12 : m;
}

/**
 * The transpose that makes a song sound in the previous song's key (or its
 * relative major/minor when the songs differ in mode). Null without keys.
 */
export function matchTranspose(song: PlanSong, entry: SetlistEntry | undefined, prev: Key | null): number | null {
  if (!prev) return null;
  const r = resolveEntry({ ...song, transpose: 0, my_capo: null }, entry ? { ...entry, transpose: 0, capo: 0 } : undefined);
  if (!r.sounding) return null;
  const target = r.sounding.minor === prev.minor ? prev.pc : r.sounding.minor ? (prev.pc + 9) % 12 : (prev.pc + 3) % 12;
  return wrapTranspose(target - r.sounding.pc);
}

// ---- Between two songs ----

export interface Transition {
  relation: KeyRelation;
  tone: 'good' | 'ok' | 'far' | 'none';
  capoFrom: number;
  capoTo: number;
  capoChange: boolean;
  /** Moving the capo three frets or more. */
  bigCapoMove: boolean;
  bpmDelta: number | null;
  retune: { from: string; to: string } | null;
}

export function transition(a: Resolved, b: Resolved, aTuning: string, bTuning: string): Transition {
  const relation = keyRelation(a.sounding, b.sounding);
  const retune = sameTuning(aTuning, bTuning) ? null : { from: a.tuning, to: b.tuning };
  return {
    relation,
    tone: relationTone(relation),
    capoFrom: a.capo,
    capoTo: b.capo,
    capoChange: a.capo !== b.capo,
    bigCapoMove: Math.abs(a.capo - b.capo) >= 3,
    bpmDelta: a.bpm != null && b.bpm != null ? Math.round(b.bpm - a.bpm) : null,
    retune,
  };
}

/** The bits of a transition worth saying, short: ["Capo 2 → 0", "Retune: Drop D", "+30 BPM"]. */
export function transitionNotes(t: Transition): string[] {
  const out: string[] = [];
  if (t.retune) out.push(`Retune: ${t.retune.to}`);
  if (t.capoChange) out.push(`Capo ${t.capoFrom} → ${t.capoTo}`);
  if (t.bpmDelta != null && Math.abs(t.bpmDelta) >= 15) out.push(`${t.bpmDelta > 0 ? '+' : '−'}${Math.abs(t.bpmDelta)} BPM`);
  return out;
}

/** "Next: Creep · capo 0 → 3 · retune Drop D" for stage mode's last page. */
export function nextHint(title: string, t: Transition | null, next: Resolved): string {
  const bits = [`Next: ${title}`];
  if (next.soundingName) bits.push(next.soundingName);
  if (t?.capoChange) bits.push(`capo ${t.capoFrom} → ${t.capoTo}`);
  else if (next.capo) bits.push(`capo ${next.capo}`);
  if (t?.retune) bits.push(`retune ${t.retune.to}`);
  return bits.join(' · ');
}

// ---- Sets and the summary ----

export interface SetPart {
  label: string;
  start: number;
  /** One past the last song. */
  end: number;
  seconds: number;
}

/** Split a set at its breaks. Unnamed sets are "Set 1", "Set 2"… */
export function splitSets(entries: Pick<EntryInput, 'set_break'>[], seconds: number[] = []): SetPart[] {
  const parts: SetPart[] = [];
  entries.forEach((e, i) => {
    if (i === 0 || e.set_break != null) {
      parts.push({ label: e.set_break?.trim() || '', start: i, end: i + 1, seconds: 0 });
    } else parts[parts.length - 1].end = i + 1;
    parts[parts.length - 1].seconds += seconds[i] ?? 0;
  });
  parts.forEach((p, i) => (p.label ||= `Set ${i + 1}`));
  return parts;
}

export interface Summary {
  count: number;
  seconds: number;
  /** Songs whose length is a guess. */
  estimated: number;
  keys: string[];
  capoChanges: number;
  tuningChanges: number;
  avgBpm: number | null;
  sets: SetPart[];
  /** Seconds over (+) or under (−) the target, when there is one. */
  overBy: number | null;
}

export function summarize(songs: PlanSong[], resolved: Resolved[], entries: Pick<EntryInput, 'set_break'>[], targetSec?: number | null): Summary {
  const secs = resolved.map((r) => r.seconds);
  const total = secs.reduce((a, b) => a + b, 0);
  const keys: string[] = [];
  for (const r of resolved) if (r.soundingName && !keys.includes(r.soundingName)) keys.push(r.soundingName);
  let capoChanges = 0;
  let tuningChanges = 0;
  for (let i = 1; i < resolved.length; i++) {
    if (resolved[i].capo !== resolved[i - 1].capo) capoChanges++;
    if (!sameTuning(songs[i].tuning, songs[i - 1].tuning)) tuningChanges++;
  }
  const bpms = resolved.map((r) => r.bpm).filter((b): b is number => b != null);
  return {
    count: songs.length,
    seconds: total,
    estimated: resolved.filter((r) => r.estimated).length,
    keys,
    capoChanges,
    tuningChanges,
    avgBpm: bpms.length ? Math.round(bpms.reduce((a, b) => a + b, 0) / bpms.length) : null,
    sets: splitSets(entries, secs),
    overBy: targetSec ? total - targetSec : null,
  };
}

/** "1 h 05 min", "47 min", "3:20". */
export function fmtLength(sec: number): string {
  const s = Math.round(sec);
  if (s < 600) return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  const m = Math.round(s / 60);
  return m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min` : `${m} min`;
}

// ---- Whole-set key helpers ----

/** Every song up or down n semitones (from what each plays in now). */
export function transposeAll(entries: EntryInput[], resolved: Resolved[], n: number): EntryInput[] {
  return entries.map((e, i) => ({ ...e, transpose: wrapTranspose(resolved[i].transpose + n) }));
}

/**
 * Easiest guitar shapes: for each song, the capo with the easiest shapes
 * (rankCapos), keeping its key; or, with `wiggle`, also moving its key up to
 * that many semitones when a capo-friendly key is close by (each semitone
 * moved counts like a barre chord, so the key only moves for a real gain).
 */
export function easiestShapes(songs: PlanSong[], entries: SetlistEntry[], resolved: Resolved[], wiggle = 0): EntryInput[] {
  return entries.map((e, i) => {
    const s = songs[i];
    let best: { t: number; capo: number; cost: number } | null = null;
    for (let d = -wiggle; d <= wiggle; d++) {
      const t = resolved[i].transpose + d;
      const opts = capoOptions(s, e, t);
      if (!opts.length) continue;
      const cost = opts[0].cost + Math.abs(d) * 4 * Math.max(1, opts[0].shapes.length / 4);
      if (!best || cost < best.cost - 1e-9) best = { t, capo: opts[0].capo, cost };
    }
    if (!best) return toInput(e);
    return { ...toInput(e), transpose: best.t === resolved[i].transpose ? e.transpose : wrapTranspose(best.t), capo: best.capo };
  });
}
