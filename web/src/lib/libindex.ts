// The compact library index an offline copy keeps (one small row per song,
// no text; see GET /api/library/sync and offline/libstore.ts), and the
// library worked out from it the way the server does (libindex.go,
// libparts.go): rows per version group, filters, sorts, the A–Z sections,
// the version a row opens. Pure functions, tested against the server's
// fixture (testdata/library-parity.json).

import type { GroupRef, LibraryQuery, LibraryRow, LibrarySection, Person, Song } from './api';
import { canonicalType, partOf, typeKind, versionScore, type Part } from './parts';

/**
 * One song, as stored: [id, gid, title, artist, type, rev, created, flags,
 * owner, artist_id, opened, key, capo, version, rating, votes, band ids].
 * Trailing defaults may be missing. (No UG song id: the group id says which
 * songs are versions of one.) owner 0 = mine; times are
 * unix seconds; version 0 = none; rating -1 = none.
 */
export type Row = unknown[];

export const F_FAV = 1;
export const F_FRIEND = 2;
export const F_DIRECT = 4;
export const F_SHARED = 8;
export const F_FILE = 16;
/** A notebook draft (Write), not a finished song yet. */
export const F_DRAFT = 32;

const num = (r: Row, i: number) => (r[i] as number | undefined) ?? 0;
const str = (r: Row, i: number) => (r[i] as string | undefined) ?? '';

export const rowId = (r: Row) => num(r, 0);
export const rowGid = (r: Row) => num(r, 1);
export const rowTitle = (r: Row) => str(r, 2);
export const rowArtist = (r: Row) => str(r, 3);
export const rowType = (r: Row) => str(r, 4);
export const rowRev = (r: Row) => num(r, 5);
export const rowCreated = (r: Row) => num(r, 6);
export const rowFlags = (r: Row) => num(r, 7);
export const rowOwner = (r: Row) => num(r, 8);
export const rowArtistId = (r: Row) => num(r, 9);
export const rowOpened = (r: Row) => num(r, 10);
export const rowKey = (r: Row) => str(r, 11);
export const rowCapo = (r: Row) => num(r, 12);
export const rowVersion = (r: Row) => num(r, 13);
export const rowVotes = (r: Row) => num(r, 15);
export const rowVia = (r: Row) => (r[16] as number[] | undefined) ?? [];
export function rowRating(r: Row): number | null {
  const v = r[14] as number | undefined;
  return !rowVotes(r) || v == null || v === -1 ? null : v;
}

/** A row off the wire: artist and type are indexes into the page's tables. */
export function fromWire(r: unknown[], names: string[], types: string[]): Row {
  const out = r.slice();
  while (out.length < 5) out.push(0);
  out[3] = names[(out[3] as number) ?? 0] ?? '';
  out[4] = types[(out[4] as number) ?? 0] ?? '';
  return out;
}

/** Sets or clears a flag (a favourite starred here, before the next sync). */
export function withFlag(r: Row, flag: number, on: boolean): Row {
  const out = r.slice();
  while (out.length < 8) out.push(0);
  out[7] = on ? num(r, 7) | flag : num(r, 7) & ~flag;
  return out;
}

// ---- Folding, sorting (libparts.go) ----

const FOLD: Record<string, string> = {};
for (const [to, from] of Object.entries({
  a: 'àáâãäåāăą',
  c: 'çćĉċč',
  d: 'ďđ',
  e: 'èéêëēĕėęě',
  g: 'ĝğġģ',
  h: 'ĥħ',
  i: 'ìíîïĩīĭįı',
  j: 'ĵ',
  k: 'ķ',
  l: 'ĺļľŀł',
  n: 'ñńņňŉ',
  o: 'òóôõöøōŏő',
  r: 'ŕŗř',
  s: 'śŝşš',
  t: 'ţťŧ',
  u: 'ùúûüũūŭůűų',
  w: 'ŵ',
  y: 'ýÿŷ',
  z: 'źżž',
  ss: 'ß',
  ae: 'æ',
  oe: 'œ',
  th: 'þ',
}))
  for (const c of from) FOLD[c] = to;

/** Lowercase without accents: how titles and artists are searched and sorted. */
export function libFold(s: string): string {
  const lower = s.toLowerCase();
  // eslint-disable-next-line no-control-regex
  if (/^[\x00-\x7f]*$/.test(lower)) return lower;
  let out = '';
  for (const c of lower) out += FOLD[c] ?? c;
  return out;
}

/** The A–Z scrubber's letter: a–z, or '#' for the rest (sorted last). */
export function sortSection(fold: string): string {
  const c = fold.charCodeAt(0);
  return c >= 97 && c <= 122 ? fold[0] : '#';
}

/** Letters first, then the rest; then by UTF-8 bytes, as the server compares. */
export function sortCompare(a: string, b: string): number {
  const ha = sortSection(a) === '#';
  const hb = sortSection(b) === '#';
  if (ha !== hb) return ha ? 1 : -1;
  if (a === b) return 0;
  return byteCompare(a, b);
}

const enc = new TextEncoder();
function byteCompare(a: string, b: string): number {
  // Code units order like UTF-8 bytes below U+D800 (nearly every title).
  let i = 0;
  const n = Math.min(a.length, b.length);
  while (i < n && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  if (i === n) return a.length - b.length;
  const x = a.charCodeAt(i);
  const y = b.charCodeAt(i);
  if (x < 0xd800 && y < 0xd800) return x - y;
  const ea = enc.encode(a.slice(i));
  const eb = enc.encode(b.slice(i));
  for (let j = 0; j < Math.min(ea.length, eb.length); j++) if (ea[j] !== eb[j]) return ea[j] - eb[j];
  return ea.length - eb.length;
}

// ---- The version a row opens (libparts.go, parts.ts) ----

const NONE = 1 << 30;
interface V {
  r: Row;
  id: number;
  part: Part;
  kind: string;
  canon: string;
  score: number;
  votes: number;
  version: number;
}

function better(a: V, b: V): boolean {
  if (a.score !== b.score) return a.score > b.score;
  if (a.votes !== b.votes) return a.votes > b.votes;
  if (a.version !== b.version) return a.version < b.version;
  return a.id < b.id;
}

function bestOf(list: V[]): V | null {
  let best: V | null = null;
  for (const v of list) if (!best || better(v, best)) best = v;
  return best;
}

function bestForPart(vs: V[], p: Part): V | null {
  const list = vs.filter((v) => v.part === p);
  if (!list.length) return null;
  if (p === 'guitar')
    for (const k of ['chords', 'tab', 'score']) {
      const of = list.filter((v) => v.kind === k);
      if (of.length) return bestOf(of);
    }
  return bestOf(list);
}

const PART_ORDER: Part[] = ['guitar', 'bass', 'ukulele', 'drums'];

function openVersion(vs: V[], pref: Part | ''): V | null {
  if (pref) {
    const v = bestForPart(vs, pref);
    if (v) return v;
  }
  for (const p of PART_ORDER) {
    const v = bestForPart(vs, p);
    if (v) return v;
  }
  return null;
}

const vOf = (r: Row): V => {
  const type = rowType(r);
  const version = rowVersion(r);
  return {
    r,
    id: rowId(r),
    part: partOf(type),
    kind: typeKind(type),
    canon: canonicalType(type),
    score: versionScore({ rating: rowRating(r), votes: rowVotes(r) }),
    votes: rowVotes(r),
    version: version || NONE,
  };
};

/**
 * Which version a group opens, for an instrument and a type filter (null:
 * the type filter hides the row). Mirrors makeRow in libindex.go.
 */
export function pickOpen(rows: Row[], pref: Part | '', type = ''): Row | null {
  const vs = rows.map(vOf);
  let open = openVersion(vs, pref);
  if (type) {
    const t = canonicalType(type);
    const of = vs.filter((v) => v.canon === t);
    if (!of.length) return null;
    if (!open || !of.includes(open)) open = bestOf(of);
  }
  return open?.r ?? null;
}

// ---- The library from the index ----

export interface OfflineContext {
  me: number;
  people: Record<string, Person>;
  groups: Map<number, GroupRef>;
  /** The person's instrument: which version a row opens. */
  pref: Part | '';
}

export interface OfflineList {
  rows: LibraryRow[];
  versions: number;
  sections: LibrarySection[];
}

const scopeOk = (r: Row, scope: LibraryQuery['scope']) => {
  const mine = rowOwner(r) === 0;
  switch (scope) {
    case 'all':
      return true;
    case 'shared':
      return (rowFlags(r) & F_DIRECT) !== 0;
    case 'groups':
      return !mine && rowVia(r).length > 0;
    case 'friends':
      return !mine && (rowFlags(r) & F_FRIEND) !== 0;
  }
  return mine;
};

const iso = (sec: number) => (sec ? new Date(sec * 1000).toISOString().replace('.000Z', 'Z') : '');

/** A library row (the shape the server sends) for a group's versions. */
export function libraryRow(vs: Row[], open: Row, ctx: OfflineContext): LibraryRow {
  let added = 0;
  let opened = 0;
  const favs: number[] = [];
  for (const r of vs) {
    added = Math.max(added, rowCreated(r));
    opened = Math.max(opened, rowOpened(r));
    if (rowFlags(r) & F_FAV) favs.push(rowId(r));
  }
  const mine = rowOwner(open) === 0;
  const row: LibraryRow = {
    group: 'g' + rowGid(open),
    id: rowId(open),
    title: rowTitle(open),
    artist: rowArtist(open),
    artist_id: rowArtistId(open) || null,
    type: rowType(open),
    key: rowKey(open),
    capo: rowCapo(open),
    format: rowFlags(open) & F_FILE ? 'file' : 'ug',
    mine,
    types: vs.map(rowType),
    favorite: favs.length > 0,
    added: iso(added),
    opened: opened ? iso(opened) : null,
  };
  if (favs.length) row.fav_ids = favs;
  if (mine && rowFlags(open) & F_SHARED) row.shared = true;
  if (rowFlags(open) & F_DRAFT) row.draft = true;
  if (!mine) {
    const o = rowOwner(open);
    row.owner = ctx.people[String(o)] ?? { id: o, username: '', display_name: 'someone' };
    const via = rowVia(open)
      .map((g) => ctx.groups.get(g))
      .filter((g): g is GroupRef => !!g);
    if (via.length) row.via_groups = via;
    if (rowFlags(open) & F_FRIEND) row.via_friend = true;
  }
  return row;
}

interface Keyed {
  row: LibraryRow;
  n1: number;
  n2: number;
  s1: string;
  s2: string;
  key: number;
}

/**
 * The library as the server lists it, from the saved index: one row per
 * song (group), filtered and sorted. Groups by the server's group ids, so
 * the two agree; songs written offline (no group yet) are a row each.
 */
export function offlineLibrary(rows: Iterable<Row>, q: LibraryQuery, ctx: OfflineContext): OfflineList {
  const groups = new Map<number, Row[]>();
  for (const r of rows) {
    if (!scopeOk(r, q.scope)) continue;
    const g = rowGid(r) || -rowId(r);
    const list = groups.get(g);
    if (list) list.push(r);
    else groups.set(g, [r]);
  }
  const terms = libFold(q.q ?? '')
    .split(/\s+/)
    .filter(Boolean);
  const instr = (q.instrument ?? '') as Part | '';
  const out: Keyed[] = [];
  let versions = 0;
  for (const [g, vs] of groups) {
    if (q.artist && rowArtistId(vs[0]) !== q.artist) continue;
    if (q.favorite && !vs.some((r) => rowFlags(r) & F_FAV)) continue;
    if (terms.length && !vs.some((r) => terms.every((t) => libFold(rowTitle(r)).includes(t) || libFold(rowArtist(r)).includes(t)))) continue;
    let open = pickOpen(vs, ctx.pref, q.type ?? '');
    if (open && instr) open = bestForPart(vs.map(vOf), instr)?.r ?? null;
    if (!open) continue;
    const k: Keyed = { row: libraryRow(vs, open, ctx), n1: 0, n2: 0, s1: '', s2: '', key: g };
    const created = Math.max(...vs.map(rowCreated));
    const opened = Math.max(...vs.map(rowOpened));
    switch (q.sort) {
      case 'title':
        k.s1 = libFold(rowTitle(open));
        k.s2 = libFold(rowArtist(open));
        break;
      case 'artist':
        k.s1 = libFold(rowArtist(open));
        k.s2 = libFold(rowTitle(open));
        break;
      case 'opened':
        k.n1 = opened;
        k.n2 = created;
        break;
      case 'played':
        k.n1 = 0; // plays aren't in the offline copy: by last opened
        k.n2 = opened;
        break;
      default:
        k.n1 = created;
    }
    versions += vs.length;
    out.push(k);
  }
  out.sort((a, b) => b.n1 - a.n1 || b.n2 - a.n2 || sortCompare(a.s1, b.s1) || sortCompare(a.s2, b.s2) || a.key - b.key);
  const sections: LibrarySection[] = [];
  if (q.sort === 'title' || q.sort === 'artist') {
    let last = '';
    out.forEach((k, i) => {
      const sec = sortSection(k.s1);
      if (i === 0 || sec !== last) sections.push({ label: sec === '#' ? '#' : sec.toUpperCase(), index: i });
      last = sec;
    });
  }
  return { rows: out.map((k) => k.row), versions, sections };
}

/** Counts per chip, from the saved index (like GET /api/library/facets). */
export function offlineFacets(rows: Iterable<Row>) {
  const scopes: Record<string, Set<number>> = { mine: new Set(), shared: new Set(), groups: new Set(), friends: new Set(), all: new Set(), fav: new Set() };
  const types = new Map<string, Set<number>>();
  for (const r of rows) {
    const g = rowGid(r) || -rowId(r);
    scopes.all.add(g);
    for (const sc of ['mine', 'shared', 'groups', 'friends'] as const) if (scopeOk(r, sc)) scopes[sc].add(g);
    if (rowFlags(r) & F_FAV) scopes.fav.add(g);
    if (rowOwner(r) === 0) {
      const t = canonicalType(rowType(r));
      if (t) (types.get(t) ?? types.set(t, new Set()).get(t)!).add(g);
    }
  }
  return {
    scopes: Object.fromEntries(Object.entries(scopes).map(([k, v]) => [k, v.size])),
    versions: {},
    types: [...types].map(([id, s]) => ({ id, count: s.size })).sort((a, b) => (a.id < b.id ? -1 : 1)),
    instruments: [],
  };
}

/**
 * A song as the rest of the app knows it, from its index row: for offline
 * search, artist pages and the home screen. No text, and only the fields
 * the index has (the person's other settings are on the saved copy).
 */
export function rowSong(r: Row, ctx: Pick<OfflineContext, 'me' | 'people' | 'groups'>): Song {
  const mine = rowOwner(r) === 0;
  const owner = mine ? ctx.me : rowOwner(r);
  const via = rowVia(r)
    .map((g) => ctx.groups.get(g))
    .filter((g): g is GroupRef => !!g);
  return {
    id: rowId(r),
    owner_id: owner,
    ug_id: null,
    title: rowTitle(r),
    artist: rowArtist(r),
    type: rowType(r),
    key: rowKey(r),
    capo: rowCapo(r),
    tuning: '',
    tuning_name: '',
    difficulty: '',
    rating: rowRating(r),
    votes: rowVotes(r) || null,
    format: rowFlags(r) & F_FILE ? 'file' : 'ug',
    source_url: '',
    created_at: iso(rowCreated(r)),
    updated_at: '',
    artist_id: rowArtistId(r) || null,
    ug_song_id: null,
    version: rowVersion(r) || null,
    bpm: null,
    time_signature: '',
    duration_sec: null,
    bpm_source: '',
    bpm_checked_at: null,
    favorite: (rowFlags(r) & F_FAV) !== 0,
    transpose: 0,
    scroll_speed: 0,
    my_capo: null,
    instrument: null,
    notes: '',
    last_opened_at: rowOpened(r) ? iso(rowOpened(r)) : null,
    scroll_mode: '',
    scroll_nudge: 0,
    bars_per_line: null,
    simplify: '',
    view_mode: '',
    access: mine ? 'owner' : 'view',
    owner: mine ? { id: ctx.me, username: '', display_name: '' } : (ctx.people[String(owner)] ?? { id: owner, username: '', display_name: '' }),
    share_count: rowFlags(r) & F_SHARED ? 1 : 0,
    via_groups: via.length ? via : undefined,
    via_friend: (rowFlags(r) & F_FRIEND) !== 0 || undefined,
    group_key: 'g' + rowGid(r),
    draft: (rowFlags(r) & F_DRAFT) !== 0 || undefined,
  };
}

/** The ids of a sync page's `ids`: base-36 deltas. */
export function decodeIds(s: string): Set<number> {
  const out = new Set<number>();
  let id = 0;
  if (!s) return out;
  for (const d of s.split(',')) {
    id += parseInt(d, 36);
    out.add(id);
  }
  return out;
}

/**
 * Which songs an offline copy keeps the text of, best first: songs in
 * setlists, then mine and those shared with me before ones a band's or a
 * friend's library brings, score files nobody opened last, then by last
 * opened and added.
 */
export function keepOrder(rows: Row[], inLists: Set<number>, max: number): Row[] {
  const fromBand = (r: Row) => rowOwner(r) !== 0 && (rowVia(r).length > 0 || (rowFlags(r) & F_FRIEND) !== 0) && !(rowFlags(r) & F_DIRECT);
  const dormant = (r: Row) => (rowFlags(r) & F_FILE) !== 0 && !rowOpened(r) && !(rowFlags(r) & F_FAV) && !inLists.has(rowId(r));
  return rows
    .slice()
    .sort(
      (a, b) =>
        Number(inLists.has(rowId(b))) - Number(inLists.has(rowId(a))) ||
        Number(dormant(a)) - Number(dormant(b)) ||
        Number(fromBand(a)) - Number(fromBand(b)) ||
        rowOpened(b) - rowOpened(a) ||
        rowCreated(b) - rowCreated(a),
    )
    .slice(0, max);
}

const unix = (s: string | null | undefined) => (s ? Math.floor((Date.parse(s) || 0) / 1000) : 0);

/**
 * A song's index row, from the song (one saved here, written offline, or
 * the server's answer after a change). What the song can't say — its group
 * and revision, a direct share — comes from the row it replaces, if any.
 */
export function songRow(s: Song, me: number, prev?: Row): Row {
  const mine = s.owner_id === me;
  let flags = prev ? rowFlags(prev) & F_DIRECT : 0;
  if (s.favorite) flags |= F_FAV;
  if (s.via_friend) flags |= F_FRIEND;
  if (mine && s.share_count > 0) flags |= F_SHARED;
  if (s.format === 'file') flags |= F_FILE;
  if (s.draft) flags |= F_DRAFT;
  const r: Row = [
    s.id,
    prev ? rowGid(prev) : 0,
    s.title,
    s.artist,
    s.type,
    prev ? rowRev(prev) : 0,
    unix(s.created_at),
    flags,
    mine ? 0 : s.owner_id,
    s.artist_id ?? 0,
    unix(s.last_opened_at),
    s.key,
    s.capo,
    s.version ?? 0,
    s.votes ? (s.rating ?? -1) : 0,
    s.votes ?? 0,
  ];
  if (s.via_groups?.length && !mine) r.push(s.via_groups.map((g) => g.id));
  return r;
}
