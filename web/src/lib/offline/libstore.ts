// The offline copy's library index: every song the person can see, as one
// small row each (see libindex.ts), kept in IndexedDB in shards so a change
// rewrites a few small values rather than one big one. Brought up to date
// from GET /api/library/sync: everything the first time (or after a restore,
// or when too old for the tombstones the server keeps), then only rows that
// changed, the songs gone, and — when what the person can see changed (a
// band joined or left, a share taken back) — the ids still there.
//
// A shard holds a range of ids, so a song's versions (imported one after
// another) sit together and their shared group id is written once.

import type { GroupRef, LibrarySyncPage, Person } from '../api';
import { decodeIds, fromWire, rowId, type Row } from '../libindex';
import type { KV } from './kv';

/** Ids per shard: some 3,000 songs, ~300 KB, in a big library. */
export const SHARD_IDS = 4096;
const META = 'lib:meta';
const shardKey = (n: number) => `lib:${n}`;
const shardOf = (id: number) => Math.floor(id / SHARD_IDS);

export interface IndexState {
  epoch: string;
  /** Changes up to this one are in the copy. */
  rev: number;
  /** What the person could see, as the server summed it up. */
  sig: string;
  people: Record<string, Person>;
  groups: GroupRef[];
  total: number;
  /** The shards saved. */
  shards?: number[];
}

export interface Index {
  rows: Map<number, Row>;
  state: IndexState | null;
}

export type FetchPage = (p: { epoch: string; since: number; sig: string; after?: number; full?: boolean; vis?: boolean }) => Promise<LibrarySyncPage>;

export interface SyncResult {
  /** Started again from nothing. */
  full: boolean;
  changed: Set<number>;
  removed: Set<number>;
  pages: number;
}

/**
 * A shard as saved: rows by id, artist and type as indexes into its own
 * tables (as on the wire), and the group id 0 when it's the row before's
 * (-1 for none).
 */
interface Shard {
  n: string[];
  t: string[];
  r: unknown[][];
}

export function packShard(rows: Row[]): Shard {
  const names = new Map<string, number>();
  const types = new Map<string, number>();
  const at = (m: Map<string, number>, v: string) => m.get(v) ?? (m.set(v, m.size), m.size - 1);
  let gid = -2;
  const r = rows
    .slice()
    .sort((a, b) => rowId(a) - rowId(b))
    .map((x) => {
      const y = x.slice();
      const g = (x[1] as number) || 0;
      y[1] = g === gid ? 0 : g === 0 ? -1 : g;
      gid = g;
      y[3] = at(names, (x[3] as string) ?? '');
      y[4] = at(types, (x[4] as string) ?? '');
      return y;
    });
  return { n: [...names.keys()], t: [...types.keys()], r };
}

export function unpackShard(s: Shard): Row[] {
  let gid = 0;
  return s.r.map((w) => {
    const r = fromWire(w, s.n, s.t);
    const g = r[1] as number;
    gid = g === 0 ? gid : g === -1 ? 0 : g;
    r[1] = gid;
    return r;
  });
}

/** The saved index (empty if none). */
export async function loadIndex(kv: KV): Promise<Index> {
  const state = (await kv.get<IndexState>(META)) ?? null;
  const rows = new Map<number, Row>();
  if (!state) return { rows, state };
  const shards = await Promise.all((state.shards ?? []).map((n) => kv.get<Shard>(shardKey(n))));
  for (const s of shards) if (s) for (const r of unpackShard(s)) rows.set(rowId(r), r);
  return { rows, state };
}

/**
 * Brings `idx` up to date (in place) from the server, page by page. Throws
 * if a page fails; `idx` is then unchanged (pages are applied together at
 * the end), so a sync cut short starts over next time.
 */
export async function syncIndex(idx: Index, fetchPage: FetchPage): Promise<SyncResult> {
  const st = idx.state;
  const base = { epoch: st?.epoch ?? '', since: st?.rev ?? 0, sig: st?.sig ?? '' };
  const first = await fetchPage({ ...base, full: !st });
  const pages = [first];
  let p = first;
  while (p.more) {
    p = await fetchPage({ ...base, after: p.after, full: first.full, vis: first.vis });
    pages.push(p);
  }
  const changed = new Set<number>();
  const removed = new Set<number>();
  const rows = first.full ? new Map<number, Row>() : idx.rows;
  if (first.full) for (const id of idx.rows.keys()) removed.add(id);
  for (const id of first.gone) if (rows.delete(id)) removed.add(id);
  if (first.vis && first.ids !== undefined) {
    const keep = decodeIds(first.ids);
    for (const id of rows.keys())
      if (!keep.has(id)) {
        rows.delete(id);
        removed.add(id);
      }
  }
  for (const pg of pages)
    for (const w of pg.rows) {
      const r = fromWire(w, pg.names, pg.types);
      const id = rowId(r);
      rows.set(id, r);
      removed.delete(id);
      changed.add(id);
    }
  idx.rows = rows;
  // The first page's revision: anything that changed while paging is
  // after it, so the next sync gets it.
  idx.state = { epoch: first.epoch, rev: first.rev, sig: first.sig, people: p.people, groups: p.groups, total: rows.size };
  return { full: first.full, changed, removed, pages: pages.length };
}

/** Saves the index: every shard after a full sync, otherwise those with changes. */
export async function saveIndex(kv: KV, idx: Index, res: SyncResult | null): Promise<void> {
  if (!idx.state) return;
  const before = new Set(idx.state.shards ?? []);
  const now = new Set<number>();
  for (const id of idx.rows.keys()) now.add(shardOf(id));
  const dirty = new Set<number>();
  if (!res || res.full) for (const n of [...before, ...now]) dirty.add(n);
  else for (const id of [...res.changed, ...res.removed]) dirty.add(shardOf(id));
  const shards = new Map<number, Row[]>([...dirty].map((n) => [n, []]));
  for (const [id, r] of idx.rows) shards.get(shardOf(id))?.push(r);
  for (const [n, list] of shards) {
    if (list.length) await kv.put(shardKey(n), packShard(list));
    else await kv.del(shardKey(n));
  }
  idx.state.shards = [...now].sort((a, b) => a - b);
  await kv.put(META, idx.state);
}

/** Changes one saved row (a star toggled, a song saved here) and writes its shard. */
export async function putRow(kv: KV, idx: Index, r: Row): Promise<void> {
  idx.rows.set(rowId(r), r);
  await saveIndex(kv, idx, { full: false, changed: new Set([rowId(r)]), removed: new Set(), pages: 0 });
}

/** Roughly how many bytes the saved index takes (its shards' JSON). */
export function indexBytes(idx: Index): number {
  const shards = new Map<number, Row[]>();
  for (const [id, r] of idx.rows) (shards.get(shardOf(id)) ?? shards.set(shardOf(id), []).get(shardOf(id))!).push(r);
  let n = 0;
  for (const s of shards.values()) n += JSON.stringify(packShard(s)).length;
  return n;
}
