// The band store against a fake server: EventSource and fetch are stubbed,
// timers are fake, and the "browser" is a URL that router.go updates.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BandView } from './logic';

class FakeES {
  static all: FakeES[] = [];
  listeners: Record<string, ((e: { data: string }) => void)[]> = {};
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(readonly url: string) {
    FakeES.all.push(this);
  }
  addEventListener(name: string, f: (e: { data: string }) => void) {
    (this.listeners[name] ??= []).push(f);
  }
  close() {
    this.closed = true;
  }
  emit(name: string, data: unknown) {
    for (const f of this.listeners[name] ?? []) f({ data: JSON.stringify(data) });
  }
  open() {
    this.onopen?.();
  }
  fail() {
    this.onerror?.();
  }
  static last() {
    return FakeES.all[FakeES.all.length - 1];
  }
}

type Call = { method: string; url: string; body: any };
let calls: Call[] = [];
let respond: (c: Call) => { status: number; body?: unknown } = () => ({ status: 204 });

function memoryStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
}

const loc = { pathname: '/setlists/7', search: '', origin: 'http://band.test' };
function setURL(href: string) {
  const u = new URL(href, loc.origin);
  loc.pathname = u.pathname;
  loc.search = u.search;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  FakeES.all = [];
  calls = [];
  respond = () => ({ status: 204 });
  setURL('/setlists/7');
  vi.stubGlobal('location', loc);
  vi.stubGlobal('history', { pushState: (_: unknown, __: string, h: string) => setURL(h), replaceState: (_: unknown, __: string, h: string) => setURL(h) });
  vi.stubGlobal('addEventListener', () => {});
  vi.stubGlobal('scrollTo', () => {});
  vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: () => {} });
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('EventSource', FakeES);
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const c = { method: init.method ?? 'GET', url, body: init.body ? JSON.parse(init.body as string) : undefined };
    calls.push(c);
    const r = respond(c);
    return new Response(r.status === 204 ? null : JSON.stringify(r.body ?? {}), { status: r.status });
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function load() {
  return import('./band.svelte');
}

const view = (p: Partial<BandView> = {}): BandView => ({
  id: 'S1',
  code: 'ABC234',
  setlist_id: 7,
  setlist_name: 'Gig',
  leader: 'u1',
  leader_name: 'Alex',
  allow_guests: false,
  state: { pos: -1, song_id: 0, page: 0, pages: 1, scroll: 0, stage: false, transpose: 0, seq: 1 },
  members: [],
  ...p,
});

const flush = async (ms = 0) => {
  await vi.advanceTimersByTimeAsync(ms);
};

describe('band store: following', () => {
  it('joins, follows the leader, and stops following when browsing', async () => {
    const b = await load();
    b.join('S1', 7, 2);
    const es = FakeES.last();
    expect(es.url).toBe('/api/band/sessions/S1/events');
    expect(b.band.status).toBe('connecting');
    es.open();
    expect(b.band.status).toBe('live');
    es.emit('hello', { you: 'u2' });
    es.emit('session', view({ state: { ...view().state, pos: 1, song_id: 12 } }));
    // Sent to the leader's song.
    expect(loc.pathname + loc.search).toBe('/song/12?setlist=7&i=1');
    b.setHere({ pos: 1, songId: 12 });
    expect(b.band.following).toBe(true);
    expect(b.mirroring()).toBe(true);

    // Leader moves on: so do we, into stage mode if we're in it.
    b.band.inStage = true;
    es.emit('state', { ...view().state, pos: 2, song_id: 13, seq: 2 });
    expect(loc.pathname + loc.search).toBe('/song/13?setlist=7&i=2&stage=1');
    b.setHere({ pos: 2, songId: 13 });

    // Opening another song by hand: browsing now, and the band hears so.
    b.setHere({ pos: 0, songId: 11 });
    expect(b.band.following).toBe(false);
    await flush(300);
    const me = calls.filter((c) => c.url.endsWith('/me')).pop()!;
    expect(me.body).toEqual({ following: false, pos: 0, song_id: 11 });
    // The leader moving doesn't drag us along...
    es.emit('state', { ...view().state, pos: 3, song_id: 14, seq: 3 });
    expect(loc.search).toBe('?setlist=7&i=2&stage=1');
    // ...until re-sync.
    b.resync();
    expect(loc.pathname + loc.search).toBe('/song/14?setlist=7&i=3&stage=1');
  });

  it("isn't fooled by the leader moving twice before a page opens", async () => {
    const b = await load();
    b.join('S1', 7, 2);
    const es = FakeES.last();
    es.open();
    es.emit('hello', { you: 'u2' });
    es.emit('session', view({ state: { ...view().state, pos: 1, song_id: 12 } }));
    es.emit('state', { ...view().state, pos: 2, song_id: 13, seq: 2 });
    b.setHere({ pos: 1, songId: 12 }); // song 1 finally opens, the leader is already on 2
    expect(b.band.following).toBe(true);
    expect(loc.pathname + loc.search).toBe('/song/13?setlist=7&i=2'); // and catches up
  });

  it('shows a fresh cue once, not one from the snapshot', async () => {
    const b = await load();
    b.join('S1', 7, 2);
    const es = FakeES.last();
    es.open();
    es.emit('session', view({ state: { ...view().state, cue: { id: 4, kind: 'next', at: 1 } } }));
    expect(b.band.cue).toBeNull();
    es.emit('state', { ...view().state, cue: { id: 5, kind: 'countin', at: 2 }, seq: 2 });
    expect(b.band.cue?.kind).toBe('countin');
    await flush(4000);
    expect(b.band.cue).toBeNull();
  });
});

describe('band store: leading', () => {
  it('reports moves in one POST per burst, only when changed', async () => {
    const b = await load();
    respond = (c) => (c.url.endsWith('/state') ? { status: 200, body: {} } : { status: 204 });
    b.join('S1', 7, 1);
    const es = FakeES.last();
    es.open();
    es.emit('hello', { you: 'u1' });
    es.emit('session', view());
    expect(b.isLeader()).toBe(true);

    b.setHere({ pos: 0, songId: 11 });
    b.report({ transpose: 2 });
    b.report({ page: 0, pages: 3 });
    await flush(50);
    const posts = calls.filter((c) => c.url.endsWith('/state'));
    expect(posts).toHaveLength(1);
    expect(posts[0].body).toMatchObject({ pos: 0, song_id: 11, transpose: 2, page: 0, pages: 3 });

    b.report({ transpose: 2, pages: 3 }); // nothing new
    await flush(50);
    expect(calls.filter((c) => c.url.endsWith('/state'))).toHaveLength(1);

    b.report({ page: 1 });
    await flush(50);
    expect(calls.filter((c) => c.url.endsWith('/state')).pop()!.body).toEqual({ page: 1 });
  });

  it('keeps a move made offline and sends it when it can', async () => {
    const b = await load();
    let down = true;
    respond = (c) => (c.url.endsWith('/state') && down ? { status: 503 } : { status: 200, body: {} });
    b.join('S1', 7, 1);
    const es = FakeES.last();
    es.open();
    es.emit('hello', { you: 'u1' });
    es.emit('session', view());
    b.report({ pos: 2, song_id: 13 });
    await flush(50);
    down = false;
    await flush(2100);
    const posts = calls.filter((c) => c.url.endsWith('/state'));
    expect(posts.length).toBeGreaterThanOrEqual(2);
    expect(posts.pop()!.body).toMatchObject({ pos: 2, song_id: 13 });
  });

  it('a follower cannot report', async () => {
    const b = await load();
    b.join('S1', 7, 2);
    const es = FakeES.last();
    es.open();
    es.emit('hello', { you: 'u2' });
    es.emit('session', view());
    b.report({ page: 3 });
    await flush(50);
    expect(calls.filter((c) => c.url.endsWith('/state'))).toHaveLength(0);
  });
});

describe('band store: connection', () => {
  it('reconnects with backoff after checking the session is still there', async () => {
    const b = await load();
    respond = (c) => (c.method === 'GET' ? { status: 200, body: view() } : { status: 204 });
    b.join('S1', 7, 2);
    const first = FakeES.last();
    first.open();
    first.emit('session', view());
    first.fail();
    expect(first.closed).toBe(true);
    expect(b.band.status).toBe('reconnecting');
    expect(FakeES.all).toHaveLength(1);
    await flush(1300); // first retry ≈ 1s
    expect(calls.some((c) => c.method === 'GET' && c.url === '/api/band/sessions/S1')).toBe(true);
    expect(FakeES.all).toHaveLength(2);
    // Server still down: the next wait is longer.
    FakeES.last().fail();
    await flush(1300);
    expect(FakeES.all).toHaveLength(2);
    await flush(1500);
    expect(FakeES.all).toHaveLength(3);
    FakeES.last().open();
    expect(b.band.status).toBe('live');
  });

  it('gives up cleanly when the session is gone (e.g. lost on a restart)', async () => {
    const b = await load();
    respond = (c) => (c.method === 'GET' ? { status: 404, body: { error: 'no such band session' } } : { status: 204 });
    b.join('S1', 7, 2);
    FakeES.last().fail();
    await flush(1300);
    expect(b.band.ctx).toBeNull();
    expect(b.band.status).toBe('idle');
    expect(b.band.notice).toMatch(/no longer running/);
    expect(sessionStorage.getItem('sg.band')).toBeNull();
  });

  it('reconnects when the stream goes quiet (no heartbeat)', async () => {
    const b = await load();
    respond = (c) => (c.method === 'GET' ? { status: 200, body: view() } : { status: 204 });
    b.join('S1', 7, 2);
    FakeES.last().open();
    FakeES.last().emit('session', view());
    await flush(20_000);
    FakeES.last().emit('ping', {});
    await flush(39_000);
    expect(FakeES.all).toHaveLength(1);
    await flush(2_000);
    expect(b.band.status).toBe('reconnecting');
    await flush(1_500);
    expect(FakeES.all).toHaveLength(2);
  });

  it('ends on "ended", and a reload rejoins the same session', async () => {
    let b = await load();
    b.join('S1', 7, 2);
    expect(JSON.parse(sessionStorage.getItem('sg.band')!).ctx.sid).toBe('S1');
    // Reload: a fresh module finds the saved session.
    vi.resetModules();
    b = await load();
    b.resume({ userId: 3 }); // someone else signed in: no
    expect(b.band.ctx).toBeNull();
    b.resume({ userId: 2 });
    expect(b.band.ctx).toMatchObject({ kind: 'user', sid: 'S1' });
    const es = FakeES.last();
    es.open();
    es.emit('ended', { reason: 'ended' });
    expect(es.closed).toBe(true);
    expect(b.band.ctx).toBeNull();
    expect(b.band.notice).toMatch(/ended/);
  });

  it('guests use the public link endpoints with their key', async () => {
    const b = await load();
    b.joinAsGuest('TOK', 'Sam');
    const es = FakeES.last();
    expect(es.url).toMatch(/^\/api\/public\/TOK\/band\/events\?key=[A-Za-z0-9_-]{16,}&name=Sam$/);
    es.open();
    es.emit('hello', { you: 'gabc' });
    es.emit('session', view({ state: { ...view().state, pos: 1, song_id: 12 } }));
    expect(loc.pathname + loc.search).toBe('/s/TOK?i=1');
    b.setFollowing(false);
    await flush(300);
    const me = calls.find((c) => c.url === '/api/public/TOK/band/me')!;
    expect(me.body.key).toBe(localStorage.getItem('sg.band.guest'));
    expect(me.body.following).toBe(false);
  });
});
