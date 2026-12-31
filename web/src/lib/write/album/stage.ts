// How far along a song is, and what it's missing, from what's in it
// (SongFacts): pure, so whatever plans the work can use it too.
//
// A song has one stage. Set by hand it's what the person says; otherwise
// it's suggested from the contents. "Done" is never suggested: that's for
// the person to say.

import type { Stage } from '../types';
import type { AlbumTrack, SongFacts } from './types';

export type RealStage = Exclude<Stage, ''>;

export const STAGES: { id: RealStage; label: string }[] = [
  { id: 'idea', label: 'Idea' },
  { id: 'written', label: 'Written' },
  { id: 'arranged', label: 'Arranged' },
  { id: 'tracked', label: 'Tracked' },
  { id: 'mixed', label: 'Mixed' },
  { id: 'done', label: 'Done' },
];
export const stageLabel = (s: RealStage) => STAGES.find((x) => x.id === s)!.label;
export const stageRank = (s: RealStage) => STAGES.findIndex((x) => x.id === s);

const heard = (f: SongFacts) => f.tracks.filter((t) => t.regions > 0);
/** Tracks still to be recorded: not those the song doesn't need. */
export const empty = (f: SongFacts) => f.tracks.filter((t) => !t.regions && !t.unused);
/** The words are sung, or (a vocal track marked as not needed) aren't going to be. */
const sung = (f: SongFacts) => !f.lines || f.tracks.some((t) => t.kind === 'vocal' && (t.regions > 0 || t.unused));

/**
 * Every track it needs has something on it, and the words are sung. One
 * recording on its own may be a scratch take, unless the other tracks were
 * said not to be needed.
 */
const recorded = (f: SongFacts) => heard(f).length + (f.tracks.some((t) => t.unused) ? 1 : 0) > 1 && heard(f).length > 0 && !empty(f).length && sung(f);

/**
 * Why a song's mixdown isn't what it plays any more: it's been recorded on
 * since, or the mix has changed ('' = it's current, or there is none). What
 * it was made from decides (print.ts). One that doesn't say is current when
 * it's newer than the last take in the song (by when both reached the server).
 */
export function staleMix(f: SongFacts): '' | 'recorded' | 'changed' {
  if (!f.mix || f.mixed === 'same') return '';
  const last = f.last || f.takes[f.takes.length - 1];
  if (last && Date.parse(f.mix) < Date.parse(last)) return 'recorded';
  return f.mixed === 'changed' ? 'changed' : '';
}
export const STALE_MIX = { recorded: 'Recorded on since the last mixdown', changed: 'The mix has changed since the last mixdown' } as const;

export function suggestStage(f: SongFacts): RealStage {
  // (No words at all, and all recorded: an instrumental.)
  if (recorded(f) && (!f.lines || !f.no_words.length)) return f.mix && !staleMix(f) ? 'mixed' : 'tracked';
  if (f.sections > 1 && !f.no_chords.length && f.lines && !f.no_words.length) return f.arranged ? 'arranged' : 'written';
  return 'idea';
}

export interface Missing {
  /** For code that plans the work. */
  code: 'sections' | 'chords' | 'words' | 'key' | 'tempo' | 'arrangement' | 'takes' | 'mixdown' | 'old-mixdown';
  /** The stage it's holding back. */
  stage: RealStage;
  /** In a few plain words: "no bass take". */
  text: string;
}

const list = (l: string[]) => (l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} or ${l[l.length - 1]}`);

/** Everything a song hasn't got yet, in the order it's usually done. */
export function missing(f: SongFacts, song: { key: string; bpm: number | null }): Missing[] {
  const out: Missing[] = [];
  const add = (code: Missing['code'], stage: RealStage, text: string) => out.push({ code, stage, text });
  if (!f.sections) add('sections', 'written', 'nothing written yet');
  else {
    if (f.sections === 1) add('sections', 'written', 'only one section');
    const c = f.no_chords.length;
    if (c) add('chords', 'written', c === 1 ? `no chords in ${f.no_chords[0]}` : `${c} sections without chords`);
    const w = f.no_words.length;
    if (!f.lines) add('words', 'written', 'no words yet');
    else if (w) add('words', 'written', w === 1 ? `no words in ${f.no_words[0]}` : `${w} sections without words`);
  }
  if (!song.key) add('key', 'written', 'no key');
  if (!song.bpm) add('tempo', 'written', 'no tempo');
  if (!f.arranged) add('arrangement', 'arranged', 'not arranged');
  if (!heard(f).length) add('takes', 'tracked', 'nothing recorded');
  else {
    const names = empty(f).map((t) => (t.name || t.kind).toLowerCase());
    if (f.lines && !f.tracks.some((t) => t.kind === 'vocal')) names.push('vocal');
    if (names.length) add('takes', 'tracked', names.length > 3 ? `${names.length} tracks without a take` : `no ${list(names)} take`);
    if (!f.mix) add('mixdown', 'mixed', f.rough ? 'a rough mix, but no mixdown' : 'no mixdown');
    else if (staleMix(f)) add('old-mixdown', 'mixed', staleMix(f) === 'changed' ? 'the mix has changed since the mixdown' : 'the mixdown is older than the last take');
  }
  return out;
}

export interface TrackStage {
  stage: RealStage;
  /** Set by hand, and what would be suggested. */
  byHand: boolean;
  suggested: RealStage;
}

type Staged = { stage: Stage; facts: SongFacts | null };

/** A song's stage: the one set by hand, else the one its contents suggest. */
export function songStage(song: Staged): TrackStage {
  const suggested = song.facts ? suggestStage(song.facts) : 'written';
  return { stage: song.stage || suggested, byHand: !!song.stage, suggested };
}

export function trackStage(t: AlbumTrack): TrackStage {
  if (!t.song) return { stage: 'idea', byHand: false, suggested: 'idea' };
  return songStage(t.song.written ? t.song : { stage: t.stage, facts: null });
}

/** What stands between a song written here and the stages after the one it's at. (An old mixdown is worth knowing about even when it was called done.) */
export function songMissing(song: Staged & { key: string; bpm: number | null }): Missing[] {
  const { stage } = songStage(song);
  return !song.facts ? [] : missing(song.facts, song).filter((m) => stageRank(m.stage) > stageRank(stage) || m.code === 'old-mixdown');
}
export const trackMissing = (t: AlbumTrack): Missing[] => (t.song ? songMissing(t.song) : []);

/** The local day (YYYY-MM-DD) of an instant. */
export function dayOf(iso: string | number | Date): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Takes heard in the song that were recorded before the album's first day. */
export const earlyTakes = (t: AlbumTrack, start: string | null): number => (start && t.song?.facts ? t.song.facts.takes.filter((at) => dayOf(at) < start).length : 0);
