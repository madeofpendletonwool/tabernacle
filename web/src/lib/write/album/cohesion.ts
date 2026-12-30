// What the running order sounds like from a distance: rules over keys,
// tempos, meters and energy, the same answer every time. Each observation
// has a key, so it can be dismissed; one about a few tracks comes back when
// those tracks change.

import { keyName, type Key } from '../../keys';
import { resolveEntry, transition, type PlanSong, type Resolved, type Transition } from '../../setbuilder';
import { trackSeconds, trackTitle } from './goal';
import type { AlbumTrack } from './types';

/** A track's music, a song's own or what's planned for a placeholder. */
export interface MapTrack {
  id: number;
  title: string;
  planned: boolean;
  key: Key | null;
  keyName: string;
  bpm: number | null;
  /** '' when it isn't known. */
  meter: string;
  /** 1..5: set on the track, else the arrangement's. */
  energy: number | null;
  mood: string;
  seconds: number;
  estimated: boolean;
  resolved: Resolved;
  tuning: string;
}

export function mapTrack(t: AlbumTrack): MapTrack {
  const s = t.song;
  const plan: PlanSong = {
    id: s?.id ?? 0,
    title: trackTitle(t),
    artist: '',
    key: s ? s.key : t.key,
    capo: s?.capo ?? 0,
    tuning: s?.tuning ?? '',
    tuning_name: s?.tuning_name ?? '',
    bpm: s ? s.bpm : t.bpm,
    time_signature: s?.time_signature ?? '',
    duration_sec: s?.duration_sec ?? null,
  };
  const r = resolveEntry(plan);
  return {
    id: t.id,
    title: plan.title,
    planned: !s,
    key: r.sounding,
    keyName: r.soundingName,
    bpm: r.bpm,
    meter: r.timeSignature,
    energy: t.energy ?? s?.facts?.energy ?? null,
    mood: t.mood,
    ...trackSeconds(t),
    resolved: r,
    tuning: plan.tuning,
  };
}

/** Key relation and tempo jump from one track to the next (the setlist builder's). */
export const between = (a: MapTrack, b: MapTrack): Transition => transition(a.resolved, b.resolved, a.tuning, b.tuning);

export interface Observation {
  key: string;
  text: string;
  /** The tracks it's about (none: the whole album). */
  tracks: number[];
}

/** Quiet and loud, on the 1..5 scale. */
const QUIET = 2.4;
const LOUD = 3.6;
const NEAR_BPM = 8;
const ENOUGH = 5;

const sameKey = (a: Key | null, b: Key | null) => !!a && !!b && a.pc === b.pc && a.minor === b.minor;

/** Runs of neighbours that `go` together, `least` or longer, as [from, to]. */
function runs(l: MapTrack[], least: number, go: (a: MapTrack, b: MapTrack) => boolean): [number, number][] {
  const out: [number, number][] = [];
  let from = 0;
  for (let i = 1; i <= l.length; i++) {
    if (i < l.length && go(l[i - 1], l[i])) continue;
    if (i - from >= least) out.push([from, i - 1]);
    from = i;
  }
  return out;
}

export function observe(l: MapTrack[]): Observation[] {
  const out: Observation[] = [];
  const add = (key: string, text: string, of: MapTrack[] = []) => out.push({ key: of.length ? `${key}:${of.map((t) => t.id).join('-')}` : key, text, tracks: of.map((t) => t.id) });
  const nos = (a: number, b: number) => `Tracks ${a + 1} to ${b + 1}`;

  for (const [a, b] of runs(l, 3, (x, y) => sameKey(x.key, y.key) && x.bpm != null && y.bpm != null && Math.abs(x.bpm - y.bpm) <= NEAR_BPM))
    add('same-key', `${nos(a, b)} are all in ${keyName(l[a].key!)} at a similar tempo.`, l.slice(a, b + 1));
  for (const [a, b] of runs(l, 3, (x, y) => [x, y].every((t) => t.energy != null && t.energy <= QUIET))) add('quiet-run', `${nos(a, b)} are all quiet.`, l.slice(a, b + 1));
  for (const [a, b] of runs(l, 4, (x, y) => [x, y].every((t) => t.energy != null && t.energy >= LOUD))) add('loud-run', `${nos(a, b)} are all loud.`, l.slice(a, b + 1));

  const energies = l.map((t) => t.energy).filter((e): e is number => e != null);
  if (energies.length >= 4) {
    if (!energies.some((e) => e <= QUIET)) add('no-quiet', 'There’s no quiet song yet.');
    if (!energies.some((e) => e >= LOUD)) add('no-loud', 'There’s no loud song yet.');
  }
  const all = <T>(v: (T | null | '')[]) => {
    const known = v.filter((x): x is T => x !== null && x !== '');
    return known.length >= ENOUGH ? known : null;
  };
  const meters = all(l.map((t) => t.meter));
  if (meters && new Set(meters).size === 1) add(`meter:${meters[0].replace('/', '-')}`, `Every song so far is in ${meters[0]}.`);
  const bpms = all(l.map((t) => t.bpm));
  if (bpms) {
    const lo = Math.round(Math.min(...bpms));
    const hi = Math.round(Math.max(...bpms));
    if (hi - lo <= 15) add('tempo-range', lo === hi ? `Every tempo so far is ${lo} BPM.` : `Every tempo so far is between ${lo} and ${hi} BPM.`);
  }
  const keys = all(l.map((t) => t.key));
  if (keys && keys.every((k) => k.minor === keys[0].minor)) add(keys[0].minor ? 'all-minor' : 'all-major', `Every song so far is in a ${keys[0].minor ? 'minor' : 'major'} key.`);
  const [first, last] = [l[0], l[l.length - 1]];
  if (l.length >= ENOUGH && sameKey(first.key, last.key)) add('bookends', `It opens and closes in ${keyName(first.key!)}.`, [first, last]);
  return out;
}
