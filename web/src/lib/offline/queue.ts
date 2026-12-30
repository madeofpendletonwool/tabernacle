// Changes made while offline, and replaying them once the server is back.
//
// Three kinds of change are queued:
// - prefs:  this person's own settings for a song (transpose, capo, diagrams,
//           scroll speed, favorite, notes). Nobody else can change these, so
//           the last write simply wins.
// - edit:   changes to a song's sheet (title, artist, key, capo, tuning, the
//           text, ...). These are shared with everyone who can see the song,
//           so they can conflict with someone else's edit; see replay().
// - create: a song written from scratch offline. It gets a temporary negative
//           id until the server gives it a real one.
//
// Queued changes are applied over the cached server copies whenever the app
// reads them, so the app always shows what the person last did.

import type { Person, Song, SongPatch } from '../api';

export const CONTENT_FIELDS = [
  'title',
  'artist',
  'type',
  'key',
  'capo',
  'tuning',
  'tuning_name',
  'difficulty',
  'content',
  'bpm',
  'bpm_source',
  'time_signature',
  'duration_sec',
  'patterns',
] as const;
export const PREF_FIELDS = ['favorite', 'transpose', 'scroll_speed', 'my_capo', 'instrument', 'notes', 'scroll_mode', 'scroll_nudge', 'bars_per_line', 'simplify', 'view_mode'] as const;
/**
 * Sheet fields where the last write simply wins on replay: a tempo tapped
 * offline shouldn't turn into a "conflict" copy of the whole song just
 * because the background lookup filled in a BPM meanwhile.
 */
export const LAST_WRITE_WINS: readonly string[] = ['bpm', 'bpm_source', 'time_signature', 'duration_sec', 'patterns'];

export type ContentField = (typeof CONTENT_FIELDS)[number];
export type PrefField = (typeof PREF_FIELDS)[number];
export type ContentPatch = Partial<Pick<Song, ContentField>>;
export type PrefPatch = Partial<Pick<Song, PrefField>>;
export type NewSong = Pick<Song, Exclude<ContentField, OptionalField>> & Partial<Pick<Song, OptionalField>>;
type OptionalField = 'bpm' | 'bpm_source' | 'time_signature' | 'duration_sec' | 'patterns';

export type Op =
  | { kind: 'prefs'; songId: number; patch: PrefPatch; at: number; tries?: number }
  | {
      kind: 'edit';
      songId: number;
      /** Only the fields this person changed. */
      patch: ContentPatch;
      /** The song's content as the server last gave it, before the change. */
      base: ContentPatch;
      at: number;
      tries?: number;
    }
  | { kind: 'create'; tempId: number; body: NewSong; at: number; tries?: number };

export interface Notice {
  id: string;
  at: number;
  kind: 'conflict' | 'gone' | 'failed';
  title: string;
  message: string;
  /** The song the change was meant for, and the copy it was saved as. */
  songId?: number;
  copyId?: number;
}

/** A song's sheet suffix when an offline edit couldn't go into the original. */
export const COPY_SUFFIX = ' (offline edit)';

export function splitPatch(p: SongPatch): { content: ContentPatch; prefs: PrefPatch } {
  const content: Record<string, unknown> = {};
  const prefs: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(p)) {
    if (v === undefined) continue;
    if ((CONTENT_FIELDS as readonly string[]).includes(k)) content[k] = v;
    else if ((PREF_FIELDS as readonly string[]).includes(k)) prefs[k] = v;
  }
  return { content: content as ContentPatch, prefs: prefs as PrefPatch };
}

const isEmpty = (o: object) => Object.keys(o).length === 0;

/** Same value? Patterns are arrays, so they're compared by content. */
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

export function pickContent(s: Partial<Song>): ContentPatch {
  const out: Record<string, unknown> = {};
  for (const f of CONTENT_FIELDS) if (s[f] !== undefined) out[f] = s[f];
  return out as ContentPatch;
}

/** The fields of `patch` whose value differs from `base`. */
export function diffContent(base: ContentPatch, patch: ContentPatch): ContentPatch {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch)) if (!same(base[k as ContentField], v)) out[k] = v;
  return out as ContentPatch;
}

/**
 * Adds a change to the queue, folding it into an earlier change to the same
 * song where possible, so the queue stays one entry per song and kind.
 * `server` is the cached server copy of the song (needed for edits).
 */
export function enqueue(queue: Op[], op: Op, server?: Song | null): Op[] {
  const q = [...queue];
  if (op.kind === 'create') return [...q, op];

  if (op.kind === 'prefs') {
    if (isEmpty(op.patch)) return q;
    const i = q.findIndex((o) => o.kind === 'prefs' && o.songId === op.songId);
    if (i < 0) return [...q, op];
    const old = q[i] as Extract<Op, { kind: 'prefs' }>;
    q[i] = { ...old, patch: { ...old.patch, ...op.patch }, at: op.at };
    return q;
  }

  // An edit to a song that only exists here yet: change what will be created.
  const created = q.findIndex((o) => o.kind === 'create' && o.tempId === op.songId);
  if (created >= 0) {
    const c = q[created] as Extract<Op, { kind: 'create' }>;
    q[created] = { ...c, body: { ...c.body, ...op.patch }, at: op.at };
    return q;
  }

  const i = q.findIndex((o) => o.kind === 'edit' && o.songId === op.songId);
  if (i < 0) {
    // The base is what the server had when the first offline change was made.
    const base = server ? pickContent(server) : op.base;
    const patch = diffContent(base, op.patch);
    return isEmpty(patch) ? q : [...q, { ...op, base, patch }];
  }
  const old = q[i] as Extract<Op, { kind: 'edit' }>;
  const patch = diffContent(old.base, { ...old.patch, ...op.patch });
  if (isEmpty(patch)) q.splice(i, 1); // changed back to what the server has
  else q[i] = { ...old, patch, at: op.at };
  return q;
}

/** A song as this person sees it: the server copy plus their queued changes. */
export function overlaySong<T extends Song>(song: T, queue: Op[]): T {
  let out = song;
  for (const op of queue) {
    if ((op.kind === 'prefs' || op.kind === 'edit') && op.songId === song.id) out = { ...out, ...op.patch };
  }
  return out;
}

/** A song written offline, shaped like one from the server. */
export function tempSong(op: Extract<Op, { kind: 'create' }>, me: Person): Song {
  const at = new Date(op.at).toISOString();
  return {
    id: op.tempId,
    owner_id: me.id,
    ug_id: null,
    artist_id: null,
    ug_song_id: null,
    version: null,
    rating: null,
    votes: null,
    format: 'ug',
    source_url: '',
    created_at: at,
    updated_at: at,
    favorite: false,
    transpose: 0,
    scroll_speed: 0,
    my_capo: null,
    instrument: null,
    notes: '',
    last_opened_at: null,
    bpm: null,
    bpm_source: '',
    time_signature: '',
    duration_sec: null,
    bpm_checked_at: null,
    scroll_mode: '',
    scroll_nudge: 0,
    bars_per_line: null,
    simplify: '',
    view_mode: '',
    access: 'owner',
    owner: me,
    share_count: 0,
    ...op.body,
  };
}

/** The song list with queued changes applied, and offline-written songs added. */
export function overlayList(list: Song[], queue: Op[], me: Person): Song[] {
  const created = queue.filter((o) => o.kind === 'create').map((o) => overlaySong(tempSong(o, me), queue));
  return [...created.reverse(), ...list.map((s) => overlaySong(s, queue))];
}

export function findTemp(queue: Op[], id: number, me: Person): Song | null {
  const op = queue.find((o) => o.kind === 'create' && o.tempId === id);
  return op && op.kind === 'create' ? overlaySong(tempSong(op, me), queue) : null;
}

/** Next temporary id for a song written offline (negative, never reused). */
export function nextTempId(queue: Op[], last = 0): number {
  const ids = queue.filter((o) => o.kind === 'create').map((o) => (o as { tempId: number }).tempId);
  return Math.min(-1, last - 1, ...ids.map((i) => i - 1));
}

export function pendingCount(queue: Op[]): number {
  return queue.length;
}

// ---- Replay ----

export interface Remote {
  getSong(id: number): Promise<Song>;
  patchSong(id: number, p: SongPatch): Promise<Song>;
  createSong(body: NewSong): Promise<Song>;
}

export interface ReplayHooks {
  /** Persist the queue after each step, so a crash never replays twice. */
  save(queue: Op[]): Promise<void>;
  /** A fresh server copy of a song, for the cache. */
  song(s: Song): Promise<void>;
  /** A song written offline now has a real id. */
  created(tempId: number, song: Song): Promise<void>;
  notice(n: Omit<Notice, 'id' | 'at'>): Promise<void>;
}

export type StopReason = 'network' | 'auth' | 'server';

export interface ReplayResult {
  done: number;
  stopped: StopReason | null;
}

/** Server errors in a row before a change is given up on. */
export const MAX_TRIES = 5;

type ErrorLike = { status?: number; name?: string; message?: string };
const statusOf = (e: unknown) => (e as ErrorLike)?.status ?? 0;
const isNetwork = (e: unknown) => (e as ErrorLike)?.name === 'NetworkError';

/**
 * Sends queued changes to the server in order.
 *
 * Conflict policy for sheet edits (three-way, per field): the queued edit
 * remembers the server's version from before the change (`base`). On replay
 * the current server copy is fetched, and for each field this person changed:
 * - server still has the base value: take this person's value;
 * - server already has this person's value: nothing to do;
 * - server has a third value: someone else changed the same field meanwhile.
 * Fields only someone else changed are left alone. If any field conflicts,
 * nothing is overwritten: the offline version is saved as a new song of this
 * person's ("<title> (offline edit)") and a notice links both. The same
 * happens if the song was deleted or this person can no longer edit it.
 * So no one's work is ever lost, and nothing is merged inside a text.
 */
export async function replay(start: Op[], remote: Remote, hooks: ReplayHooks): Promise<ReplayResult> {
  let queue = [...start];
  let done = 0;
  const failed = async (op: Op, title: string, e: unknown) => {
    queue.shift();
    await hooks.save(queue);
    await hooks.notice({
      kind: 'failed',
      title,
      message: `Couldn't sync a change made offline: ${(e as Error).message}`,
      songId: op.kind === 'create' ? undefined : op.songId,
    });
  };

  while (queue.length) {
    const op = queue[0];
    try {
      if (op.kind === 'create') {
        const song = await remote.createSong(op.body);
        queue.shift();
        queue = queue.map((o) => (o.kind !== 'create' && o.songId === op.tempId ? { ...o, songId: song.id } : o));
        await hooks.save(queue);
        await hooks.created(op.tempId, song);
      } else if (op.kind === 'prefs') {
        try {
          await hooks.song(await remote.patchSong(op.songId, op.patch));
        } catch (e) {
          // The song is gone or no longer shared: settings for it don't matter.
          if (![403, 404].includes(statusOf(e))) throw e;
        }
        queue.shift();
        await hooks.save(queue);
      } else {
        await replayEdit(op, remote, hooks);
        queue.shift();
        await hooks.save(queue);
      }
      done++;
    } catch (e) {
      if (isNetwork(e)) return { done, stopped: 'network' };
      const status = statusOf(e);
      if (status === 401) return { done, stopped: 'auth' };
      const title = op.kind === 'create' ? op.body.title : `song ${op.songId}`;
      // Server trouble (or something unexpected): try again later, a few times.
      if (status === 0 || status >= 500) {
        const tries = (op.tries ?? 0) + 1;
        if (tries < MAX_TRIES) {
          queue[0] = { ...op, tries };
          await hooks.save(queue);
          return { done, stopped: 'server' };
        }
      }
      // The server refused the change (or kept failing): drop it, and say so.
      await failed(op, title, e);
    }
  }
  return { done, stopped: null };
}

async function replayEdit(op: Extract<Op, { kind: 'edit' }>, remote: Remote, hooks: ReplayHooks) {
  let server: Song | null = null;
  try {
    server = await remote.getSong(op.songId);
  } catch (e) {
    if (statusOf(e) !== 404) throw e;
  }
  const title = op.patch.title ?? op.base.title ?? 'Untitled';

  const saveCopy = async (kind: Notice['kind'], why: string) => {
    const copy = await remote.createSong({ ...(op.base as NewSong), ...op.patch, title: title + COPY_SUFFIX });
    await hooks.song(copy);
    await hooks.notice({ kind, title, message: why, songId: op.songId, copyId: copy.id });
  };

  if (!server) {
    await saveCopy('gone', 'The song was deleted while you were offline, so your edit was saved as a new song.');
    return;
  }
  if (server.access === 'view' || server.access === 'suggest') {
    await saveCopy('gone', "You can no longer edit this song, so your offline edit was saved as a song of your own.");
    return;
  }

  const send: ContentPatch = {};
  let conflict = false;
  for (const f of Object.keys(op.patch) as ContentField[]) {
    const theirs = server[f];
    if (same(theirs, op.patch[f])) continue; // already there
    if (!same(theirs, op.base[f]) && !LAST_WRITE_WINS.includes(f)) conflict = true; // changed by someone else too
    (send as Record<string, unknown>)[f] = op.patch[f];
  }
  if (conflict) {
    await saveCopy(
      'conflict',
      'This song was changed on the server while you were offline. The server version is kept, and your offline edit was saved as a separate copy.',
    );
    return;
  }
  if (isEmpty(send)) return;
  try {
    await hooks.song(await remote.patchSong(op.songId, send));
  } catch (e) {
    if (statusOf(e) === 403 || statusOf(e) === 404) {
      await saveCopy('gone', "The song couldn't take your offline edit any more, so it was saved as a song of your own.");
      return;
    }
    throw e;
  }
}
