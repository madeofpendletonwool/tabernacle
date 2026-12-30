// The album's goal, how close it is, and the pace it takes: pure, and the
// date comes in from outside.

import { DEFAULT_SONG_SECONDS } from '../../setbuilder';
import { secondsPerBar } from '../../tempo';
import { stageRank, trackStage } from './stage';
import type { Album, AlbumGoal, AlbumTrack, Preset } from './types';

const DAY = 86_400_000;

export const PRESETS: { id: Preset; label: string; note: string; goal: AlbumGoal }[] = [
  { id: 'rpm-album', label: 'RPM album', note: '10 tracks or 35 minutes', goal: { min: 10, max: null, sec: 35 * 60 } },
  { id: 'rpm-ep', label: 'RPM EP', note: '4 to 9 tracks, or 15 minutes', goal: { min: 4, max: 9, sec: 15 * 60 } },
  { id: 'rpm-single', label: 'RPM single', note: '1 to 3 tracks', goal: { min: 1, max: 3, sec: null } },
  { id: 'custom', label: 'My own', note: 'Your goal and dates, or none', goal: { min: null, max: null, sec: null } },
];
export const isRpm = (p: Preset) => p !== 'custom';

/** RPM: February, and up to 11:59 pm on March 1 in the last time zone to get there (UTC−12). */
export const rpmDates = (year: number) => ({ start_date: `${year}-02-01`, deadline: `${year}-03-02T11:59:00Z` });

/** The February to offer: this year's until it's over. */
export const rpmYear = (now: Date) => now.getFullYear() + (now.getTime() > Date.parse(rpmDates(now.getFullYear()).deadline) ? 1 : 0);

export function goalText(g: AlbumGoal): string {
  const n = g.min && g.max && g.max > g.min ? `${g.min} to ${g.max} tracks` : g.min ? `${g.min} ${g.min === 1 ? 'track' : 'tracks'}` : '';
  return [n, g.sec ? `${Math.round(g.sec / 60)} minutes` : ''].filter(Boolean).join(' or ');
}

/**
 * How long a track runs: its own length once it's written; until then (and
 * for a placeholder) three and a half minutes, as for setlists.
 */
export function trackSeconds(t: AlbumTrack): { seconds: number; estimated: boolean } {
  const s = t.song;
  const guess = { seconds: DEFAULT_SONG_SECONDS, estimated: true };
  if (!s) return guess;
  if (s.written && trackStage(t).stage === 'idea') return guess;
  if (s.duration_sec) return { seconds: s.duration_sec, estimated: false };
  if (s.facts?.bars && s.bpm) return { seconds: Math.round(s.facts.bars * secondsPerBar(s.bpm, s.time_signature)), estimated: true };
  return guess;
}

export interface Progress {
  tracks: number;
  seconds: number;
  /** Some lengths are guesses. */
  estimated: boolean;
  done: number;
  doneSeconds: number;
  /** The running order as planned would meet the goal; the songs that are done do. */
  planned: boolean;
  met: boolean;
}

const meets = (g: AlbumGoal, tracks: number, seconds: number) => (g.min != null && tracks >= g.min) || (g.sec != null && tracks > 0 && seconds >= g.sec);
export const hasGoal = (g: AlbumGoal) => g.min != null || g.sec != null;
const isDone = (t: AlbumTrack) => trackStage(t).stage === 'done';
const total = (l: AlbumTrack[]) => l.reduce((n, t) => n + trackSeconds(t).seconds, 0);

export function progress(a: Pick<Album, 'goal' | 'tracks'>): Progress {
  const done = a.tracks.filter(isDone);
  const seconds = total(a.tracks);
  const doneSeconds = total(done);
  return {
    tracks: a.tracks.length,
    seconds,
    estimated: a.tracks.some((t) => trackSeconds(t).estimated),
    done: done.length,
    doneSeconds,
    planned: meets(a.goal, a.tracks.length, seconds),
    met: meets(a.goal, done.length, doneSeconds),
  };
}

/** How many more songs to finish: by tracks or by minutes, whichever takes fewer. The furthest along count first. */
export function songsToGo(a: Pick<Album, 'goal' | 'tracks'>): number {
  const { goal } = a;
  if (!hasGoal(goal)) return a.tracks.filter((t) => !isDone(t)).length;
  const done = a.tracks.filter(isDone);
  const byTracks = goal.min != null ? Math.max(0, goal.min - done.length) : Infinity;
  let byTime = Infinity;
  if (goal.sec != null) {
    let sec = total(done);
    byTime = 0;
    const rest = a.tracks.filter((t) => !isDone(t)).sort((x, y) => stageRank(trackStage(y).stage) - stageRank(trackStage(x).stage));
    while (sec < goal.sec) sec += Math.max(1, rest[byTime] ? trackSeconds(rest[byTime]).seconds : DEFAULT_SONG_SECONDS), byTime++;
    if (!done.length) byTime = Math.max(1, byTime);
  }
  return Math.min(byTracks, byTime);
}

/** Tracks that could be left out with the goal still met: the least far along first, the later one of two alike. */
export function couldCut(a: Pick<Album, 'goal' | 'tracks'>): AlbumTrack[] {
  if (!hasGoal(a.goal)) return [];
  const out: AlbumTrack[] = [];
  let left = [...a.tracks];
  const order = a.tracks
    .map((t, i) => ({ t, i, r: stageRank(trackStage(t).stage) }))
    .filter((x) => !isDone(x.t))
    .sort((x, y) => x.r - y.r || y.i - x.i);
  for (const { t } of order) {
    const rest = left.filter((x) => x !== t);
    if (!meets(a.goal, rest.length, total(rest))) break;
    left = rest;
    out.push(t);
  }
  return out;
}

export const trackTitle = (t: AlbumTrack) => (t.gone ? 'Not shared with you any more' : t.song ? t.song.title : t.title) || 'Untitled';

/** "19 days left", "5 hours left", "starts in 33 days"; '' without dates or when it's over. */
export function timeLeft(a: Pick<Album, 'start_date' | 'deadline'>, now: Date): string {
  const some = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
  if (a.start_date) {
    const [y, m, d] = a.start_date.split('-').map(Number);
    const until = Math.round((new Date(y, m - 1, d).getTime() - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / DAY);
    if (until > 0) return `starts in ${some(until, 'day')}`;
  }
  if (!a.deadline) return '';
  const ms = Date.parse(a.deadline) - now.getTime();
  if (ms <= 0) return '';
  if (ms >= DAY) return `${some(Math.floor(ms / DAY), 'day')} left`;
  return ms >= 3_600_000 ? `${some(Math.floor(ms / 3_600_000), 'hour')} left` : 'less than an hour left';
}

function rate(songs: number, days: number): string {
  const each = days / songs;
  if (each >= 14) return `about one every ${Math.round(each / 7)} weeks`;
  if (each >= 1.75) return `about one every ${Math.round(each)} days`;
  if (each >= 0.75) return 'about one a day';
  return `about ${Math.round(songs / days)} a day`;
}

/** The deadline in the viewer's own time: "Tue, Mar 2, 5:59 AM". */
export const deadlineText = (iso: string, locale?: string, timeZone?: string) =>
  new Date(iso).toLocaleString(locale, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone });

/** A line or two about where things stand, facts only; '' when there's nothing to say. */
export function paceLines(a: Pick<Album, 'goal' | 'tracks' | 'start_date' | 'deadline' | 'preset'>, now: Date): string[] {
  const out: string[] = [];
  const p = progress(a);
  const songs = (n: number) => `${n} ${n === 1 ? 'song' : 'songs'}`;
  const unfinished = a.tracks.length - p.done;
  if (p.met) return [`The goal is met with ${songs(p.done)} done.${unfinished ? ` ${songs(unfinished)} more on the list if you want ${unfinished === 1 ? 'it' : 'them'}.` : ''}`];
  const go = songsToGo(a);
  const end = a.deadline ? Date.parse(a.deadline) : null;
  if (end !== null && end <= now.getTime()) {
    const of = a.goal.min ? ` of ${a.goal.min}` : '';
    return [`The deadline was ${deadlineText(a.deadline!)}. ${p.done}${of} ${p.done === 1 ? (of ? 'songs is' : 'song is') : 'songs are'} done, and everything stays open.`];
  }
  if (!go) return a.tracks.length ? ['Everything on the list is done.'] : [];
  let each = Infinity;
  if (end !== null) {
    const start = a.start_date ? new Date(`${a.start_date}T00:00:00`).getTime() : 0;
    const days = Math.max(1 / 24, (end - Math.max(now.getTime(), start)) / DAY);
    each = days / go;
    const d = Math.floor(days);
    const ahead = start > now.getTime();
    out.push(days < 1 ? `${songs(go)} to finish.` : `${songs(go)} to finish in ${d === 1 ? 'a day' : `${d} days`}${ahead ? ' once it starts' : ''}${go > 1 ? `: ${rate(go, days)}` : ''}.`);
  } else out.push(`${songs(go)} to finish.`);
  const cut = couldCut(a);
  if (cut.length) {
    const names = cut.slice(0, 3).map((t) => (t.title || t.song ? `“${trackTitle(t)}”` : 'an untitled track'));
    if (cut.length > 3) names.push(`${cut.length - 3} more`);
    out.push(`You could leave out ${names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0]} and still meet the goal.`);
  } else if (a.preset === 'rpm-album' && each < 1.5 && p.done < 4) out.push('4 songs or 15 minutes would count as an EP.');
  return out;
}

/** An instant as a datetime-local field has it, in the viewer's time, and back. */
export function toLocalField(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}
export const fromLocalField = (v: string): string | null => (v ? new Date(v).toISOString().replace(/\.\d+Z$/, 'Z') : null);
