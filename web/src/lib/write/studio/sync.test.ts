import { beforeEach, describe, expect, it } from 'vitest';
import { memoryKV } from '../../offline/kv';
import type { PartInput, Take } from '../types';
import { type EncodedTake, Refused, TakeSync, type TakesApi, type TakeStore } from './sync';

const blob = (n: number, fill = 1) => new Blob([new Uint8Array(n).fill(fill)]);

class Disk implements TakeStore {
  files = new Map<string, Blob>();
  encodes = 0;
  async encode(take: string): Promise<EncodedTake> {
    this.encodes++;
    const raw = this.files.get(take + '.pcm');
    if (!raw) throw new Error('gone');
    this.files.set(take + '.bin', blob(1000, 7));
    return { size: 1000, sha256: 'x', peaks: '', duration_ms: 1, mime: 'audio/flac' };
  }
  get = async (n: string) => this.files.get(n) ?? null;
  put = async (n: string, b: Blob) => void this.files.set(n, b);
  size = async (n: string) => this.files.get(n)?.size ?? 0;
  del = async (n: string) => void this.files.delete(n);
  list = async () => [...this.files.keys()];
}

class Server implements TakesApi {
  parts = new Map<string, number[]>();
  done = new Map<string, Take>();
  begins = 0;
  sent: [number, number][] = [];
  /** Called before each append. */
  trouble: (offset: number) => void = () => {};
  refuse: Refused | null = null;
  uids: string[] = [];
  sentAs: { recorded_at?: string; sent_at?: string; print?: string }[] = [];
  async begin(_: number, p: { uid: string; size: number; name: string; recorded_at?: string; sent_at?: string; print?: string }) {
    this.begins++;
    this.sentAs.push({ recorded_at: p.recorded_at, sent_at: p.sent_at, ...('print' in p ? { print: p.print } : {}) });
    if (this.refuse) throw this.refuse;
    const t = this.done.get(p.uid);
    if (t) return { offset: p.size, take: t };
    if (!this.uids.includes(p.uid)) this.uids.push(p.uid);
    if (!this.parts.has(p.uid)) this.parts.set(p.uid, []);
    return { id: this.uids.indexOf(p.uid) + 1, offset: this.parts.get(p.uid)!.length };
  }
  async append(id: number, offset: number, chunk: Blob) {
    const uid = this.uids[id - 1];
    const have = this.parts.get(uid)!;
    this.trouble(offset);
    if (offset !== have.length) throw new Refused('not there', 409, have.length);
    this.sent.push([offset, chunk.size]);
    have.push(...new Uint8Array(await chunk.arrayBuffer()));
    if (have.length < 1000) return { offset: have.length };
    const take = { id: 40 + id, uid, kind: 'take', name: '', url: '/a', channels: 1, sample_rate: 48000, rec: {} } as unknown as Take;
    this.done.set(uid, take);
    return { offset: 1000, take };
  }
  fetched = 0;
  audio = async () => {
    this.fetched++;
    return blob(500);
  };
}

let kv: ReturnType<typeof memoryKV>;
let disk: Disk;
let srv: Server;
let now = 1000;
const make = (o: ConstructorParameters<typeof TakeSync>[3] = {}) => new TakeSync(kv, disk, srv, { now: () => now, chunk: 300, ...o });
const start = (uid: string) => ({ uid, draft: 5, name: 'Take', channels: 1, rate: 100, rec: {} });

beforeEach(() => {
  kv = memoryKV();
  disk = new Disk();
  srv = new Server();
  now = 1000;
});

describe('takes between device and server', () => {
  it('goes from recording to the server, and the raw audio goes only once encoded', async () => {
    const s = make();
    await s.begin(start('a'));
    disk.files.set('a.pcm', blob(4000));
    expect(s.waiting()).toHaveLength(1);
    await s.recorded('a', 1000);
    await s.run();
    expect(s.get('a')).toMatchObject({ state: 'synced', id: 41 });
    expect(srv.sent).toEqual([[0, 300], [300, 300], [600, 300], [900, 100]]);
    expect([...disk.files.keys()]).toEqual(['a.bin']);
    expect(s.waiting()).toHaveLength(0);
  });

  it('sends what a mixdown was made from with it, also after a restart', async () => {
    const s = make({ online: () => false });
    disk.files.set('m.bin', blob(1000));
    await s.add({ ...start('m'), kind: 'mix', print: '1-0123456789abcdef' }, { size: 1000, sha256: 'x', peaks: '', duration_ms: 1, mime: 'audio/flac' });
    await make().run();
    expect(srv.sentAs[0].print).toBe('1-0123456789abcdef');
  });

  it('loses the connection part way: carries on from there, also after a restart', async () => {
    let s = make();
    await s.begin(start('a'));
    disk.files.set('a.pcm', blob(4000));
    srv.trouble = (at) => {
      if (at === 600) throw new TypeError('network');
    };
    await s.recorded('a', 1000);
    await s.run();
    expect(s.get('a')?.state).toBe('ready');
    srv.trouble = () => {};
    s = make();
    await s.run();
    expect(s.get('a')?.state).toBe('synced');
    expect(srv.sent.map((x) => x[0])).toEqual([0, 300, 600, 900]);
    expect(disk.encodes).toBe(1);
  });

  it('says when it was recorded, however much later it goes', async () => {
    const s = make();
    now = Date.UTC(2027, 0, 20, 19, 30);
    await s.begin(start('a'));
    disk.files.set('a.pcm', blob(4000));
    now += 60_000;
    await s.recorded('a', 1000);
    now = Date.UTC(2027, 1, 8, 20);
    await s.run();
    expect(srv.sentAs[0]).toEqual({ recorded_at: '2027-01-20T19:30:00.000Z', sent_at: '2027-02-08T20:00:00.000Z' });
  });

  it('a part for someone else’s song stays here until it’s sent', async () => {
    const part = { track: { id: 't', name: '', kind: 'bass', vol: 1, pan: 0, regions: [] } } as unknown as PartInput;
    let s = make();
    await s.begin({ ...start('a'), part, hold: true });
    disk.files.set('a.pcm', blob(4000));
    await s.recorded('a', 1000);
    await s.run();
    expect(srv.begins).toBe(0);
    s = make(); // the page is left, and opened again
    await s.run();
    expect(srv.begins).toBe(0);
    await s.release('a', { ...part, note: 'low' });
    await s.run();
    expect(s.get('a')?.state).toBe('synced');
  });

  it('goes where the server says it is, and gives up on endless damage', async () => {
    const s = make();
    await s.begin(start('a'));
    disk.files.set('a.pcm', blob(4000));
    let once = true;
    srv.trouble = (at) => {
      if (at === 900 && once) {
        once = false;
        srv.parts.set('a', []);
        throw new Refused('damaged', 409, 0);
      }
    };
    await s.recorded('a', 1000);
    await s.run();
    expect(s.get('a')?.state).toBe('synced');
    await s.begin(start('b'));
    disk.files.set('b.pcm', blob(4000));
    srv.trouble = () => {
      throw new Refused('damaged', 409, 0);
    };
    await s.recorded('b', 1000);
    await s.run();
    expect(s.get('b')).toMatchObject({ state: 'ready', error: 'damaged', stuck: true });
    expect(disk.files.has('b.bin')).toBe(true);
  });

  it('no space on the server: says so, keeps the audio, tries again when asked', async () => {
    const s = make();
    srv.refuse = new Refused('Recordings are full', 413);
    await s.begin(start('a'));
    disk.files.set('a.pcm', blob(4000));
    await s.recorded('a', 1000);
    await s.run();
    expect(s.get('a')).toMatchObject({ error: 'Recordings are full', stuck: true });
    const n = srv.begins;
    await s.run();
    expect(srv.begins).toBe(n);
    await s.evict(0);
    expect(disk.files.has('a.bin')).toBe(true);
    srv.refuse = null;
    await s.retry();
    expect(s.get('a')?.state).toBe('synced');
  });

  it('finds recordings a crash cut short, but not ones another tab is making, nor empty ones', async () => {
    let s = make();
    for (const u of ['a', 'b', 'c']) await s.begin(start(u));
    disk.files.set('a.pcm', blob(4 * 250 + 2));
    disk.files.set('b.pcm', blob(4 * 10));
    disk.files.set('c.pcm', blob(4000));
    s = make({ live: async () => new Set(['c']) });
    const cut = await s.interrupted();
    expect(cut.map((t) => [t.uid, t.frames])).toEqual([['a', 250]]);
    expect(s.get('b')).toBeUndefined();
    await s.recorded('a', cut[0].frames);
    await s.run();
    expect(s.get('a')?.state).toBe('synced');
    expect(s.get('c')?.state).toBe('recording');
  });

  it('encoded but cut short before the journal knew: encodes again from the raw audio', async () => {
    let s = make();
    await s.begin(start('a'));
    disk.files.set('a.pcm', blob(4000));
    disk.files.set('a.bin', blob(10));
    await kv.put('t:a', { ...s.get('a'), state: 'ready', enc: { size: 1000, sha256: 'x', peaks: '', duration_ms: 1, mime: '' } });
    s = make();
    await s.run();
    expect(s.get('a')?.state).toBe('synced');
    expect(disk.encodes).toBe(1);
  });

  it('fetches once, plays from here after; lets go of the least used, and only of what is on the server', async () => {
    const s = make({ online: () => false });
    const remote = (uid: string) => ({ uid, id: 1, kind: 'take', url: '/x', name: '', channels: 1, sample_rate: 48000, rec: {} }) as unknown as Take;
    for (const u of ['x', 'y', 'z']) {
      now += 100_000;
      await Promise.all([s.audio(u, remote(u)), s.audio(u, remote(u))]);
    }
    expect(srv.fetched).toBe(3);
    now += 100_000;
    await s.audio('x', remote('x'));
    expect(srv.fetched).toBe(3);
    await s.begin(start('mine'));
    disk.files.set('mine.pcm', blob(4000));
    disk.files.set('stray.part', blob(4));
    await s.recorded('mine', 1000);
    await s.run();
    await s.evict(600);
    expect([...disk.files.keys()].sort()).toEqual(['mine.bin', 'x.bin']);
    await s.evict(0);
    expect([...disk.files.keys()]).toEqual(['mine.bin']);
  });

  it('deleted before it was sent: not sent, back with an undo, gone after two weeks', async () => {
    const s = make({ online: () => false });
    await s.begin(start('a'));
    disk.files.set('a.pcm', blob(4000));
    await s.recorded('a', 1000);
    await s.run();
    await s.trash('a', true);
    expect(s.waiting()).toHaveLength(0);
    await s.reconcile(5, new Set(['a']));
    expect(s.waiting()).toHaveLength(1);
    await s.trash('a', true);
    now += 15 * 24 * 3600_000;
    await s.run();
    expect(disk.files.size).toBe(0);
  });

  it('signing out takes what is on the server and leaves what is not', async () => {
    let online = true;
    const s = make({ online: () => online });
    for (const u of ['a', 'b']) {
      await s.begin(start(u));
      disk.files.set(u + '.pcm', blob(4000));
      await s.recorded(u, 1000);
      await s.run();
      online = false;
    }
    expect(await s.leave()).toBe(1);
    expect([...disk.files.keys()]).toEqual(['b.bin']);
  });
});
