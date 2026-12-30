// Where recorded audio sits on the timeline, and the edits on it: pure
// functions over a draft's structure, run inside DraftDoc.edit (so undo,
// autosave and revisions work as for anything else).
//
// A region starts at a musical position (arrangement item, bar in it, tick,
// and up to a few ms on top) and plays in seconds from there. Moving its
// section moves it; a tempo change moves its start with the bar it's on and
// leaves the audio as it was played (no time-stretching), which is why
// regions recorded at another tempo are pointed out (tempoNote).
//
// All edits work in song seconds (through the tempo map) and write the
// position back as item + bar + tick + ms.

import { type TempoMap, TPC } from '../arrange/tempo';
import type { JamBar } from '../jam/plan';
import type { DraftStructure, Region, RegionTake, TakeRec, Track, TrackKind } from '../types';
import { newSectionId } from '../types';

export const MAX_TRACKS = 8;
export const MAX_REGION_TAKES = 32;
export const MAX_TRACK_REGIONS = 256;
/** Shorter than this isn't a region (seconds). */
export const MIN_REGION = 0.03;
/** Cuts between takes overlap by this much, crossfading (seconds). */
export const CROSSFADE = 0.012;
/** A cut into silence fades this quickly, so it can't click. */
export const DECLICK = 0.002;
const TOUCHING = 0.001;

export interface Place {
  map: TempoMap;
  /** Timeline bars [from, to) of each arrangement item. */
  items: Map<string, { from: number; to: number }>;
}

export function placeOf(tl: JamBar[], map: TempoMap): Place {
  const items = new Map<string, { from: number; to: number }>();
  for (const b of tl) {
    const it = items.get(b.instId);
    if (it) it.to = b.i + 1;
    else items.set(b.instId, { from: b.i, to: b.i + 1 });
  }
  return { map, items };
}

export type Position = Pick<Region, 'item' | 'bar' | 'tick' | 'ms'>;

/** Song seconds of a position; null when its section isn't played any more. */
export function secondsOf(p: Place, r: Position): number | null {
  const it = p.items.get(r.item);
  if (!it) return null;
  return Math.max(0, p.map.secondsAt(it.from + r.bar, r.tick) + (r.ms ?? 0) / 1000);
}

/** The position of a time in the song: the nearest tick, and what's left in ms. Null with no bars at all. */
export function positionOf(p: Place, sec: number): Position | null {
  const { map, items } = p;
  const n = map.length;
  if (!n) return null;
  const s = Math.max(0, sec);
  let bar: number;
  let tick: number;
  if (s >= map.total) {
    // Past the end: on at the last bar's tempo.
    const barSec = map.secondsAt(n + 1) - map.total;
    const over = (s - map.total) / barSec;
    bar = n + Math.floor(over);
    tick = (over - Math.floor(over)) * map.bars[n - 1].ticks;
  } else ({ bar, tick } = map.positionAt(s));
  const ticks = map.bars[Math.min(bar, n - 1)].ticks;
  tick = Math.round(tick);
  if (tick >= ticks) {
    tick = 0;
    bar++;
  }
  let item = '';
  let from = 0;
  for (const [id, it] of items) {
    if (it.from <= bar && (bar < it.to || it.to === n)) {
      item = id;
      from = it.from;
      if (bar < it.to) break;
    }
  }
  const ms = Math.round((s - map.secondsAt(bar, tick)) * 1e6) / 1e3;
  return { item, bar: bar - from, tick, ...(ms ? { ms } : {}) };
}

function setPosition(r: Region, pos: Position) {
  r.item = pos.item;
  r.bar = pos.bar;
  r.tick = pos.tick;
  if (pos.ms) r.ms = pos.ms;
  else delete r.ms;
}

export interface Span {
  r: Region;
  /** Song seconds. */
  a: number;
  b: number;
}

/** A track's regions that are on the timeline, in time. */
export function spansOf(t: Track, p: Place): Span[] {
  const out: Span[] = [];
  for (const r of t.regions) {
    const a = secondsOf(p, r);
    if (a !== null) out.push({ r, a, b: a + r.dur });
  }
  return out.sort((x, y) => x.a - y.a);
}

export type Snap = 'bar' | 'beat' | 'off';

/** The nearest bar or beat (counted beats: dotted quarters in 6/8). */
export function snapSec(p: Place, sec: number, snap: Snap): number {
  const { map } = p;
  if (snap === 'off' || !map.length) return Math.max(0, sec);
  const s = Math.max(0, sec);
  const at = s >= map.total ? { bar: positionPast(map, s), tick: 0 } : map.positionAt(s);
  const b = map.bars[Math.min(at.bar, map.length - 1)];
  const per = snap === 'bar' ? b.ticks : b.ts.den === 8 && b.ts.num % 3 === 0 && b.ts.num > 3 ? 3 * TPC : TPC;
  let best = 0;
  let d = Infinity;
  for (let bar = at.bar; bar <= at.bar + 1; bar++)
    for (let t = 0; t < b.ticks; t += per) {
      const x = map.secondsAt(bar, t);
      if (Math.abs(x - s) < d) {
        d = Math.abs(x - s);
        best = x;
      }
    }
  return best;
}
const positionPast = (map: TempoMap, s: number) => map.length + Math.floor((s - map.total) / (map.secondsAt(map.length + 1) - map.total));

// ---- ids ----

export function newRegionId(st: DraftStructure): string {
  return newSectionId((st.tracks ?? []).flatMap((t) => t.regions.flatMap((r) => (r.group ? [r.id, r.group] : [r.id]))));
}

/** A take's id: made on the device that records it. */
export function newTakeUid(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(b, (x) => 'abcdefghijklmnopqrstuvwxyz234567'[x & 31]).join('');
}

// ---- tracks ----

export const TRACK_KINDS: { id: TrackKind; label: string; icon: string; color: string }[] = [
  { id: 'vocal', label: 'Vocal', icon: 'mic', color: '#c97a9c' },
  { id: 'acoustic', label: 'Acoustic guitar', icon: 'guitar', color: '#d4a93c' },
  { id: 'electric', label: 'Electric guitar', icon: 'guitar', color: '#ec8a4c' },
  { id: 'bass', label: 'Bass', icon: 'bass', color: '#7c8cd9' },
  { id: 'keys', label: 'Keys', icon: 'keys', color: '#4fb889' },
  { id: 'drums', label: 'Drums', icon: 'drums', color: '#4fa3c7' },
  { id: 'other', label: 'Other', icon: 'music', color: '#8a919b' },
];
export const kindOf = (k: TrackKind) => TRACK_KINDS.find((x) => x.id === k) ?? TRACK_KINDS[TRACK_KINDS.length - 1];
export const trackColor = (t: Track) => t.color || kindOf(t.kind).color;
export const trackName = (t: Track, i: number) => t.name || `${kindOf(t.kind).label.replace(/ guitar$/, '')} ${i + 1}`;

export function addTrack(st: DraftStructure, kind: TrackKind, extra: Partial<Track> = {}): Track | null {
  const list = (st.tracks ??= []);
  if (list.length >= MAX_TRACKS) return null;
  const t: Track = { id: newSectionId(list.map((x) => x.id)), name: '', kind, vol: 1, pan: 0, regions: [], ...extra };
  list.push(t);
  return t;
}

export function findRegion(st: DraftStructure, id: string): { t: Track; r: Region } | null {
  for (const t of st.tracks ?? []) {
    const r = t.regions.find((x) => x.id === id);
    if (r) return { t, r };
  }
  return null;
}

// ---- edits on regions ----

/** Moves a region's start to `sec`, and to another track. It lands on top of what's there. */
export function moveRegion(st: DraftStructure, p: Place, id: string, sec: number, toTrack?: string) {
  const f = findRegion(st, id);
  const pos = positionOf(p, sec);
  if (!f || !pos) return;
  setPosition(f.r, pos);
  const to = toTrack && toTrack !== f.t.id ? st.tracks!.find((t) => t.id === toTrack) : f.t;
  f.t.regions = f.t.regions.filter((r) => r !== f.r);
  (to ?? f.t).regions.push(f.r);
}

/** Moves a region by `sec` seconds. */
export function nudgeRegion(st: DraftStructure, p: Place, id: string, sec: number) {
  const f = findRegion(st, id);
  const a = f && secondsOf(p, f.r);
  const pos = a !== null && a !== undefined ? positionOf(p, a + sec) : null;
  if (f && pos) setPosition(f.r, pos);
}

/**
 * Moves an edge to `sec` (the audio stays where it is). The region can't go
 * past the audio of the take that's playing (`length`: a take's seconds).
 */
export function trimRegion(st: DraftStructure, p: Place, id: string, edge: 'start' | 'end', sec: number, length?: (uid: string) => number | undefined) {
  const r = findRegion(st, id)?.r;
  const a = r ? secondsOf(p, r) : null;
  if (!r || a === null) return;
  const pick = r.takes[r.pick];
  if (edge === 'start') {
    const lo = Math.max(0, a - Math.max(0, pick.at));
    const to = Math.min(a + r.dur - MIN_REGION, Math.max(lo, sec));
    shiftStart(r, p, a, to);
  } else {
    const len = length?.(pick.take);
    const hi = len === undefined ? Infinity : a + len - pick.at;
    r.dur = Math.max(MIN_REGION, Math.min(hi, sec) - a);
  }
  capFades(r);
}

/** The region starts at `to` instead of `a`: its takes keep their place in time. */
function shiftStart(r: Region, p: Place, a: number, to: number) {
  const pos = positionOf(p, to);
  if (!pos) return;
  setPosition(r, pos);
  const d = to - a;
  r.dur -= d;
  r.takes = r.takes.map((t) => ({ take: t.take, at: round6(t.at + d) }));
}
const round6 = (x: number) => Math.round(x * 1e6) / 1e6;

function capFades(r: Region) {
  if (r.fade_in) r.fade_in = Math.min(r.fade_in, r.dur);
  if (r.fade_out) r.fade_out = Math.min(r.fade_out, r.dur - (r.fade_in ?? 0));
  if (!(r.fade_in! > 0)) delete r.fade_in;
  if (!(r.fade_out! > 0)) delete r.fade_out;
}

export function setFade(st: DraftStructure, id: string, edge: 'in' | 'out', sec: number) {
  const r = findRegion(st, id)?.r;
  if (!r) return;
  const other = (edge === 'in' ? r.fade_out : r.fade_in) ?? 0;
  const v = Math.max(0, Math.min(sec, 30, r.dur - other));
  if (edge === 'in') r.fade_in = v;
  else r.fade_out = v;
  capFades(r);
}

/** Cuts a region in two at a time in the song. Returns the second piece's id, or null when there's nothing to cut there. */
export function splitRegion(st: DraftStructure, p: Place, id: string, sec: number): string | null {
  const f = findRegion(st, id);
  const a = f ? secondsOf(p, f.r) : null;
  if (!f || a === null) return null;
  const { r, t } = f;
  const d = sec - a;
  if (d < MIN_REGION || r.dur - d < MIN_REGION || t.regions.length >= MAX_TRACK_REGIONS) return null;
  const group = r.group ?? r.id;
  const right: Region = { ...structuredClone(r), id: newRegionId(st), group };
  delete right.fade_in;
  shiftStart(right, p, a, sec);
  r.group = group;
  r.dur = d;
  delete r.fade_out;
  capFades(r);
  capFades(right);
  t.regions.splice(t.regions.indexOf(r) + 1, 0, right);
  return right.id;
}

/** Cuts regions wherever a section starts inside them, so each piece moves with its own section. */
export function cutAtSections(st: DraftStructure, p: Place, ids: string[]): number {
  let n = 0;
  const cuts = [...p.items.values()].map((i) => p.map.secondsAt(i.from)).sort((x, y) => y - x);
  for (const id of ids) for (const s of cuts) if (splitRegion(st, p, id, s)) n++;
  return n;
}

/** A copy right after the region (at `sec` if given). */
export function duplicateRegion(st: DraftStructure, p: Place, id: string, sec?: number): string | null {
  const f = findRegion(st, id);
  const a = f ? secondsOf(p, f.r) : null;
  const pos = a === null || !f ? null : positionOf(p, sec ?? a + f.r.dur);
  if (!f || !pos || f.t.regions.length >= MAX_TRACK_REGIONS) return null;
  const copy = { ...structuredClone(f.r), id: newRegionId(st) };
  delete copy.group;
  setPosition(copy, pos);
  f.t.regions.push(copy);
  return copy.id;
}

/** Takes regions off the timeline (their takes stay in the draft). */
export function deleteRegions(st: DraftStructure, ids: Iterable<string>) {
  const drop = new Set(ids);
  for (const t of st.tracks ?? []) t.regions = t.regions.filter((r) => !drop.has(r.id));
}

/** Takes a recording out of every region (before it's deleted): regions with nothing left go. */
export function dropTake(st: DraftStructure, uid: string) {
  for (const t of st.tracks ?? [])
    t.regions = t.regions.filter((r) => {
      if (!r.takes.some((x) => x.take === uid)) return true;
      const cur = r.takes[r.pick];
      r.takes = r.takes.filter((x) => x.take !== uid);
      r.pick = Math.max(0, r.takes.indexOf(cur));
      return r.takes.length > 0;
    });
}

/** The takes a structure uses. */
export function takesUsed(st: DraftStructure): Set<string> {
  return new Set((st.tracks ?? []).flatMap((t) => t.regions.flatMap((r) => r.takes.map((x) => x.take))));
}

// ---- recording: laying takes down ----

/** One pass over the recorded range: `at` = the second of the take heard at the range's start. */
export type Lane = RegionTake;

/**
 * Puts a recording of song seconds [a, b) on a track. Where there are
 * regions already it joins their takes (nothing is overwritten: the pieces
 * under it are cut at its edges and get it as one more take, now picked);
 * where there's nothing, new regions play it. Returns the ids touched.
 */
export function layTakes(st: DraftStructure, p: Place, trackId: string, a: number, b: number, lanes: Lane[], pick: number): string[] {
  const t = st.tracks?.find((x) => x.id === trackId);
  if (!t || !lanes.length || b - a < MIN_REGION) return [];
  for (const edge of [a, b])
    for (const s of spansOf(t, p)) if (edge > s.a + MIN_REGION && edge < s.b - MIN_REGION) splitRegion(st, p, s.r.id, edge);
  const under = spansOf(t, p).filter((s) => s.a >= a - MIN_REGION && s.b <= b + MIN_REGION && s.b > a && s.a < b);
  const out: string[] = [];
  const group = under[0] ? (under[0].r.group ?? under[0].r.id) : newRegionId(st);
  for (const { r, a: ra } of under) {
    const cur = r.takes[r.pick];
    let takes = [...r.takes, ...lanes.map((l) => ({ take: l.take, at: round6(l.at + ra - a) }))];
    const want = takes[r.takes.length + pick];
    // Full: the oldest takes not in use leave the region (they stay in the draft).
    for (let i = 0; takes.length > MAX_REGION_TAKES && i < takes.length; )
      if (takes[i] !== cur && takes[i] !== want) takes.splice(i, 1);
      else i++;
    r.takes = takes;
    r.pick = takes.indexOf(want);
    if (under.length > 1 || r.group) r.group = group;
    out.push(r.id);
  }
  // The gaps.
  let at = a;
  const gaps: [number, number][] = [];
  for (const s of under) {
    if (s.a - at > MIN_REGION) gaps.push([at, s.a]);
    at = Math.max(at, s.b);
  }
  if (b - at > MIN_REGION) gaps.push([at, b]);
  for (const [ga, gb] of gaps) {
    const pos = positionOf(p, ga);
    if (!pos || t.regions.length >= MAX_TRACK_REGIONS) break;
    const r: Region = { id: newRegionId(st), ...pos, dur: round6(gb - ga), takes: lanes.map((l) => ({ take: l.take, at: round6(l.at + ga - a) })), pick };
    if (under.length || gaps.length > 1) r.group = group;
    t.regions.push(r);
    out.push(r.id);
  }
  return out;
}

/**
 * Cuts a recording into passes. `fileStart` is when its first sample was
 * captured and `stop` when the last was, on the audio clock; each pass is a
 * stretch of the song that started at clock time `t` from song second
 * `sec`. What was played along to clock time t was captured `latency`
 * seconds later (out through the speakers, in through the input), so that's
 * where it is in the file.
 */
export function slicePasses(o: { fileStart: number; stop: number; latency: number; passes: { t: number; sec: number }[]; a: number; b: number; loop: boolean; take: string }): {
  lanes: Lane[];
  pick: number;
  /** Song seconds the recording covers, from `a`. */
  b: number;
} {
  const captured = o.stop - o.latency;
  const out: { lane: Lane; len: number }[] = [];
  const want = o.b - o.a;
  for (const ps of o.passes) {
    const start = ps.t + (o.a - ps.sec);
    const len = Math.min(want, captured - start);
    if (len > MIN_REGION) out.push({ lane: { take: o.take, at: round6(start + o.latency - o.fileStart) }, len });
  }
  if (!o.loop) out.splice(1);
  // A last pass that only just began isn't a take (unless it's all there is).
  while (out.length > 1 && out[out.length - 1].len < Math.min(1, want * 0.25)) out.pop();
  // The last whole pass is the one to hear; else the longest.
  let pick = -1;
  out.forEach((x, i) => {
    if (x.len >= want - 0.05) pick = i;
  });
  if (pick < 0 && out.length) pick = out.reduce((m, x, i) => (x.len > out[m].len ? i : m), 0);
  const longest = Math.max(0, ...out.map((x) => x.len));
  return { lanes: out.map((x) => x.lane), pick: Math.max(0, pick), b: o.a + Math.min(want, longest) };
}

// ---- comping ----

/** A row in the take view: the same pass of the same take, across a region's pieces. */
export interface TakeRow {
  key: string;
  take: string;
  /** Which pass of a loop recording (0-based), and how many it has here. */
  pass: number;
  passes: number;
}

/** Tells a region's takes apart: a loop recording is there once a pass. */
export function rowKeys(r: Region): string[] {
  const seen = new Map<string, number>();
  return r.takes.map((t) => {
    const n = seen.get(t.take) ?? 0;
    seen.set(t.take, n + 1);
    return `${t.take}#${n}`;
  });
}

/** The pieces a region belongs with (itself, if it was never cut), in time. */
export function groupSpans(t: Track, p: Place, r: Region): Span[] {
  return spansOf(t, p).filter((s) => s.r === r || s.r.id === r.id || (!!r.group && s.r.group === r.group));
}

export function takeRows(spans: Span[]): TakeRow[] {
  const rows = new Map<string, TakeRow>();
  for (const { r } of spans)
    for (const key of rowKeys(r)) if (!rows.has(key)) rows.set(key, { key, take: key.slice(0, key.lastIndexOf('#')), pass: +key.slice(key.lastIndexOf('#') + 1), passes: 1 });
  const count = new Map<string, number>();
  for (const x of rows.values()) count.set(x.take, (count.get(x.take) ?? 0) + 1);
  for (const x of rows.values()) x.passes = count.get(x.take)!;
  return [...rows.values()];
}

/** Plays row `key` in [from, to) of a region's group: cut there, picked in between, and pieces that now agree joined up. */
export function compRange(st: DraftStructure, p: Place, id: string, from: number, to: number, key: string) {
  const f = findRegion(st, id);
  if (!f) return;
  const spans = () => groupSpans(f.t, p, f.r);
  for (const edge of [from, to]) for (const s of spans()) if (edge > s.a + MIN_REGION && edge < s.b - MIN_REGION) splitRegion(st, p, s.r.id, edge);
  for (const s of spans()) {
    if ((s.a + s.b) / 2 < from || (s.a + s.b) / 2 >= to) continue;
    const i = rowKeys(s.r).indexOf(key);
    if (i >= 0) s.r.pick = i;
  }
  joinPieces(f.t, p);
}

/** Joins neighbouring pieces of a group that play on as one (same takes, same pick, same settings, no fade between). */
export function joinPieces(t: Track, p: Place) {
  const spans = spansOf(t, p);
  for (let i = 0; i + 1 < spans.length; i++) {
    const x = spans[i];
    const y = spans[i + 1];
    const { r } = x;
    const n = y.r;
    const same =
      !!r.group &&
      r.group === n.group &&
      Math.abs(x.b - y.a) < TOUCHING &&
      r.pick === n.pick &&
      r.takes.length === n.takes.length &&
      r.takes.every((k, j) => k.take === n.takes[j].take && Math.abs(k.at + r.dur - n.takes[j].at) < TOUCHING) &&
      (r.gain ?? 0) === (n.gain ?? 0) &&
      !!r.mute === !!n.mute &&
      !r.fade_out &&
      !n.fade_in;
    if (!same) continue;
    r.dur = round6(y.b - x.a);
    if (n.fade_out) r.fade_out = n.fade_out;
    t.regions = t.regions.filter((k) => k !== n);
    spans.splice(i, 2, { r, a: x.a, b: y.b });
    i--;
  }
}

// ---- what plays ----

export interface Fade {
  len: number;
  /** power: equal power, for crossfades and fades by hand; lin: the tiny ones that stop clicks. */
  shape: 'power' | 'lin';
}

/** A stretch of one take, exactly as it sounds: song seconds [t0, t1), from second `at` of the audio. */
export interface Piece {
  take: string;
  t0: number;
  t1: number;
  at: number;
  gain: number;
  in: Fade;
  out: Fade;
}

export const fadeGain = (shape: Fade['shape'], x: number) => {
  const v = Math.max(0, Math.min(1, x));
  return shape === 'power' ? Math.sin((v * Math.PI) / 2) : v;
};

/** A piece's gain at song second `t` (its fades; 0 outside). */
export function pieceGain(x: Piece, t: number): number {
  if (t < x.t0 || t >= x.t1) return 0;
  const i = x.in.len > 0 ? fadeGain(x.in.shape, (t - x.t0) / x.in.len) : 1;
  const o = x.out.len > 0 ? fadeGain(x.out.shape, (x.t1 - t) / x.out.len) : 1;
  return x.gain * i * o;
}

/**
 * What a track plays, in time: each region's picked take; where regions lie
 * over each other the later one in the list (moved or recorded last) is
 * heard. Pieces that meet crossfade when they play different audio, and run
 * on as one when it's the same recording carrying on.
 */
export function playPieces(t: Track, p: Place): Piece[] {
  const live = t.regions.map((r, order) => ({ r, order, a: secondsOf(p, r) })).filter((x): x is { r: Region; order: number; a: number } => x.a !== null && !x.r.mute);
  interface Cut extends Piece {
    cutIn: boolean;
    cutOut: boolean;
  }
  const out: Cut[] = [];
  for (const x of live) {
    const end = x.a + x.r.dur;
    let parts: [number, number][] = [[x.a, end]];
    for (const y of live) {
      if (y.order <= x.order) continue;
      const ya = y.a;
      const yb = y.a + y.r.dur;
      parts = parts.flatMap(([a, b]): [number, number][] => (yb <= a || ya >= b ? [[a, b]] : ([[a, Math.min(b, ya)], [Math.max(a, yb), b]] as [number, number][]).filter(([c, d]) => d - c > TOUCHING)));
    }
    const k = x.r.takes[x.r.pick];
    for (const [a, b] of parts) {
      const cutIn = a > x.a || !x.r.fade_in;
      const cutOut = b < end || !x.r.fade_out;
      const fi = Math.max(0, (x.r.fade_in ?? 0) - (a - x.a));
      const fo = Math.max(0, (x.r.fade_out ?? 0) - (end - b));
      out.push({
        take: k.take,
        t0: a,
        t1: b,
        at: k.at + a - x.a,
        gain: 10 ** ((x.r.gain ?? 0) / 20),
        in: fi > 0 && a === x.a ? { len: fi, shape: 'power' } : { len: DECLICK, shape: 'lin' },
        out: fo > 0 && b === end ? { len: fo, shape: 'power' } : { len: DECLICK, shape: 'lin' },
        cutIn,
        cutOut,
      });
    }
  }
  out.sort((x, y) => x.t0 - y.t0);
  for (let i = 0; i + 1 < out.length; i++) {
    const x = out[i];
    const y = out[i + 1];
    if (Math.abs(x.t1 - y.t0) >= TOUCHING || !x.cutOut || !y.cutIn) continue;
    if (x.take === y.take && Math.abs(x.at + (y.t0 - x.t0) - y.at) < TOUCHING && x.gain === y.gain) {
      x.t1 = y.t1;
      x.out = y.out;
      x.cutOut = y.cutOut;
      out.splice(i + 1, 1);
      i--;
      continue;
    }
    // Overlap by CROSSFADE (less when a piece is that short), each side half.
    const h = Math.min(CROSSFADE / 2, (x.t1 - x.t0) / 3, (y.t1 - y.t0) / 3);
    const mid = (x.t1 + y.t0) / 2;
    x.t1 = mid + h;
    y.at += mid - h - y.t0;
    y.t0 = mid - h;
    x.out = { len: 2 * h, shape: 'power' };
    y.in = { len: 2 * h, shape: 'power' };
  }
  return out.map(({ cutIn: _i, cutOut: _o, ...x }) => x);
}

/** When the last region ends (song seconds). */
export function audioEnd(st: DraftStructure, p: Place): number {
  let end = 0;
  for (const t of st.tracks ?? []) for (const s of spansOf(t, p)) end = Math.max(end, s.b);
  return end;
}

// ---- tempo ----

/** The tempo along a recording: [seconds into the audio, BPM], where `at` is the second heard at song second `from`. */
export function tempoTrace(map: TempoMap, from: number, dur: number, at: number): [number, number][] {
  const out: [number, number][] = [];
  if (!map.length) return out;
  const push = (sec: number, bpm: number) => {
    const n = out.length;
    // Steady: the start and end are enough.
    if (n >= 2 && out[n - 1][1] === bpm && out[n - 2][1] === bpm) out[n - 1][0] = round6(at + sec - from);
    else if (out.length < 512) out.push([round6(at + sec - from), bpm]);
  };
  const r3 = (x: number) => Math.round(x * 1000) / 1000;
  map.bars.forEach((b) => {
    if (b.start + b.dur <= from || b.start >= from + dur) return;
    push(b.start, r3(b.bpm0 / (b.stretch ?? 1)));
    push(b.start + b.dur - 0.001, r3(b.bpm1 / (b.stretch ?? 1)));
  });
  const last = map.bars[map.length - 1];
  if (from + dur > map.total) push(Math.max(from, map.total), last.bpm1);
  return out;
}

function traceAt(tr: [number, number][], t: number): number {
  let i = 0;
  while (i + 1 < tr.length && tr[i + 1][0] <= t) i++;
  const [t0, b0] = tr[i];
  const nx = tr[i + 1];
  if (!nx || t <= t0) return b0;
  return b0 + ((nx[1] - b0) * (t - t0)) / Math.max(1e-6, nx[0] - t0);
}

/** "Recorded at 92 BPM, plays at 100": when a region's audio was played at another tempo than it now sits on; else null. */
export function tempoNote(r: Region, p: Place, rec: TakeRec | undefined): { was: number; now: number } | null {
  const a = secondsOf(p, r);
  const tr = rec?.tempo;
  if (a === null || !tr?.length || !p.map.length) return null;
  const { at } = r.takes[r.pick];
  // A loop's later passes were played over the same bars as its first.
  const base = rec?.loop && rec.at !== undefined && at > rec.at ? at - Math.floor((at - rec.at) / rec.loop + 1e-6) * rec.loop : at;
  for (const f of [0.02, 0.35, 0.65, 0.98]) {
    const t = a + r.dur * f;
    if (t > p.map.total) break;
    const pos = p.map.positionAt(t);
    const now = p.map.bpmAt(pos.bar, pos.tick) / (p.map.bars[pos.bar].stretch ?? 1);
    const was = traceAt(tr, base + r.dur * f);
    if (Math.abs(now - was) / was > 0.012) return { was: Math.round(was * 10) / 10, now: Math.round(now * 10) / 10 };
  }
  return null;
}
