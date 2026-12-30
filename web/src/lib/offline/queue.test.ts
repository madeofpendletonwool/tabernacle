import { describe, expect, it } from 'vitest';
import type { Person, Song, SongPatch } from '../api';
import {
  COPY_SUFFIX,
  enqueue,
  MAX_TRIES,
  nextTempId,
  overlayList,
  overlaySong,
  pickContent,
  replay,
  splitPatch,
  type NewSong,
  type Notice,
  type Op,
  type Remote,
} from './queue';
import { memoryKV } from './kv';
import { filterSongs } from './filter';

const me: Person = { id: 1, username: 'me', display_name: 'Me' };

function song(id: number, over: Partial<Song> = {}): Song {
  return {
    id,
    owner_id: 1,
    ug_id: null,
    artist_id: null,
    ug_song_id: null,
    version: null,
    title: `Song ${id}`,
    artist: 'Band',
    type: 'Chords',
    key: 'G',
    capo: 0,
    tuning: '',
    tuning_name: '',
    difficulty: '',
    rating: null,
    votes: null,
    content: '[ch]G[/ch] hello',
    format: 'ug',
    source_url: '',
    created_at: '2026-12-01T10:00:00Z',
    updated_at: '2026-12-01T10:00:00Z',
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
    ...over,
  };
}

class NetworkError extends Error {
  name = 'NetworkError';
}
class ApiError extends Error {
  name = 'ApiError';
  constructor(
    msg: string,
    readonly status: number,
  ) {
    super(msg);
  }
}

/** A fake server holding songs, recording the requests that reached it. */
function fakeServer(songs: Song[]) {
  const db = new Map(songs.map((s) => [s.id, { ...s }]));
  let nextId = 100;
  const calls: string[] = [];
  let down = false;
  let failWith: Error | null = null;
  const check = () => {
    if (down) throw new NetworkError('offline');
    if (failWith) throw failWith;
  };
  const remote: Remote = {
    async getSong(id) {
      check();
      calls.push(`get ${id}`);
      const s = db.get(id);
      if (!s) throw new ApiError('not found', 404);
      return { ...s };
    },
    async patchSong(id, p: SongPatch) {
      check();
      calls.push(`patch ${id} ${Object.keys(p).sort().join(',')}`);
      const s = db.get(id);
      if (!s) throw new ApiError('not found', 404);
      Object.assign(s, p, Object.keys(splitPatch(p).content).length ? { updated_at: 'later' } : {});
      return { ...s };
    },
    async createSong(body: NewSong) {
      check();
      calls.push(`create ${body.title}`);
      const s = song(nextId++, { ...body });
      db.set(s.id, s);
      return { ...s };
    },
  };
  return {
    remote,
    db,
    calls,
    setDown: (v: boolean) => (down = v),
    failWith: (e: Error | null) => (failWith = e),
  };
}

function hooks() {
  const kv = memoryKV();
  const notices: Omit<Notice, 'id' | 'at'>[] = [];
  const created: [number, number][] = [];
  const cached: Song[] = [];
  return {
    kv,
    notices,
    created,
    cached,
    hooks: {
      save: (q: Op[]) => kv.put('queue', q),
      song: async (s: Song) => void cached.push(s),
      created: async (t: number, s: Song) => void created.push([t, s.id]),
      notice: async (n: Omit<Notice, 'id' | 'at'>) => void notices.push(n),
    },
  };
}

const at = 1;

describe('splitPatch', () => {
  it('separates sheet fields from personal settings', () => {
    const { content, prefs } = splitPatch({ title: 'X', content: 'c', transpose: 2, my_capo: null, notes: 'n' });
    expect(content).toEqual({ title: 'X', content: 'c' });
    expect(prefs).toEqual({ transpose: 2, my_capo: null, notes: 'n' });
  });
});

describe('enqueue', () => {
  it('folds settings changes for one song into one entry, last write wins', () => {
    let q: Op[] = [];
    q = enqueue(q, { kind: 'prefs', songId: 5, patch: { transpose: 1 }, at });
    q = enqueue(q, { kind: 'prefs', songId: 5, patch: { transpose: 3, favorite: true }, at });
    q = enqueue(q, { kind: 'prefs', songId: 6, patch: { scroll_speed: 4 }, at });
    expect(q).toHaveLength(2);
    expect(q[0]).toMatchObject({ songId: 5, patch: { transpose: 3, favorite: true } });
  });

  it('keeps only changed sheet fields, with the server copy as the base', () => {
    const server = song(5);
    let q = enqueue([], { kind: 'edit', songId: 5, patch: { ...pickContent(server), content: 'new' }, base: {}, at }, server);
    expect(q).toHaveLength(1);
    const op = q[0] as Extract<Op, { kind: 'edit' }>;
    expect(op.patch).toEqual({ content: 'new' });
    expect(op.base.content).toBe(server.content);
    // A later edit keeps the first base.
    q = enqueue(q, { kind: 'edit', songId: 5, patch: { title: 'Renamed' }, base: {}, at }, { ...server, content: 'other' });
    expect((q[0] as typeof op).patch).toEqual({ content: 'new', title: 'Renamed' });
    expect((q[0] as typeof op).base.content).toBe(server.content);
  });

  it('drops an edit that was changed back', () => {
    const server = song(5);
    let q = enqueue([], { kind: 'edit', songId: 5, patch: { content: 'new' }, base: {}, at }, server);
    q = enqueue(q, { kind: 'edit', songId: 5, patch: { content: server.content }, base: {}, at }, server);
    expect(q).toEqual([]);
  });

  it('folds edits to an offline-written song into its creation', () => {
    let q = enqueue([], { kind: 'create', tempId: -1, body: pickContent(song(0, { title: 'Draft' })) as NewSong, at });
    q = enqueue(q, { kind: 'edit', songId: -1, patch: { content: 'more' }, base: {}, at });
    expect(q).toHaveLength(1);
    expect(q[0]).toMatchObject({ kind: 'create', body: { title: 'Draft', content: 'more' } });
  });

  it('hands out fresh negative ids', () => {
    expect(nextTempId([])).toBe(-1);
    const q = enqueue([], { kind: 'create', tempId: -3, body: pickContent(song(0)) as NewSong, at });
    expect(nextTempId(q, -3)).toBe(-4);
    expect(nextTempId([], -7)).toBe(-8);
  });
});

describe('overlay', () => {
  it('shows queued changes over the saved server copy', () => {
    const q = enqueue(
      enqueue([], { kind: 'prefs', songId: 5, patch: { transpose: 2, favorite: true }, at }),
      { kind: 'edit', songId: 5, patch: { title: 'New' }, base: {}, at },
      song(5),
    );
    expect(overlaySong(song(5), q)).toMatchObject({ transpose: 2, favorite: true, title: 'New' });
    expect(overlaySong(song(6), q)).toEqual(song(6));
  });

  it('lists offline-written songs first', () => {
    const q = enqueue([], { kind: 'create', tempId: -1, body: pickContent(song(0, { title: 'Draft' })) as NewSong, at });
    const list = overlayList([song(5)], q, me);
    expect(list.map((s) => s.id)).toEqual([-1, 5]);
    expect(list[0]).toMatchObject({ title: 'Draft', access: 'owner', owner: me });
  });
});

describe('replay', () => {
  it('sends settings changes and empties the queue', async () => {
    const srv = fakeServer([song(5)]);
    const h = hooks();
    const q = enqueue([], { kind: 'prefs', songId: 5, patch: { transpose: 2, my_capo: 3 }, at });
    const r = await replay(q, srv.remote, h.hooks);
    expect(r).toEqual({ done: 1, stopped: null });
    expect(srv.db.get(5)).toMatchObject({ transpose: 2, my_capo: 3 });
    expect(await h.kv.get('queue')).toEqual([]);
  });

  it('stops when offline and keeps the rest for later', async () => {
    const srv = fakeServer([song(5), song(6)]);
    const h = hooks();
    let q = enqueue([], { kind: 'prefs', songId: 5, patch: { transpose: 1 }, at });
    q = enqueue(q, { kind: 'prefs', songId: 6, patch: { transpose: 1 }, at });
    srv.setDown(true);
    const r = await replay(q, srv.remote, h.hooks);
    expect(r).toEqual({ done: 0, stopped: 'network' });
    expect(srv.db.get(5)!.transpose).toBe(0);
    // Back online: everything goes through, in order.
    srv.setDown(false);
    expect(await replay(q, srv.remote, h.hooks)).toEqual({ done: 2, stopped: null });
    expect(srv.calls.filter((c) => c.startsWith('patch'))).toEqual(['patch 5 transpose', 'patch 6 transpose']);
  });

  it('stops on an expired session without dropping anything', async () => {
    const srv = fakeServer([song(5)]);
    const h = hooks();
    const q = enqueue([], { kind: 'prefs', songId: 5, patch: { favorite: true }, at });
    srv.failWith(new ApiError('not signed in', 401));
    expect(await replay(q, srv.remote, h.hooks)).toEqual({ done: 0, stopped: 'auth' });
    expect(h.notices).toEqual([]);
  });

  it('retries server errors a few times, then gives up with a notice', async () => {
    const srv = fakeServer([song(5)]);
    const h = hooks();
    let q = enqueue([], { kind: 'prefs', songId: 5, patch: { favorite: true }, at });
    srv.failWith(new ApiError('internal error', 500));
    for (let i = 1; i < MAX_TRIES; i++) {
      expect((await replay(q, srv.remote, h.hooks)).stopped).toBe('server');
      q = (await h.kv.get<Op[]>('queue'))!;
      expect(q[0].tries).toBe(i);
    }
    expect((await replay(q, srv.remote, h.hooks)).stopped).toBe(null);
    expect(await h.kv.get('queue')).toEqual([]);
    expect(h.notices[0].kind).toBe('failed');
  });

  it('drops settings for a song that is gone', async () => {
    const srv = fakeServer([]);
    const h = hooks();
    const q = enqueue([], { kind: 'prefs', songId: 5, patch: { favorite: true }, at });
    expect(await replay(q, srv.remote, h.hooks)).toEqual({ done: 1, stopped: null });
    expect(h.notices).toEqual([]);
  });

  it('creates offline-written songs and points later changes at the real id', async () => {
    const srv = fakeServer([]);
    const h = hooks();
    let q = enqueue([], { kind: 'create', tempId: -1, body: pickContent(song(0, { title: 'Draft' })) as NewSong, at });
    q = enqueue(q, { kind: 'prefs', songId: -1, patch: { transpose: 4 }, at });
    expect(await replay(q, srv.remote, h.hooks)).toEqual({ done: 2, stopped: null });
    expect(h.created).toEqual([[-1, 100]]);
    expect(srv.db.get(100)).toMatchObject({ title: 'Draft', transpose: 4 });
  });

  it('a crash mid-way never replays a create twice', async () => {
    const srv = fakeServer([]);
    const h = hooks();
    let q = enqueue([], { kind: 'create', tempId: -1, body: pickContent(song(0, { title: 'A' })) as NewSong, at });
    q = enqueue(q, { kind: 'create', tempId: -2, body: pickContent(song(0, { title: 'B' })) as NewSong, at });
    // The connection drops after the first create.
    const create = srv.remote.createSong;
    srv.remote.createSong = async (b) => {
      const s = await create(b);
      srv.setDown(true);
      return s;
    };
    expect(await replay(q, srv.remote, h.hooks)).toEqual({ done: 1, stopped: 'network' });
    srv.setDown(false);
    srv.remote.createSong = create;
    expect(await replay((await h.kv.get<Op[]>('queue'))!, srv.remote, h.hooks)).toEqual({ done: 1, stopped: null });
    expect(srv.calls.filter((c) => c.startsWith('create'))).toEqual(['create A', 'create B']);
  });
});

describe('replay: sheet edits and conflicts', () => {
  const edit = (server: Song, patch: Partial<Song>) => enqueue([], { kind: 'edit', songId: server.id, patch, base: {}, at }, server);

  it('applies an edit when the server copy is unchanged', async () => {
    const s = song(5);
    const srv = fakeServer([s]);
    const h = hooks();
    expect(await replay(edit(s, { content: 'offline text' }), srv.remote, h.hooks)).toEqual({ done: 1, stopped: null });
    expect(srv.db.get(5)!.content).toBe('offline text');
    expect(srv.db.size).toBe(1);
    expect(h.notices).toEqual([]);
  });

  it('merges when someone else changed other fields', async () => {
    const s = song(5);
    const srv = fakeServer([s]);
    const h = hooks();
    const q = edit(s, { content: 'offline text' });
    Object.assign(srv.db.get(5)!, { key: 'A', updated_at: 'meanwhile' });
    await replay(q, srv.remote, h.hooks);
    expect(srv.db.get(5)).toMatchObject({ content: 'offline text', key: 'A' });
    expect(srv.calls).toContain('patch 5 content');
    expect(h.notices).toEqual([]);
  });

  it('does nothing when the server already has the same change', async () => {
    const s = song(5);
    const srv = fakeServer([s]);
    const h = hooks();
    const q = edit(s, { content: 'same' });
    srv.db.get(5)!.content = 'same';
    expect(await replay(q, srv.remote, h.hooks)).toEqual({ done: 1, stopped: null });
    expect(srv.calls.some((c) => c.startsWith('patch'))).toBe(false);
  });

  it('keeps both versions when the same field changed on the server', async () => {
    const s = song(5, { title: 'Hymn' });
    const srv = fakeServer([s]);
    const h = hooks();
    const q = edit(s, { content: 'my offline text', key: 'D' });
    Object.assign(srv.db.get(5)!, { content: 'their text', updated_at: 'meanwhile' });
    expect(await replay(q, srv.remote, h.hooks)).toEqual({ done: 1, stopped: null });
    // The server version is untouched...
    expect(srv.db.get(5)).toMatchObject({ content: 'their text', key: 'G' });
    // ...and the offline edit is a new song of mine.
    const copy = srv.db.get(100)!;
    expect(copy).toMatchObject({ title: 'Hymn' + COPY_SUFFIX, content: 'my offline text', key: 'D', owner_id: 1 });
    expect(h.notices).toEqual([expect.objectContaining({ kind: 'conflict', title: 'Hymn', songId: 5, copyId: 100 })]);
    expect(await h.kv.get('queue')).toEqual([]);
  });

  it('saves the edit as a new song if the original was deleted', async () => {
    const s = song(5);
    const srv = fakeServer([s]);
    const h = hooks();
    const q = edit(s, { content: 'mine' });
    srv.db.delete(5);
    await replay(q, srv.remote, h.hooks);
    expect(srv.db.get(100)).toMatchObject({ content: 'mine', title: 'Song 5' + COPY_SUFFIX });
    expect(h.notices[0]).toMatchObject({ kind: 'gone', copyId: 100 });
  });

  it('saves the edit as my own song if I can no longer edit the original', async () => {
    const s = song(5, { access: 'edit', owner_id: 2 });
    const srv = fakeServer([s]);
    const h = hooks();
    const q = edit(s, { content: 'mine' });
    srv.db.get(5)!.access = 'view';
    await replay(q, srv.remote, h.hooks);
    expect(srv.db.get(5)!.content).toBe(s.content);
    expect(srv.db.get(100)).toMatchObject({ content: 'mine', owner_id: 1 });
    expect(h.notices[0].kind).toBe('gone');
  });

  it('an edit without a saved base is treated as a conflict, never an overwrite', async () => {
    const srv = fakeServer([song(5)]);
    const h = hooks();
    const q = enqueue([], { kind: 'edit', songId: 5, patch: { content: 'mine' }, base: {}, at }, null);
    await replay(q, srv.remote, h.hooks);
    expect(srv.db.get(5)!.content).toBe(song(5).content);
    expect(h.notices[0].kind).toBe('conflict');
  });
});

describe('filterSongs', () => {
  const list = [
    song(1, { title: 'Amazing Grace', artist: 'Trad', created_at: '2026-01-01T00:00:00Z', favorite: true }),
    song(2, { title: 'Be Thou My Vision', artist: 'Irish', created_at: '2026-03-01T00:00:00Z', type: 'Tab', last_opened_at: '2026-12-01T00:00:00Z' }),
    song(3, { title: 'Come Thou Fount', artist: 'Robinson', owner_id: 2, access: 'view', created_at: '2026-02-01T00:00:00Z' }),
  ];
  const ids = (q: Parameters<typeof filterSongs>[1], shared = new Set([3])) => filterSongs(list, q, 1, shared).map((s) => s.id);

  it('matches the server: my songs by default, newest first', () => {
    expect(ids({})).toEqual([2, 1]);
  });
  it('searches title and artist, every word, any case', () => {
    expect(ids({ q: 'thou', scope: 'all' })).toEqual([2, 3]);
    expect(ids({ q: 'thou irish', scope: 'all' })).toEqual([2]);
  });
  it('filters by type, favorites and shared', () => {
    expect(ids({ type: 'Tab' })).toEqual([2]);
    expect(ids({ favorite: true, scope: 'all' })).toEqual([1]);
    expect(ids({ scope: 'shared' })).toEqual([3]);
  });
  it('sorts by title, artist and recently played', () => {
    expect(ids({ scope: 'all', sort: 'title' })).toEqual([1, 2, 3]);
    expect(ids({ scope: 'all', sort: 'artist' })).toEqual([2, 3, 1]);
    expect(ids({ scope: 'all', sort: 'opened' })[0]).toBe(2);
  });
});
