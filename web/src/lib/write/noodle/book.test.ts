import { describe, expect, it } from 'vitest';
import { memoryKV } from '../../offline/kv';
import type { Idea } from '../types';
import { type IdeasApi, KEEP_MS, NoodleBook, secondsIn, spread } from './book';

class Refusal extends Error {
  status = 0;
}
const no = (status: number, message = 'no') => Object.assign(new Refusal(message), { status });

function server() {
  const ideas: Idea[] = [];
  let id = 0;
  const s = {
    ideas,
    fail: null as null | ((what: string) => unknown),
    /** Done, but the answer never arrives. */
    lose: '' as string,
    sent: [] as { recorded_at: string; name: string }[],
  };
  const step = <T>(what: string, f: () => T): Promise<T> => {
    const e = s.fail?.(what);
    if (e) return Promise.reject(e);
    const v = f();
    if (s.lose === what) {
      s.lose = '';
      return Promise.reject(new Error('gone quiet'));
    }
    return Promise.resolve(v);
  };
  const api: IdeasApi = {
    create: (p) => step('create', () => (ideas.push({ id: ++id, kind: 'audio', title: p.title, body: p.body, key: p.key, clips: [], created_at: '', updated_at: '' } as unknown as Idea), ideas[ideas.length - 1])),
    patch: (i, p) => step('patch', () => Object.assign(ideas.find((x) => x.id === i)!, p)),
    remove: (i) => step('remove', () => void ideas.splice(ideas.findIndex((x) => x.id === i), 1)),
    list: () => step('list', () => ideas),
    upload: (b, p) =>
      step('upload', () => {
        const i = ideas.find((x) => x.id === p.idea_id);
        if (!i) throw no(404);
        s.sent.push(p);
        i.clips.push({ name: p.name, duration_ms: p.duration_ms, size: b.size } as never);
      }),
    refusal: (e) => (e instanceof Refusal ? { status: e.status, message: e.message } : null),
  };
  return Object.assign(s, { api });
}

function disk() {
  const m = new Map<string, Blob>();
  return { m, get: async (n: string) => m.get(n) ?? null, size: async (n: string) => m.get(n)?.size ?? 0, del: async (n: string) => void m.delete(n), list: async () => [...m.keys()] };
}

const RATE = 1000;
const world = () => {
  const w = { kv: memoryKV(), files: disk(), srv: server(), t: Date.parse('2027-02-03T20:00:00Z'), live: new Set<string>() };
  const open = () => new NoodleBook(w.kv, w.files, w.srv.api, { now: () => w.t, live: async () => w.live });
  return Object.assign(w, { open });
};
const pcm = (sec: number) => new Blob([new Uint8Array(Math.round(sec * RATE) * 4)]);

/** A session of two whole pieces, and a third being written when the tab closed. */
async function cutOff(w: ReturnType<typeof world>) {
  const b = w.open();
  const s = await b.begin(RATE, 1);
  for (const n of [0, 1]) {
    w.files.m.set(`${s.id}.${n}.bin`, new Blob(['x']));
    w.t += 30_000;
    await b.piece(s.id, n, 30 * RATE);
  }
  w.files.m.set(`${s.id}.2.pcm`, pcm(12.5));
  w.files.m.set(`${s.id}.3.pcm`, new Blob([]));
  return s.id;
}

describe('a session', () => {
  it('is all there after the tab closes on it', async () => {
    const w = world();
    const id = await cutOff(w);
    const b = w.open();
    await b.load();
    const s = b.sessions.get(id)!;
    expect(s).toMatchObject({ state: 'ended', cutOff: true, pieces: [30_000, 30_000, 12_500] });
    expect(secondsIn(s)).toBe(72.5);
    expect(s.end - s.at).toBe(72_500);
  });
  it('is left alone while another tab is recording it', async () => {
    const w = world();
    const id = await cutOff(w);
    w.live.add(id);
    const b = w.open();
    await b.load();
    expect(b.sessions.get(id)!.state).toBe('live');
    expect(w.files.m.size).toBe(4);
  });
  it('goes, with its audio, once its time is up, and not before', async () => {
    const w = world();
    const id = await cutOff(w);
    await w.open().load();
    w.files.m.set('nobodys.bin', new Blob(['?']));
    w.t += KEEP_MS - 1000;
    const b = w.open();
    await b.load();
    expect(b.sessions.has(id)).toBe(true);
    expect(w.files.m.has('nobodys.bin')).toBe(false);
    w.t += 60_000;
    const c = w.open();
    await c.load();
    expect(c.sessions.size).toBe(0);
    expect(w.files.m.size).toBe(0);
    expect(w.kv.data.size).toBe(0);
  });
  it('finds its seconds across pieces', async () => {
    const s = { rate: RATE, pieces: [30_000, 20_000, 30_000] } as never;
    expect(spread(s, 29, 51)).toEqual([
      { n: 0, from: 29_000, to: 30_000, at: 0 },
      { n: 1, from: 0, to: 20_000, at: 1000 },
      { n: 2, from: 0, to: 1000, at: 21_000 },
    ]);
    expect(spread(s, 79, 200)).toEqual([{ n: 2, from: 29_000, to: 30_000, at: 0 }]);
  });
});

describe('what is kept', () => {
  async function kept(w: ReturnType<typeof world>, b = w.open(), clips = [{ size: 3, ms: 4000 }]) {
    const s = await b.begin(RATE, 1);
    await b.piece(s.id, 0, 30_000);
    await b.end(s.id);
    const k = await b.mark({ session: s.id, a: 10, b: 14, name: 'Riff in E', key: 'E', note: '', from: 'that' });
    clips.forEach((_, n) => w.files.m.set(`${k.id}.${n}.bin`, new Blob(['abc'])));
    return { b, s: s.id, k: k.id, clips };
  }
  it('goes to the inbox once, with when it was played, and its copy here goes', async () => {
    const w = world();
    const { b, k, clips } = await kept(w);
    await b.trim(k, 11, 14);
    await b.ready(k, clips);
    await b.run();
    expect(w.srv.ideas).toMatchObject([{ title: 'Riff in E', key: 'E', clips: [{ name: 'Riff in E', duration_ms: 4000 }] }]);
    expect(w.srv.sent[0].recorded_at).toBe('2027-02-03T20:00:11.000Z');
    expect(b.keeps.get(k)!.state).toBe('sent');
    expect([...w.files.m.keys()]).toEqual([]);
    await b.run();
    expect(w.srv.ideas).toHaveLength(1);
  });
  it('waits for a connection, and is not sent twice when an answer gets lost', async () => {
    for (const step of ['create', 'upload']) {
      const w = world();
      const { b, k, clips } = await kept(w, undefined, [{ size: 3, ms: 4000 }, { size: 3, ms: 5000 }]);
      w.srv.fail = () => new Error('offline');
      await b.ready(k, clips);
      await b.run();
      expect(b.waiting()).toHaveLength(1);
      expect(b.keeps.get(k)!.stuck).toBeUndefined();
      w.srv.fail = null;
      w.srv.lose = step;
      await b.run();
      // The app's closed and opened again meanwhile.
      const c = w.open();
      await c.run();
      expect(c.keeps.get(k)!.state).toBe('sent');
      expect(w.srv.ideas).toHaveLength(1);
      expect(w.srv.ideas[0].clips.map((x) => x.name)).toEqual(['Riff in E 1', 'Riff in E 2']);
    }
  });
  it('holds on to its session until it has been cut out of it', async () => {
    const w = world();
    const { b, s, k, clips } = await kept(w);
    expect(await b.forget(s)).toBe(false);
    w.t += KEEP_MS * 2;
    const c = w.open();
    await c.load();
    expect(c.sessions.has(s)).toBe(true);
    w.srv.fail = () => new Error('offline');
    await c.ready(k, clips);
    await c.run();
    // A copy of its own now: the session can go, and it still gets there.
    expect(await c.forget(s)).toBe(true);
    expect(w.files.m.size).toBe(1);
    w.srv.fail = null;
    await c.run();
    expect(w.srv.ideas).toHaveLength(1);
    expect(c.keeps.size).toBe(0);
    expect(w.files.m.size).toBe(0);
  });
  it('stops and says so when the server won’t have it, and goes when asked again', async () => {
    const w = world();
    const { b, k, clips } = await kept(w);
    w.srv.fail = (what) => (what === 'upload' ? no(413, 'no space left') : null);
    await b.ready(k, clips);
    await b.run();
    expect(b.keeps.get(k)).toMatchObject({ state: 'ready', stuck: true, error: 'no space left' });
    w.srv.fail = null;
    await b.retry();
    expect(w.srv.ideas).toMatchObject([{ clips: [{}] }]);
    expect(b.keeps.get(k)!.state).toBe('sent');
  });
  it('can be renamed and thrown away wherever it is', async () => {
    const w = world();
    const { b, k, clips } = await kept(w);
    await b.ready(k, clips);
    await b.run();
    await b.rename(k, 'Chorus?');
    expect(w.srv.ideas[0].title).toBe('Chorus?');
    await b.discard(k);
    expect(w.srv.ideas).toEqual([]);
    expect(b.keeps.size).toBe(0);
    const two = await kept(w);
    await two.b.discard(two.k);
    expect(two.b.keeps.size).toBe(0);
  });
});
