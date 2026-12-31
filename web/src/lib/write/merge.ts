// Bringing two people's changes to one song together: a three-way merge of
// what a draft was (base), what's here (mine) and what's on the server
// (theirs). The server never overwrites anything unseen (SaveDraft turns a
// stale save away with the draft as it is); this is the only place that
// merges, for edits just made, made offline yesterday, and undo.
//
// Things are matched by id (sections, times through, tracks, regions), by
// place (chords in a bar, chords over a line, notes) or by likeness (lines of
// words, bars, riffs, which have no ids). The rules:
//
//   changed by one of the two      that change
//   changed by both, differently   mine, and it's told (a Clash, with theirs
//                                  in it; the server keeps theirs in history)
//   deleted by one, changed by     it stays, with the change, along with what
//   the other                      it needs (a recording keeps its section)
//   added by both                  both
//
// So nothing either of them did disappears without being told.

import { sectionLabel } from './content';
import { beatsPerBar, regrid } from './grid';
import { editText } from './lyrics';
import type { ArrangeItem, DraftFields, DraftStructure, LyricChord, LyricLine, Region, Riff, RiffNote, Section, Track } from './types';

/** Two versions of one thing: mine is in, theirs is here to be taken instead. */
export interface Clash {
  /** "the key", "a line in Chorus" */
  what: string;
  /** Both, to read. */
  mine: string;
  theirs: string;
  /** Where it is (ids, keys and places), and their value: takeTheirs puts it in. */
  path: Step[];
  value: unknown;
  /** My value (a line of words is found again by it). */
  was: unknown;
}
type Step = string | { id: string } | { like: unknown };

export interface Merged {
  fields: DraftFields;
  clashes: Clash[];
}

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x);

/** Equal as JSON (absent and undefined are the same, whatever the order of keys). */
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (!isObj(a) || !isObj(b)) return false;
  for (const k in a) if (a[k] !== undefined && !same(a[k], b[k])) return false;
  for (const k in b) if (b[k] !== undefined && a[k] === undefined) return false;
  return true;
}

interface Ctx {
  what: string;
  path: Step[];
}

class Merger {
  clashes: Clash[] = [];

  private clash(c: Ctx, mine: unknown, theirs: unknown) {
    this.clashes.push({ what: c.what, path: c.path, mine: say(mine), theirs: say(theirs), value: theirs, was: mine });
  }

  /** Merges something found again by likeness: clashes inside it look for it as it ends up. */
  found<T>(path: Step[], merge: (path: Step[]) => T): T {
    const step = { like: null as unknown };
    const v = merge([...path, step]);
    step.like = v;
    return v;
  }

  /** One value, whole. */
  val<T>(b: T, m: T, t: T, c: Ctx): T {
    if (same(m, t) || same(t, b)) return m;
    if (same(m, b)) return t;
    this.clash(c, m, t);
    return m;
  }

  /** Key by key; `how` merges the keys that aren't plain values. */
  obj<T extends object>(b: T | undefined, m: T | undefined, t: T | undefined, c: Ctx, how: Partial<Record<string, (b: any, m: any, t: any, c: Ctx) => unknown>> = {}): T | undefined {
    if (same(m, t) || same(t, b)) return m;
    if (same(m, b)) return t;
    if (!m || !t) return m ?? t; // taken out by one, changed by the other
    const [bo, mo, to] = [(b ?? {}) as Obj, m as Obj, t as Obj];
    const out: Obj = {};
    for (const k of new Set([...Object.keys(mo), ...Object.keys(to)])) {
      const at = { what: c.what, path: [...c.path, k] };
      const [x, y, z] = [bo[k], mo[k], to[k]];
      const v = how[k] ? how[k]!(x, y, z, at) : isObj(y ?? z) && (y === undefined || isObj(y)) && (z === undefined || isObj(z)) ? this.obj(x as Obj, y as Obj, z as Obj, at) : this.val(x, y, z, at);
      if (v !== undefined) out[k] = v;
    }
    return out as T;
  }

  /**
   * Things with ids. `el` merges one that's in both; `keep` says which stay
   * though one of the two deleted them.
   */
  ids<T extends { id: string }>(b: T[], m: T[], t: T[], el: (b: T | undefined, m: T, t: T) => T, keep: (x: T) => boolean = () => false): { list: T[]; revived: Set<string> } {
    const [bi, mi, ti] = [b, m, t].map((l) => new Map(l.map((x) => [x.id, x])));
    const out = new Map<string, T>();
    const revived = new Set<string>();
    for (const id of new Set([...mi.keys(), ...ti.keys()])) {
      const [x, y, z] = [bi.get(id), mi.get(id), ti.get(id)];
      if (y && z) out.set(id, el(x, y, z));
      else {
        const one = (y ?? z)!;
        if (x && same(x, one) && !keep(one)) continue; // deleted
        out.set(id, one);
        if (x) revived.add(id);
      }
    }
    // The order: whoever moved things decides (me, if both did); what only
    // the other has goes after what it comes after there.
    const common = b.filter((x) => mi.has(x.id) && ti.has(x.id)).map((x) => x.id);
    const orderIn = (l: T[]) => l.filter((x) => bi.has(x.id) && common.includes(x.id)).map((x) => x.id);
    const [first, second] = same(orderIn(m), common) && !same(orderIn(t), common) ? [t, m] : [m, t];
    const order = first.map((x) => x.id).filter((id) => out.has(id));
    const placed = new Set(order);
    second.forEach((x, i) => {
      if (!out.has(x.id) || placed.has(x.id)) return;
      let at = 0;
      for (let k = i - 1; k >= 0; k--) {
        const p = order.indexOf(second[k].id);
        if (p >= 0) {
          at = p + 1;
          break;
        }
      }
      order.splice(at, 0, x.id);
      placed.add(x.id);
    });
    return { list: order.map((id) => out.get(id)!), revived };
  }

  /** Things without ids, in order: matched by likeness (0..1). */
  seq<T>(b: T[], m: T[], t: T[], like: (a: T, b: T) => number, el: (b: T | undefined, m: T, t: T) => T): T[] {
    if (same(m, t) || same(t, b)) return m;
    if (same(m, b)) return t;
    const am = align(b, m, like);
    const at = align(b, t, like);
    const insM = inserted(b.length, m, am);
    const insT = inserted(b.length, t, at);
    const out: T[] = [];
    for (let i = 0; i <= b.length; i++) {
      // Added here by both: both, mine first; the very same things once.
      const [x, y] = [insM[i], insT[i]];
      const pairs = x.length && y.length ? align(x, y, () => 0, 1) : x.map(() => -1);
      let k = 0;
      x.forEach((v, j) => {
        if (pairs[j] >= 0) {
          out.push(...y.slice(k, pairs[j]));
          k = pairs[j] + 1;
        }
        out.push(v);
      });
      out.push(...y.slice(k));
      if (i === b.length) break;
      const [v, w] = [am[i] < 0 ? undefined : m[am[i]], at[i] < 0 ? undefined : t[at[i]]];
      if (v !== undefined && w !== undefined) out.push(el(b[i], v, w));
      else if (v !== undefined && !same(v, b[i])) out.push(v);
      else if (w !== undefined && !same(w, b[i])) out.push(w);
    }
    return out;
  }

  /** Things known by where they are (chords over a line, notes). */
  keyed<T>(b: T[], m: T[], t: T[], key: (x: T) => string, el: (b: T | undefined, m: T, t: T) => T): T[] {
    if (same(m, t) || same(t, b)) return m;
    if (same(m, b)) return t;
    const [bi, mi, ti] = [b, m, t].map((l) => new Map(l.map((x) => [key(x), x])));
    const out: T[] = [];
    for (const k of new Set([...mi.keys(), ...ti.keys()])) {
      const [x, y, z] = [bi.get(k), mi.get(k), ti.get(k)];
      if (y !== undefined && z !== undefined) out.push(el(x, y, z));
      else {
        const one = (y ?? z)!;
        if (x === undefined || !same(x, one)) out.push(one);
      }
    }
    return out;
  }
}

/** For each of a, which of s it became (-1: gone), in order: the fewest changes. */
export function align<T>(a: T[], s: T[], like: (a: T, b: T) => number, least = 0): number[] {
  const out = new Array<number>(a.length).fill(-1);
  let p = 0;
  while (p < a.length && p < s.length && same(a[p], s[p])) out[p] = p++;
  let e = 0;
  while (e < a.length - p && e < s.length - p && same(a[a.length - 1 - e], s[s.length - 1 - e])) {
    out[a.length - 1 - e] = s.length - 1 - e;
    e++;
  }
  const n = a.length - p - e;
  const m = s.length - p - e;
  if (!n || !m) return out;
  const W = m + 1;
  const cost = new Float64Array((n + 1) * W);
  const pair = new Float64Array(n * m);
  for (let i = n; i >= 0; i--)
    for (let j = m; j >= 0; j--) {
      if (i === n || j === m) {
        cost[i * W + j] = n - i + (m - j);
        continue;
      }
      const sim = same(a[p + i], s[p + j]) ? 1 : Math.min(0.98, like(a[p + i], s[p + j]));
      const c = sim >= 1 ? 0 : sim < least ? Infinity : 0.05 + 1.94 * (1 - sim);
      pair[i * m + j] = c;
      cost[i * W + j] = Math.min(c + cost[(i + 1) * W + j + 1], 1 + cost[(i + 1) * W + j], 1 + cost[i * W + j + 1]);
    }
  for (let i = 0, j = 0; i < n && j < m; ) {
    const c = cost[i * W + j];
    if (c === pair[i * m + j] + cost[(i + 1) * W + j + 1]) out[p + i++] = p + j++;
    else if (c === 1 + cost[(i + 1) * W + j]) i++;
    else j++;
  }
  return out;
}

/** What's new in s, by the place in the base it comes before. */
function inserted<T>(n: number, s: T[], pairs: number[]): T[][] {
  const out: T[][] = Array.from({ length: n + 1 }, () => []);
  const from = new Map<number, number>();
  pairs.forEach((j, i) => j >= 0 && from.set(j, i));
  let gap = 0;
  s.forEach((x, j) => {
    const i = from.get(j);
    if (i === undefined) out[gap].push(x);
    else gap = i + 1;
  });
  return out;
}

/** 0..1: the share of two texts that's a common start and end. */
export function likeText(a: string, b: string): number {
  const n = Math.max(a.length, b.length);
  if (!n) return 1;
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let e = 0;
  while (e < a.length - p && e < b.length - p && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  return (p + e) / n;
}
const likeLine = (a: LyricLine, b: LyricLine) => (!a.text !== !b.text ? 0 : 0.9 * likeText(a.text, b.text) + (same(a.chords, b.chords) ? 0.1 : 0));
const likeBar = (a: string[], b: string[]) => (a.length !== b.length ? 0.4 : (0.2 + 0.8 * a.filter((x, i) => x === b[i]).length) / a.length);
const likeRiff = (a: Riff, b: Riff) => (a.inst !== b.inst ? 0.1 : (a.name ?? '') === (b.name ?? '') ? 0.9 : 0.5);

// ---- the song's parts ----

function mergeLine(g: Merger, b: LyricLine | undefined, m: LyricLine, t: LyricLine, c: Ctx): LyricLine {
  if (same(m, t)) return m;
  const base = b ?? { text: '', chords: [] };
  if (!b || (m.text !== b.text && t.text !== b.text && m.text !== t.text)) {
    // The words, two ways: mine, whole.
    return g.found(c.path, (path) => g.val(b as LyricLine, m, t, { what: `a line in ${c.what}`, path }));
  }
  // The words from whoever changed them; both's chords, over the same letters.
  const text = m.text !== base.text ? m.text : t.text;
  const over = (l: LyricLine) => (l.text === text ? l : editText(l, text));
  return g.found(c.path, (path) => {
  const chords = g.keyed<LyricChord>(
    over(base).chords,
    over(m).chords,
    over(t).chords,
    (x) => String(x.at),
    (x, y, z) => (same(x, z) ? y : same(x, y) ? z : same(y, z) ? y : g.val(x!, y, z, { what: `a chord over “${text}”`, path: [...path, 'chords', { like: y }] })),
  );
  return { text, chords: chords.sort((x, y) => x.at - y.at) };
  });
}

const noteKey = (n: RiffNote) => (n.string !== undefined ? `s${n.string}@${n.start}` : `m${n.midi}@${n.start}`);

function mergeRiff(g: Merger, b: Riff | undefined, m: Riff, t: Riff, c: Ctx): Riff {
  return g.found(c.path, (path) => {
  const at = { what: `the tab in ${c.what}`, path };
  const r = g.obj<Riff>(b, m, t, at, {
    notes: (x: RiffNote[] | undefined, y: RiffNote[], z: RiffNote[], cn: Ctx) => g.keyed(x ?? [], y, z, noteKey, (p, q, s) => g.obj(p, q, s, { what: at.what, path: [...cn.path, { like: q }] })!),
  })!;
  const end = r.bars * r.cells * 12;
  const notes = r.notes
    .filter((n) => n.start < end && (n.string === undefined || n.string <= r.tuning.length))
    .map((n) => (n.string !== undefined && n.fret !== undefined ? { ...n, midi: r.tuning[r.tuning.length - n.string] + r.capo + n.fret } : n))
    .sort((x, y) => x.start - y.start || (x.string ?? 0) - (y.string ?? 0) || x.midi - y.midi);
  return same(notes, r.notes) ? r : { ...r, notes };
  });
}

function mergeSection(g: Merger, b: Section | undefined, m: Section, t: Section): Section {
  const what = sectionLabel(m);
  const list =
    <T>(like: (a: T, b: T) => number, el: (b: T | undefined, m: T, t: T, c: Ctx) => T) =>
    (x: T[] | undefined, y: T[] | undefined, z: T[] | undefined, c: Ctx) => {
      const v = g.seq<T>(x ?? [], y ?? [], z ?? [], like, (p, q, r) => el(p, q, r, { what, path: c.path }));
      return v.length || y || z ? v : undefined;
    };
  return g.obj<Section>(b, m, t, { what: `${what}’s settings`, path: ['structure', 'sections', { id: m.id }] }, {
    name: (x, y, z, c) => g.val(x, y, z, { ...c, what: `the name of ${what}` }),
    notes: (x, y, z, c) => g.val(x, y, z, { ...c, what: `the notes on ${what}` }),
    chords: list<string[]>(likeBar, (p, q, r, c) =>
      g.found(c.path, (path) =>
        p && p.length === q.length && q.length === r.length
          ? q.map((x, i) => g.val(p[i], x, r[i], { what: `a chord in ${what}`, path: [...path, String(i)] }))
          : g.val(p as string[], q, r, { what: `a bar in ${what}`, path }),
      ),
    ),
    lyrics: list<LyricLine>(likeLine, (p, q, r, c) => mergeLine(g, p, q, r, c)),
    riffs: list<Riff>(likeRiff, (p, q, r, c) => mergeRiff(g, p, q, r, c)),
  })!;
}

const orderOf = (st: DraftStructure): ArrangeItem[] => (st.arrangement?.length ? st.arrangement : st.sections.map((s) => ({ id: s.id, section: s.id })));

type Placed = Region & { track: string };
const placed = (st: DraftStructure): Placed[] => (st.tracks ?? []).flatMap((t) => t.regions.map((r) => ({ ...r, track: t.id })));

/** One region changed by both: where it is and how it's cut as one of them has it, everyone's takes, lined up. */
function mergeRegion(g: Merger, b: Placed | undefined, m: Placed, t: Placed): Placed {
  if (same(m, t) || same(t, b)) return m;
  if (same(m, b) || !b) return b ? t : m;
  const c = { what: 'a recording on the timeline', path: ['structure', 'tracks', { id: m.track }, 'regions', { id: m.id }] as Step[] };
  const cut = (r: Placed) => [r.track, r.item, r.bar, r.tick, r.ms ?? 0, r.dur];
  const from = same(cut(m), cut(b)) ? t : m;
  if (from === m && !same(cut(t), cut(b)) && !same(cut(t), cut(m))) g.val(cut(b), cut(m), cut(t), { ...c, what: 'where a recording sits' });
  const other = from === m ? t : m;
  const keys = (r: Placed) => {
    const n = new Map<string, number>();
    return r.takes.map((k) => {
      const i = n.get(k.take) ?? 0;
      n.set(k.take, i + 1);
      return `${k.take}#${i}`;
    });
  };
  const [kb, kf, ko] = [keys(b), keys(from), keys(other)];
  // The other's takes, moved as far as the start did.
  const shared = kf.findIndex((k) => ko.includes(k));
  const shift = shared < 0 ? 0 : from.takes[shared].at - other.takes[ko.indexOf(kf[shared])].at;
  const picks = [kb[b.pick], keys(m)[m.pick], keys(t)[t.pick]];
  const pick = picks[1] !== picks[0] ? picks[1] : picks[2];
  const takes: { k: string; v: Region['takes'][number] }[] = [];
  kf.forEach((k, i) => {
    if (ko.includes(k) || !kb.includes(k) || k === pick) takes.push({ k, v: from.takes[i] });
  });
  ko.forEach((k, i) => {
    if (!kf.includes(k) && (!kb.includes(k) || k === pick)) takes.push({ k, v: { take: other.takes[i].take, at: Math.round((other.takes[i].at + shift) * 1e6) / 1e6 } });
  });
  // As many as a region holds: the oldest nobody plays go (they stay in the song's takes).
  while (takes.length > 32) takes.splice(takes.findIndex((x) => x.k !== pick), 1);
  const rest = (r: Placed) => {
    const { takes: _, pick: _p, track: _t, item: _i, bar: _b, tick: _k, ms: _m, dur: _d, ...x } = r;
    return x;
  };
  return {
    ...(g.obj(rest(b), rest(m), rest(t), c) as ReturnType<typeof rest>),
    track: from.track,
    item: from.item,
    bar: from.bar,
    tick: from.tick,
    ...(from.ms ? { ms: from.ms } : {}),
    dur: from.dur,
    takes: takes.map((x) => x.v),
    pick: Math.max(0, takes.findIndex((x) => x.k === pick)),
  };
}

function mergeStructure(g: Merger, b: DraftStructure, m: DraftStructure, t: DraftStructure): DraftStructure {
  const changed = <T extends { id: string }>(l: T[], from: T[]) => {
    const old = new Map(from.map((x) => [x.id, x]));
    return l.filter((x) => !same(x, old.get(x.id)));
  };
  // What's still needed, though one of the two may have deleted it: the
  // place of a recording that was made or moved, the section of a time
  // through that was added or changed.
  const [rb, rm, rt] = [placed(b), placed(m), placed(t)];
  const needItems = new Set([...changed(rm, rb), ...changed(rt, rb)].map((r) => r.item));
  const [ib, im, it] = [orderOf(b), orderOf(m), orderOf(t)];
  const items = [...changed(im, ib), ...changed(it, ib), ...im.filter((x) => needItems.has(x.id)), ...it.filter((x) => needItems.has(x.id))];
  const needSections = new Set(items.map((x) => x.section));
  for (const s of [...changed(m.sections, b.sections), ...changed(t.sections, b.sections)]) if (s.of) needSections.add(s.of);

  const secs = g.ids(b.sections, m.sections, t.sections, (x, y, z) => mergeSection(g, x, y, z), (s) => needSections.has(s.id));
  // A section that plays another's needs one that's there and is its own.
  const byId = new Map(secs.list.map((s) => [s.id, s]));
  const sections = secs.list.map((s) => {
    const o = s.of ? byId.get(s.of) : undefined;
    if (!s.of || (o && !o.of && o !== s)) return s;
    const src = o ?? [...m.sections, ...t.sections, ...b.sections].find((x) => x.id === s.of && !x.of);
    const { of: _, ...own } = s;
    return src && !own.chords.length && !own.lyrics.length ? { ...own, chords: src.chords, lyrics: src.lyrics } : own;
  });
  const has = new Set(sections.map((s) => s.id));

  let arrangement: ArrangeItem[] | undefined;
  let revivedItems = new Set<string>();
  if (m.arrangement?.length || t.arrangement?.length) {
    if (b.arrangement?.length && !m.arrangement?.length && same(t.arrangement, b.arrangement)) arrangement = undefined;
    else if (b.arrangement?.length && !t.arrangement?.length && same(m.arrangement, b.arrangement)) arrangement = undefined;
    else {
      // Without one of its own, a song plays its sections in order.
      const r = g.ids(ib, im, it, (x, y, z) => g.obj(x, y, z, { what: `how ${sectionLabel(byId.get(y.section) ?? ({ kind: 'other', name: '' } as Section))} is played`, path: ['structure', 'arrangement', { id: y.id }] })!, (x) => needItems.has(x.id) || secs.revived.has(x.section));
      arrangement = r.list.filter((x) => has.has(x.section));
      revivedItems = r.revived;
    }
  }
  const plays = new Set(orderOf({ ...m, sections, arrangement }).map((x) => x.id));

  const bare = (l: Track[] | undefined) => (l ?? []).map(({ regions: _, ...x }) => x);
  const regions = g.ids(rb, rm, rt, (x, y, z) => mergeRegion(g, x, y, z), (r) => revivedItems.has(r.item) || secs.revived.has(r.item)).list.filter((r) => plays.has(r.item) || !had(r, rm, rt, im, it));
  const onTracks = new Set(regions.map((r) => r.track));
  const tracks = g
    .ids(bare(b.tracks), bare(m.tracks), bare(t.tracks), (x, y, z) => g.obj(x, y, z, { what: `the settings of ${y.name || 'a track'}`, path: ['structure', 'tracks', { id: y.id }] })!, (x) => onTracks.has(x.id))
    .list.map((x) => ({ ...x, regions: regions.filter((r) => r.track === x.id).map(({ track: _, ...r }) => r as Region) }));

  const words = (l: string[] | undefined) => l ?? [];
  const bank = g.keyed(words(b.words), words(m.words), words(t.words), (w) => w.trim().toLowerCase(), (_, y) => y);
  const known = new Set(['v', 'sections', 'arrangement', 'tracks', 'words', 'jam', 'mix', 'rough']);
  const other = (s: DraftStructure) => Object.fromEntries(Object.entries(s).filter(([k]) => !known.has(k)));
  const jam = g.obj(b.jam, m.jam, t.jam, { what: 'the backing jam', path: ['structure', 'jam'] });
  const mix = g.obj(b.mix, m.mix, t.mix, { what: 'the mix', path: ['structure', 'mix'] });
  // The rough mix's own notes: nothing to ask anyone about.
  const rough = same(m.rough, b.rough) ? t.rough : m.rough;
  return {
    ...g.obj(other(b), other(m), other(t), { what: 'the song', path: ['structure'] }),
    v: 2,
    sections,
    ...(arrangement ? { arrangement } : {}),
    ...(jam ? { jam } : {}),
    ...(bank.length ? { words: bank } : {}),
    ...(tracks.length ? { tracks } : {}),
    ...(mix ? { mix } : {}),
    ...(rough ? { rough } : {}),
  };
}

/** The region's place was there for whoever has it (else it was adrift already, and stays as it is). */
const had = (r: Placed, rm: Placed[], rt: Placed[], im: ArrangeItem[], it: ArrangeItem[]) =>
  (rm.some((x) => x.id === r.id) && im.some((x) => x.id === r.item)) || (rt.some((x) => x.id === r.id) && it.some((x) => x.id === r.item));

/** Every version's bars in the time signature the song ends up in, so their chords can be compared. */
function inMeter(f: DraftFields, ts: string): DraftFields {
  if (f.time_signature === ts) return f;
  const n = beatsPerBar(ts);
  if (beatsPerBar(f.time_signature) === n) return f;
  return { ...f, structure: { ...f.structure, sections: f.structure.sections.map((s) => ({ ...s, chords: regrid(s.chords, n) })) } };
}

const WHAT: Partial<Record<keyof DraftFields, string>> = {
  title: 'the title',
  artist: 'the artist',
  key: 'the key',
  capo: 'the capo',
  bpm: 'the tempo',
  time_signature: 'the time signature',
  feel: 'the feel',
  stage: 'the stage',
};

export function mergeFields(base: DraftFields, mine: DraftFields, theirs: DraftFields): Merged {
  if (same(mine, theirs) || same(theirs, base)) return { fields: mine, clashes: [] };
  if (same(mine, base)) return { fields: theirs, clashes: [] };
  const g = new Merger();
  const out: Obj = {};
  for (const k of Object.keys(WHAT) as (keyof DraftFields)[]) out[k] = g.val<unknown>(base[k], mine[k], theirs[k], { what: WHAT[k]!, path: [k] });
  const ts = out.time_signature as string;
  const [b, m, t] = [base, mine, theirs].map((f) => inMeter(f, ts).structure);
  out.structure = mergeStructure(g, b, m, t);
  return { fields: out as unknown as DraftFields, clashes: g.clashes };
}

/**
 * Two versions with nothing known about what they started from (edits kept
 * by an app from before merging): everything that's in either stays, mine
 * where they differ.
 */
export function mergeUnknown(mine: DraftFields, theirs: DraftFields): Merged {
  const ids = <T extends { id: string }>(a: T[] | undefined, b: T[] | undefined) => (a ?? []).filter((x) => (b ?? []).some((y) => y.id === x.id));
  const [m, t] = [mine.structure, theirs.structure];
  // What both have counts as theirs before: mine is the change.
  const base: DraftFields = {
    ...theirs,
    structure: { ...t, sections: ids(t.sections, m.sections), arrangement: t.arrangement && m.arrangement ? ids(t.arrangement, m.arrangement) : t.arrangement, tracks: ids(t.tracks, m.tracks).map((x) => ({ ...x, regions: x.regions.filter((r) => placed(m).some((y) => y.id === r.id)) })) },
  };
  const r = mergeFields(base, mine, theirs);
  return { fields: r.fields, clashes: same(r.fields, theirs) ? [] : [{ what: 'the song', mine: '', theirs: '', path: [], value: null, was: null }] };
}

/** Puts their version of a clash in. False when it's not there any more. */
export function takeTheirs(f: DraftFields, c: Clash): boolean {
  if (!c.path.length) return false;
  let at: unknown = f;
  const find = (x: unknown, s: Step): string | number => {
    if (typeof s === 'string') return Array.isArray(x) ? Number(s) : s;
    if (!Array.isArray(x)) return -1;
    return 'id' in s ? x.findIndex((y) => y?.id === s.id) : x.findIndex((y) => same(y, s.like) || (isObj(s.like) && isObj(y) && !!s.like.text && y.text === s.like.text));
  };
  for (const s of c.path.slice(0, -1)) {
    at = (at as Obj | undefined)?.[find(at, s) as string];
    if (at === undefined || at === null) return false;
  }
  const k = find(at, c.path[c.path.length - 1]);
  if (k === -1 || (Array.isArray(at) && at[k as number] === undefined)) return false;
  if (c.what === 'where a recording sits') {
    const [, item, bar, tick, ms, dur] = c.value as [string, string, number, number, number, number];
    Object.assign((at as Obj)[k] as Region, { item, bar, tick, ms: ms || undefined, dur });
  } else if (c.value === undefined) delete (at as Obj)[k];
  else (at as Obj)[k] = JSON.parse(JSON.stringify(c.value));
  return true;
}

function say(v: unknown): string {
  if (v === undefined || v === null || v === '') return 'nothing';
  if (typeof v === 'boolean') return v ? 'on' : 'off';
  if (typeof v === 'number') return String(Math.round(v * 100) / 100);
  if (typeof v === 'string') return v;
  if (Array.isArray(v) && v.every((x) => typeof x === 'string')) return v.filter(Boolean).join(' ') || 'an empty bar';
  if (isObj(v) && typeof v.text === 'string') return v.text || 'an empty line';
  if (isObj(v) && typeof v.chord === 'string') return v.chord;
  return '';
}
