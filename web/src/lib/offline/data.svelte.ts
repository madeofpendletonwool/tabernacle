// The app's offline copy of a person's library, and the reads and writes
// that go through it.
//
// Reads are stale-while-revalidate: the saved copy shows at once, then the
// server's answer replaces it (and is saved) when there is one. Offline, the
// saved copy is all there is. Writes that can wait (settings, sheet edits,
// new songs) are queued while offline and replayed later; see queue.ts.
//
// Everything lives in one IndexedDB database per user. Signing out deletes
// it. An expired session doesn't: the person keeps reading, and signs in
// again to sync.

import {
  api,
  ApiError,
  hooks,
  isNetworkError,
  type FeedPage,
  type FriendsOverview,
  type Group,
  type GroupDetail,
  type GroupLibrary,
  type HomeData,
  type LibraryQuery,
  type Person,
  type Profile,
  type Recommendations,
  type Setlist,
  type Song,
  type SongPatch,
  songFileUrl,
} from '../api';
import { auth, forgetUser, rememberUser, PENDING_LOGOUT, type User } from '../auth.svelte';
import { dbName, deleteIDB, openIDB, type KV } from './kv';
import { flushDrafts, forgetDrafts, pendingDrafts, pendingTakes } from '../write/drafts.svelte';
import { session } from '../write/session/session.svelte';
import { groupVersions, otherVersions, type Artist, type ArtistDetail } from '../artists';
import { homeFromSaved, refreshSaved } from '../home';
import {
  F_FAV,
  keepOrder,
  offlineFacets,
  offlineLibrary,
  rowArtistId,
  rowGid,
  rowId,
  rowRev,
  rowSong,
  songRow,
  withFlag,
  type OfflineList,
  type Row,
} from '../libindex';
import { indexBytes, loadIndex, putRow, saveIndex, syncIndex, type Index } from './libstore';
import type { Part } from '../parts';
import {
  enqueue,
  findTemp,
  nextTempId,
  overlayList,
  overlaySong,
  replay,
  splitPatch,
  type NewSong,
  type Notice,
  type Op,
} from './queue';

/** Songs kept for offline use, at most. */
export const MAX_SONGS = 2000;
const CONCURRENCY = 4;
const RESYNC_MS = 10 * 60_000;
const STALE_MS = 5 * 60_000;
const PROBE_MS = 15_000;
const MAX_NOTICES = 20;

interface Meta {
  lastSync: number;
  /** Songs whose text is saved. */
  saved?: number;
  notices: Notice[];
  /** Temporary ids of songs written offline → their real ids. */
  idmap: Record<string, number>;
  lastTemp: number;
  /** The library index's size (JSON bytes), last sync. */
  indexBytes?: number;
}

export const net = $state({
  /** The server answered the last time we asked. */
  online: typeof navigator === 'undefined' ? true : navigator.onLine,
  /** Signed out on the server, but still reading the saved copy. */
  sessionExpired: false,
  syncing: false,
  progress: null as { done: number; total: number } | null,
  lastSync: 0,
  saved: 0,
  pending: 0,
  notices: [] as Notice[],
  /** A saved copy exists for this user. */
  hasCopy: false,
  /** Bumped when a sync or replay changed the saved copy; open lists reload. */
  revision: 0,
});

/** Whether actions that need the server should be offered. */
export const canReachServer = () => net.online && !net.sessionExpired;

let kv: KV | null = null;
let kvUser = 0;
let opening: Promise<KV | null> | null = null;
let queue: Op[] = [];
let meta: Meta = { lastSync: 0, notices: [], idmap: {}, lastTemp: 0 };

function me(): Person {
  const u = auth.user!;
  return { id: u.id, username: u.username, display_name: u.display_name };
}

async function db(): Promise<KV | null> {
  const uid = auth.user?.id ?? 0;
  if (!uid || typeof indexedDB === 'undefined') return null;
  if (kv && kvUser === uid) return kv;
  if (opening && kvUser === uid) return opening;
  kvUser = uid;
  opening = (async () => {
    try {
      const k = await openIDB(dbName(uid));
      if (kvUser !== uid) return null;
      queue = (await k.get<Op[]>('queue')) ?? [];
      meta = { lastSync: 0, notices: [], idmap: {}, lastTemp: 0, ...((await k.get<Meta>('meta')) ?? {}) };
      net.pending = queue.length;
      net.lastSync = meta.lastSync;
      net.saved = meta.saved ?? 0;
      net.notices = meta.notices;
      net.hasCopy = meta.lastSync > 0;
      kv = k;
      return k;
    } catch {
      return null; // private mode without IndexedDB: online-only
    } finally {
      opening = null;
    }
  })();
  return opening;
}

async function saveMeta() {
  await (await db())?.put('meta', meta);
  net.lastSync = meta.lastSync;
  net.notices = meta.notices;
}

async function saveQueue(q: Op[]) {
  queue = q;
  net.pending = q.length;
  await (await db())?.put('queue', q);
}

const statusOf = (e: unknown) => (e instanceof ApiError ? e.status : 0);
const offlineError = () => new Error("You're offline, and this hasn't been saved on this device yet.");

/** The real id of a song written offline, once it has synced. */
export function realId(id: number): number {
  return id < 0 ? (meta.idmap[id] ?? id) : id;
}

// ---- Keeping cached copies in step ----

/** Saves a server copy of a song, and its entry in the song list. */
async function putSong(s: Song) {
  const k = await db();
  if (!k) return;
  if (s.content !== undefined) await k.put('song:' + s.id, s);
  const list = await k.get<Song[]>('songs');
  if (list) {
    // List entries are what the server's list gives: no text, no patterns.
    const { content: _, patterns: _p, patterns_source: _ps, ...entry } = s;
    const i = list.findIndex((x) => x.id === s.id);
    if (i >= 0) list[i] = entry;
    else list.unshift(entry);
    await k.put('songs', list);
  }
  // And its row in the library index, so the library shows the change offline.
  const idx = await libIndex();
  if (idx?.state) await putRow(k, idx, songRow(s, me().id, idx.rows.get(s.id)));
}

// ---- The library index (every song I can see, a small row each) ----

let index: Index | null = null;
let indexUser = 0;
let indexLoading: Promise<Index | null> | null = null;

/** The saved library index, read once per person. */
async function libIndex(): Promise<Index | null> {
  const k = await db();
  if (!k) return null;
  if (index && indexUser === kvUser) return index;
  if (indexLoading && indexUser === kvUser) return indexLoading;
  indexUser = kvUser;
  const uid = kvUser;
  indexLoading = loadIndex(k)
    .then((i) => {
      if (uid !== kvUser) return null;
      index = i;
      return i;
    })
    .catch(() => null)
    .finally(() => (indexLoading = null));
  return indexLoading;
}

/** The index's rows with what's queued here on top: stars, settings, songs written offline. */
function overlaidRows(idx: Index): Iterable<Row> {
  if (!queue.length) return idx.rows.values();
  const out = new Map(idx.rows);
  const who = me();
  for (const s of overlayList([], queue, who)) out.set(s.id, songRow(s, who.id));
  for (const o of queue) {
    if (o.kind !== 'prefs' || o.patch.favorite === undefined) continue;
    const r = out.get(realId(o.songId));
    if (r) out.set(rowId(r), withFlag(r, F_FAV, o.patch.favorite));
  }
  return out.values();
}

function indexContext(idx: Index, pref: Part | '' = '') {
  return { me: me().id, people: idx.state?.people ?? {}, groups: new Map((idx.state?.groups ?? []).map((g) => [g.id, g])), pref };
}

/**
 * The library from the saved index, as GET /api/library would list it (all
 * of it: the page virtualises), with counts for the chips. Null with no
 * saved index (never synced on this device).
 */
export async function offlineLibraryList(
  q: LibraryQuery,
  pref: Part | '',
): Promise<{ list: OfflineList; facets: ReturnType<typeof offlineFacets> } | null> {
  const idx = await libIndex();
  if (!idx?.state) return null;
  const rows = [...overlaidRows(idx)];
  return { list: offlineLibrary(rows, q, indexContext(idx, pref)), facets: offlineFacets(rows) };
}

/** Songs from the index (no text), for ids given or all; saved copies' entries where there are. */
async function indexSongs(filter?: (r: Row) => boolean): Promise<Song[]> {
  const k = await db();
  const idx = await libIndex();
  if (!k || !idx?.state) return [];
  const saved = new Map(((await k.get<Song[]>('songs')) ?? []).map((s) => [s.id, s]));
  const ctx = indexContext(idx);
  const out: Song[] = [];
  for (const r of overlaidRows(idx)) {
    if (filter && !filter(r)) continue;
    const s = saved.get(rowId(r));
    out.push(s ? { ...s, group_key: 'g' + rowGid(r) } : rowSong(r, ctx));
  }
  return out.map((s) => overlaySong(s, queue));
}

// ---- Reads ----

type OnData<T> = (value: T, fromCache: boolean) => void;

/**
 * Shows the saved copy (if any) at once, then the server's (if reachable).
 * Rejects only when there's nothing to show.
 */
async function swr<T>(
  key: string,
  fetcher: () => Promise<T>,
  view: (raw: T) => T,
  onData: OnData<T>,
  save?: (raw: T) => Promise<void>,
  network = true,
) {
  const k = await db();
  const cached = k ? await k.get<T>(key) : undefined;
  const shown = cached !== undefined;
  if (shown) onData(view(cached), true);
  if (shown && !network) return;
  // Known offline: don't wait on a request that will fail; the probe will
  // notice when the server is back.
  if (shown && !canReachServer()) return;
  try {
    const fresh = await fetcher();
    if (k) await (save ? save(fresh) : k.put(key, fresh));
    onData(view(fresh), false);
  } catch (e) {
    if (isNetworkError(e)) {
      if (shown) return;
      throw offlineError();
    }
    if (statusOf(e) === 401 && shown) return;
    if ((statusOf(e) === 404 || statusOf(e) === 403) && k) await k.del(key);
    throw e;
  }
}



/**
 * Every song saved on this device, with its text where that's saved too
 * (the offline search reads it). Songs written offline are included.
 */
export async function savedSongs(): Promise<Song[]> {
  const k = await db();
  if (!k) return [];
  // Every song in the index (titles and artists), the kept ones with their text.
  const idx = await libIndex();
  const list = idx?.state ? await indexSongs() : overlayList((await k.get<Song[]>('songs')) ?? [], queue, me());
  const keys = new Set(await k.keys());
  return Promise.all(
    list.map(async (s) => {
      if (s.id < 0) return findTemp(queue, s.id, me()) ?? s;
      if (!keys.has('song:' + s.id)) return s;
      const full = await k.get<Song>('song:' + s.id);
      return full ? { ...s, content: full.content, format: full.format } : s;
    }),
  );
}

/** One song with its text. `open` records it as played. */
export async function song(id: number, onData: OnData<Song>, open = false): Promise<void> {
  await db();
  id = realId(id);
  if (id < 0) {
    const t = findTemp(queue, id, me());
    if (!t) throw new Error('not found');
    onData(t, true);
    return;
  }
  return swr(`song:${id}`, () => api.getSong(id, open), (s) => overlaySong(s, queue), onData, putSong);
}

/**
 * Every version of a song (chords, tab, bass…), the song itself included.
 * The server works it out over what this person can see; until it answers,
 * or offline, the saved song list stands in (the same rule, see artists.ts).
 */
export async function songVersions(song: Song, onData: OnData<Song[]>): Promise<void> {
  const k = await db();
  const key = `versions:${song.id}`;
  if (k && (await k.get(key)) === undefined) {
    // The index has the server's groups: the same answer as it gives.
    const idx = await libIndex();
    const gid = idx?.rows.get(song.id) ? rowGid(idx.rows.get(song.id)!) : 0;
    if (gid) onData([song, ...(await indexSongs((r) => rowGid(r) === gid && rowId(r) !== song.id))], true);
    else {
      const all = overlayList((await k.get<Song[]>('songs')) ?? [], queue, me());
      onData([song, ...otherVersions(song, all)], true);
    }
  }
  if (song.id < 0) return;
  try {
    await swr(key, () => api.songVersions(song.id), (l) => l.map((s) => overlaySong(s, queue)), onData);
  } catch {
    // Offline with nothing saved: the song list's answer stands.
  }
}

export function setlists(onData: OnData<Setlist[]>, network = true): Promise<void> {
  return swr('setlists', api.listSetlists, (l) => l, onData, undefined, network);
}

export function setlist(id: number, onData: OnData<Setlist>): Promise<void> {
  return swr(
    `setlist:${id}`,
    () => api.getSetlist(id),
    (l) => ({ ...l, songs: l.songs?.map((s) => overlaySong(s, queue)) }),
    onData,
  );
}

/**
 * The home screen. The last answer saved on this device shows at once (kept
 * in step with the saved library); with none, one is put together from the
 * saved library. Then the server's, when it can be reached.
 */
export async function home(onData: OnData<HomeData>): Promise<void> {
  const k = await db();
  const now = new Date();
  let shown = false;
  if (k) {
    const saved = await k.get<HomeData>('home');
    const hasIndex = !!(await libIndex())?.state;
    let songs: Song[] | null = null;
    if (saved) {
      // Only the songs on it need looking up.
      const ids = new Set([...saved.continue, ...saved.favorites, ...saved.recent, ...saved.rediscover].map((s) => s.id));
      songs = hasIndex ? await indexSongs((r) => ids.has(rowId(r))) : overlayList((await k.get<Song[]>('songs')) ?? [], queue, me());
      onData(refreshSaved(saved, songs, now), true);
      shown = true;
    } else if ((songs = hasIndex ? await indexSongs() : ((await k.get<Song[]>('songs')) ?? null))) {
      const lists = (await k.get<Setlist[]>('setlists')) ?? [];
      const first = new Map<number, number>();
      for (const l of lists) {
        const d = await k.get<Setlist>('setlist:' + l.id);
        if (d?.songs?.length) first.set(l.id, d.songs[0].id);
      }
      const images = new Map(((await k.get<Artist[]>('artists')) ?? []).filter((a) => a.image_url).map((a) => [a.id, a.image_url]));
      onData(homeFromSaved(songs, lists, (await k.get<Group[]>('groups')) ?? [], now, me().id, first, images), true);
      shown = true;
    }
  }
  if (shown && !canReachServer()) return;
  try {
    const fresh = await api.home();
    await k?.put('home', fresh);
    onData(fresh, false);
  } catch (e) {
    if (shown && (isNetworkError(e) || statusOf(e) === 401)) return;
    throw isNetworkError(e) ? offlineError() : e;
  }
}

/**
 * Friends, the feed (its first page), recommendations and a profile: the
 * last answer saved on this device first (fromCache = true), then the
 * server's. Offline, the saved one is all there is.
 */
export function friends(onData: OnData<FriendsOverview>): Promise<void> {
  return swr('friends', api.friends, (l) => l, onData);
}
export function feed(onData: OnData<FeedPage>): Promise<void> {
  return swr('feed', () => api.feed(), (l) => l, onData);
}
export function recommendations(onData: OnData<Recommendations>): Promise<void> {
  return swr('recs', api.recommendations, (l) => l, onData);
}
export function profile(username: string, onData: OnData<Profile>): Promise<void> {
  return swr('profile:' + username.toLowerCase(), () => api.profile(username), (l) => l, onData);
}

/** My bands (groups). */
export function groups(onData: OnData<Group[]>, network = true): Promise<void> {
  return swr('groups', api.listGroups, (l) => l, onData, undefined, network);
}

/** A band's page. */
export function group(id: number, onData: OnData<GroupDetail>): Promise<void> {
  return swr(`group:${id}`, () => api.getGroup(id), (g) => g, onData);
}

/** A band's library: what's shared with it and members' shared libraries. */
export function groupLibrary(id: number, onData: OnData<GroupLibrary>): Promise<void> {
  return swr(
    `group-songs:${id}`,
    () => api.groupLibrary(id),
    (l) => ({ ...l, songs: overlayList(l.songs, queue, me()).filter((s) => l.songs.some((x) => x.id === s.id)) }),
    onData,
  );
}

/** Keeps the saved copy of a band page in step after a change made online. */
export async function cacheGroup(g: GroupDetail | null, id = g?.id ?? 0) {
  const k = await db();
  if (!k || !id) return;
  if (g) await k.put(`group:${id}`, g);
  else {
    await k.del(`group:${id}`);
    await k.del(`group-songs:${id}`);
  }
  await k.del('groups'); // the list re-fetches
}

export function artists(onData: OnData<Artist[]>, network = true): Promise<void> {
  return swr('artists', api.listArtists, (l) => l, onData, undefined, network);
}

/**
 * An artist page. One never opened on this device is put together from the
 * saved artist list and song list, so artists work offline after a sync.
 */
export async function artist(id: number, onData: OnData<ArtistDetail>): Promise<void> {
  const k = await db();
  let built = false;
  if (k && (await k.get(`artist:${id}`)) === undefined) {
    const d = await artistFromCopy(k, id);
    if (d) {
      onData(d, true);
      built = true;
    }
  }
  try {
    await swr(
      `artist:${id}`,
      // The first page of its songs: the page asks for more as wanted.
      () => api.getArtist(id, { limit: ARTIST_PAGE }),
      (d) => ({ ...d, groups: d.groups.map((g) => ({ ...g, versions: g.versions.map((s) => overlaySong(s, queue)) })) }),
      onData,
    );
  } catch (e) {
    // Offline, but the page was put together from the saved copy.
    if (built && !(e instanceof ApiError)) return;
    throw e;
  }
}

/** Songs (groups) on an artist page's first page; the page fetches more. */
export const ARTIST_PAGE = 200;

async function artistFromCopy(k: KV, id: number): Promise<ArtistDetail | null> {
  const a = (await k.get<Artist[]>('artists'))?.find((x) => x.id === id);
  if (!a) return null;
  const idx = await libIndex();
  const songs = idx?.state
    ? await indexSongs((r) => rowArtistId(r) === id)
    : overlayList((await k.get<Song[]>('songs')) ?? [], queue, me()).filter((s) => s.artist_id === id);
  // The server's groups where the index has them (as its page shows them).
  const byKey = new Map<string, Song[]>();
  for (const s of songs) {
    const key = s.group_key && s.group_key !== 'g0' ? s.group_key : 'id' + s.id;
    (byKey.get(key) ?? byKey.set(key, []).get(key)!).push(s);
  }
  const groups = [...byKey.values()]
    .map((list) => ({ ...groupVersions(list)[0], versions: groupVersions(list).flatMap((g) => g.versions) }))
    .sort((x, y) => x.title.toLowerCase().localeCompare(y.title.toLowerCase()));
  return { ...a, groups, failures: [], song_count: groups.length, version_count: songs.length };
}

/** The service worker's cache of artist pictures (see pwa/sw.js). */
export const ARTIST_IMAGES = 'tbn-artist-images';

/** Puts artist pictures in the service worker's cache, for offline use. */
async function cacheArtistImages(list: Artist[]) {
  if (typeof caches === 'undefined' || !navigator.serviceWorker?.controller) return;
  const cache = await caches.open(ARTIST_IMAGES);
  const todo: string[] = [];
  for (const a of list) if (a.image_url && !(await cache.match(a.image_url))) todo.push(a.image_url);
  // Through the worker, which keeps them.
  await pool(todo.slice(0, 500), async (u) => {
    await fetch(u).catch(() => {});
  });
}

/** Keeps the saved copy of a setlist in step after a change made online. */
export async function cacheSetlist(l: Setlist) {
  await (await db())?.put(`setlist:${l.id}`, l);
}

/** Resolves with the freshest copy available (for exports). */
export function latest<T>(load: (cb: OnData<T>) => Promise<void>): Promise<T> {
  let v: T | undefined;
  return load((x) => (v = x)).then(() => {
    if (v === undefined) throw offlineError();
    return v;
  });
}

// ---- Writes ----

/**
 * Changes a song: sheet fields and/or this person's settings. Goes straight
 * to the server when it can; otherwise it's queued and the app carries on
 * with the change applied locally.
 */
export async function patchSong(id: number, patch: SongPatch): Promise<Song | null> {
  const k = await db();
  id = realId(id);
  if (id > 0 && canReachServer() && queue.length === 0) {
    try {
      const s = await api.patchSong(id, patch);
      await putSong(s);
      return s;
    } catch (e) {
      if (!isNetworkError(e) || !k) throw e;
    }
  }
  if (!k) throw offlineError();
  const { content, prefs } = splitPatch(patch);
  const server = id > 0 ? ((await k.get<Song>('song:' + id)) ?? null) : null;
  let q = queue;
  const at = Date.now();
  if (Object.keys(content).length) q = enqueue(q, { kind: 'edit', songId: id, patch: content, base: {}, at }, server);
  if (Object.keys(prefs).length) q = enqueue(q, { kind: 'prefs', songId: id, patch: prefs, at });
  await saveQueue(q);
  flushSoon();
  if (id < 0) return findTemp(queue, id, me());
  return server ? overlaySong(server, queue) : null;
}

/** Saves a new hand-written song; offline it gets a temporary negative id. */
export async function createSong(body: NewSong): Promise<Song> {
  const k = await db();
  if (canReachServer() || !k) {
    try {
      const s = await api.createSong(body);
      await putSong(s);
      return s;
    } catch (e) {
      if (!isNetworkError(e) || !k) throw e;
    }
  }
  const tempId = nextTempId(queue, meta.lastTemp);
  meta.lastTemp = tempId;
  await saveMeta();
  await saveQueue(enqueue(queue, { kind: 'create', tempId, body, at: Date.now() }));
  flushSoon();
  return findTemp(queue, tempId, me())!;
}

// ---- Replaying queued changes ----

let flushing: Promise<void> | null = null;
let flushTimer: ReturnType<typeof setTimeout> | undefined;

function flushSoon() {
  clearTimeout(flushTimer);
  flushTimer = setTimeout(() => flush(), 300);
}

/** Sends queued changes, one tab at a time. */
export function flush(): Promise<void> {
  if (!queue.length || !canReachServer() || !kv) return Promise.resolve();
  const uid = kvUser;
  const run = async () => {
    const k = await db();
    if (!k || kvUser !== uid) return;
    // Another tab may have replayed some already.
    queue = (await k.get<Op[]>('queue')) ?? [];
    const r = await replay(
      queue,
      { getSong: (id) => api.getSong(id), patchSong: api.patchSong, createSong: api.createSong },
      {
        save: saveQueue,
        song: putSong,
        created: async (tempId, s) => {
          meta.idmap[tempId] = s.id;
          await saveMeta();
          await putSong(s);
        },
        notice: async (n) => {
          meta.notices = [{ ...n, id: `${Date.now()}-${Math.random()}`, at: Date.now() }, ...meta.notices].slice(0, MAX_NOTICES);
          await saveMeta();
        },
      },
    );
    if (r.stopped === 'auth') net.sessionExpired = true;
    if (r.done) net.revision++;
  };
  flushing ??= (async () => {
    try {
      if (navigator.locks) await navigator.locks.request(`tabernacle-replay-${uid}`, run);
      else await run();
    } catch {
      // Network trouble mid-way: the rest stays queued.
    } finally {
      flushing = null;
    }
  })();
  return flushing;
}

export async function dismissNotice(id: string) {
  meta.notices = meta.notices.filter((n) => n.id !== id);
  await saveMeta();
}

// ---- Full sync: everything needed to play a gig offline ----

async function pool<T>(items: T[], f: (x: T) => Promise<void>) {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
      while (i < items.length) await f(items[i++]);
    }),
  );
}

let syncing: Promise<void> | null = null;

/**
 * Saves the song list, every song's text and this person's settings, every
 * setlist with its songs, and what's shared with them. Only songs that
 * changed since the last sync are downloaded again.
 */
export function syncAll(): Promise<void> {
  if (syncing || !canReachServer()) return syncing ?? Promise.resolve();
  const uid = auth.user?.id;
  syncing = (async () => {
    const k = await db();
    if (!k || !uid) return;
    net.syncing = true;
    try {
      await flush();
      // The library index: everything I can see, a small row each; after
      // the first time, only what changed.
      const idx = (await libIndex()) ?? { rows: new Map(), state: null };
      const [res, lists] = await Promise.all([syncIndex(idx, api.librarySync), api.listSetlists()]);
      if (kvUser !== uid) return;
      await saveIndex(k, idx, res);
      index = idx;
      // Songs in setlists first, then the most recently played and added.
      const inLists = new Set<number>();
      const details: Setlist[] = [];
      await pool(lists, async (l) => {
        try {
          const d = await api.getSetlist(l.id);
          details.push(d);
          d.songs?.forEach((s) => inLists.add(s.id));
          await k.put('setlist:' + l.id, d);
        } catch (e) {
          if (isNetworkError(e) || statusOf(e) === 401) throw e;
        }
      });
      // Then my own and directly shared songs before ones a band's or a
      // friend's library brings, so a big library can't push my own out;
      // score files nobody opened, starred or put in a set (a bulk import of
      // thousands) last. Only these keep their text on the device.
      const keep = keepOrder([...idx.rows.values()], inLists, MAX_SONGS);
      await k.put('setlists', lists);
      // Bands: the list and each band's page and library, for offline practice.
      let groupKeys: Set<string> | null = new Set<string>();
      try {
        const gl = await api.listGroups();
        await k.put('groups', gl);
        await pool(gl, async (g) => {
          const [d, lib] = await Promise.all([api.getGroup(g.id), api.groupLibrary(g.id)]);
          await k.put(`group:${g.id}`, d);
          await k.put(`group-songs:${g.id}`, lib);
          groupKeys?.add(`group:${g.id}`).add(`group-songs:${g.id}`);
        });
      } catch (e) {
        if (isNetworkError(e) || statusOf(e) === 401) throw e;
        groupKeys = null; // keep what's saved
      }
      let artistList: Artist[] | null = null;
      try {
        artistList = await api.listArtists();
        await k.put('artists', artistList);
      } catch (e) {
        if (isNetworkError(e) || statusOf(e) === 401) throw e;
      }

      // A kept song is downloaded again when its row changed (text, or my
      // settings for it); the rest are as saved.
      const kept = (await k.get<Record<string, number>>('lib:kept')) ?? {};
      const todo = keep.filter((r) => kept[rowId(r)] !== rowRev(r));
      net.progress = { done: 0, total: todo.length };
      await pool(todo, async (r) => {
        try {
          await k.put('song:' + rowId(r), await api.getSong(rowId(r)));
          kept[rowId(r)] = rowRev(r);
        } catch (e) {
          if (isNetworkError(e) || statusOf(e) === 401) throw e;
        }
        if (net.progress) net.progress.done++;
      });
      // The kept songs' list entries (no text), for the screens that want
      // the whole song: home, search, the setlist picker.
      const entries: Song[] = [];
      for (const r of keep) {
        const c = await k.get<Song>('song:' + rowId(r));
        if (!c) continue;
        const { content: _, patterns: _p, patterns_source: _ps, ...entry } = c;
        entries.push(entry);
      }
      await k.put('songs', entries);
      const keptNow: Record<string, number> = {};
      for (const r of keep) if (kept[rowId(r)] !== undefined) keptNow[rowId(r)] = kept[rowId(r)];
      await k.put('lib:kept', keptNow);
      meta.indexBytes = indexBytes(idx);

      // Drop what's no longer there (deleted, unshared, past the limit).
      const songIds = new Set(keep.map((r) => `song:${rowId(r)}`));
      const listIds = new Set(details.map((l) => `setlist:${l.id}`));
      const artistIds = artistList ? new Set(artistList.map((a) => `artist:${a.id}`)) : null;
      for (const key of await k.keys()) {
        if (
          (key.startsWith('song:') && !songIds.has(key)) ||
          (key.startsWith('setlist:') && !listIds.has(key)) ||
          (groupKeys && key.startsWith('group') && key !== 'groups' && !groupKeys.has(key)) ||
          (artistIds && key.startsWith('artist:') && !artistIds.has(key))
        )
          await k.del(key);
      }
      // The score files themselves: only for songs opened, starred or in a
      // setlist (never a whole bulk import).
      await syncScoreFiles(
        uid,
        entries.filter((s) => s.file && (inLists.has(s.id) || s.favorite || s.last_opened_at)),
      ).catch((e) => {
        if (isNetworkError(e) || statusOf(e) === 401) throw e;
      });
      meta.lastSync = Date.now();
      meta.saved = keep.length;
      net.saved = keep.length;
      await saveMeta();
      net.hasCopy = true;
      net.revision++;
      // Ask the browser not to evict the copy when space runs low.
      navigator.storage?.persist?.().catch(() => {});
      if (artistList) cacheArtistImages(artistList).catch(() => {});
    } catch {
      // Offline or signed out part-way: what's saved so far stays.
    } finally {
      net.syncing = false;
      net.progress = null;
      syncing = null;
    }
  })();
  return syncing;
}

// ---- Score files (Guitar Pro and friends) ----
// Kept in Cache Storage (bytes; IndexedDB here holds JSON), one cache per
// person, deleted on sign-out. The address carries the file's hash, so a
// changed file is a new entry.

export const scoresCache = (uid: number) => `tbn-scores-u${uid}`;

async function syncScoreFiles(uid: number, wanted: Song[]) {
  if (typeof caches === 'undefined') return;
  const cache = await caches.open(scoresCache(uid));
  const want = new Map(wanted.map((s) => [new URL(songFileUrl(s), location.origin).href, s]));
  for (const req of await cache.keys()) if (!want.has(req.url)) await cache.delete(req);
  const missing: string[] = [];
  for (const url of want.keys()) if (!(await cache.match(url))) missing.push(url);
  await pool(missing, async (url) => {
    const res = await fetch(url, { headers: { 'X-Requested-With': 'fetch' } });
    if (res.status === 401) throw new ApiError('signed out', 401, '');
    if (res.ok && kvUser === uid) await cache.put(url, res);
  });
}

/**
 * A score song's file: the saved copy when there is one, else from the
 * server (and saved, for a signed-in person: opening a song keeps it).
 * Public links pass their token and save nothing.
 */
export async function songFile(s: Pick<Song, 'id' | 'file'>, opts: { token?: string; setlistToken?: string } = {}): Promise<ArrayBuffer> {
  const url = songFileUrl(s, opts);
  const uid = opts.token || opts.setlistToken ? 0 : (auth.user?.id ?? 0);
  const cache = uid && typeof caches !== 'undefined' ? await caches.open(scoresCache(uid)).catch(() => null) : null;
  const hit = await cache?.match(url);
  if (hit) return hit.arrayBuffer();
  let res: Response;
  try {
    res = await fetch(url, { headers: { 'X-Requested-With': 'fetch' } });
  } catch {
    throw offlineError();
  }
  if (!res.ok) throw new ApiError(res.status === 404 ? "This song's file isn't there any more." : res.statusText, res.status, '');
  if (cache) await cache.put(url, res.clone()).catch(() => {});
  return res.arrayBuffer();
}

// ---- Connection ----

let probeTimer: ReturnType<typeof setInterval> | undefined;

function setReachable(ok: boolean) {
  const was = net.online;
  net.online = ok;
  if (ok) {
    clearInterval(probeTimer);
    probeTimer = undefined;
    if (!was && auth.user) syncAll();
  } else if (!probeTimer) {
    probeTimer = setInterval(probe, PROBE_MS);
  }
}

/** Asks the server whether it's there (and whether we're still signed in). */
export async function probe() {
  try {
    const res = await fetch('/api/auth/state', { signal: AbortSignal.timeout(5000), cache: 'no-store' });
    if (res.status >= 500) throw new Error();
    const state = await res.json();
    if (auth.user && !state.user) hooks.unauthorized();
    else if (auth.user && state.user?.id === auth.user.id) {
      net.sessionExpired = false;
      Object.assign(auth.user, state.user);
      rememberUser(state.user);
    }
    setReachable(true);
  } catch {
    setReachable(false);
  }
}

let started = false;

/** Called once at boot: wires the API hooks and connection events. */
export function install() {
  if (started) return;
  started = true;
  hooks.reachable = (ok) => {
    if (ok !== net.online) setReachable(ok);
  };
  // An expired session: keep reading the saved copy if there is one; with
  // nothing saved, go to the login screen as before.
  hooks.unauthorized = () => {
    if (auth.user && net.hasCopy) net.sessionExpired = true;
    else auth.user = null;
  };
  addEventListener('online', () => probe());
  addEventListener('offline', () => setReachable(false));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !auth.user) return;
    if (!net.online) probe();
    else if (Date.now() - net.lastSync > STALE_MS) syncAll();
  });
  setInterval(() => {
    if (auth.user && document.visibilityState === 'visible' && canReachServer()) syncAll();
  }, RESYNC_MS);
  if (!navigator.onLine) setReachable(false);
}

/** A user is signed in (at boot or after logging in): open their copy and sync. */
export async function start(user: User, verified: boolean) {
  rememberUser(user);
  if (verified) net.sessionExpired = false;
  await db();
  if (verified && canReachServer()) {
    await flush();
    syncAll();
  } else if (!verified) {
    probe();
  }
}

/**
 * Signs out and deletes this person's saved copy. Asks first if changes
 * made offline haven't synced yet. Returns false if they chose to stay.
 */
export async function signOut(): Promise<boolean> {
  const uid = auth.user?.id;
  if (!uid) return true;
  if (queue.length) {
    await flush();
    if (
      queue.length &&
      !confirm(`${queue.length} ${queue.length === 1 ? 'change' : 'changes'} made offline haven't synced yet and will be lost. Sign out anyway?`)
    )
      return false;
  }
  if (await pendingDrafts()) {
    await flushDrafts();
    const n = await pendingDrafts();
    if (n && !confirm(`${n} ${n === 1 ? 'draft has' : 'drafts have'} edits made offline that haven't synced yet and will be lost. Sign out anyway?`)) return false;
  }
  const audio = await pendingTakes();
  if (
    audio &&
    !confirm(
      `${audio} ${audio === 1 ? "recording hasn't" : "recordings haven't"} been uploaded yet. ${audio === 1 ? 'It stays' : 'They stay'} on this device and ${audio === 1 ? 'goes' : 'go'} up the next time you sign in here. Sign out anyway?`,
    )
  )
    return false;
  const sessions = await session.beforeLeaving();
  if (sessions && !confirm("Your last writing session or a note to yourself hasn't been sent yet and will be lost. Sign out anyway?")) return false;
  try {
    await api.logout();
  } catch (e) {
    // Can't tell the server now: do it when it's next reachable.
    if (isNetworkError(e)) localStorage.setItem(PENDING_LOGOUT, '1');
  }
  kv = null;
  kvUser = 0;
  index = null;
  queue = [];
  meta = { lastSync: 0, notices: [], idmap: {}, lastTemp: 0 };
  Object.assign(net, { sessionExpired: false, pending: 0, notices: [], lastSync: 0, saved: 0, hasCopy: false, progress: null });
  await deleteIDB(dbName(uid));
  await forgetDrafts(uid);
  session.forget(uid);
  if (typeof caches !== 'undefined') {
    await caches.delete(ARTIST_IMAGES).catch(() => {});
    await caches.delete(scoresCache(uid)).catch(() => {});
  }
  forgetUser();
  auth.user = null;
  return true;
}
