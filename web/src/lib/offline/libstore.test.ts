import { describe, expect, it } from 'vitest';
import type { LibrarySyncPage } from '../api';
import { rowArtist, rowId, rowTitle, type Row } from '../libindex';
import { memoryKV } from './kv';
import { indexBytes, loadIndex, packShard, putRow, saveIndex, SHARD_IDS, syncIndex, unpackShard, type FetchPage, type Index } from './libstore';

// A small stand-in for GET /api/library/sync (libapi.go), with the same rules.
class Server {
  epoch = 'e1';
  rev = 1;
  floor = 0;
  songs = new Map<number, { title: string; artist: string; rev: number; visible: boolean; mine: boolean }>();
  tomb = new Map<number, number>();
  calls = 0;

  put(id: number, title: string, over: Partial<{ visible: boolean; mine: boolean; artist: string }> = {}) {
    this.rev++;
    const old = this.songs.get(id);
    this.songs.set(id, { title, artist: over.artist ?? old?.artist ?? 'Band', rev: this.rev, visible: over.visible ?? old?.visible ?? true, mine: over.mine ?? old?.mine ?? true });
    this.tomb.delete(id);
  }
  del(id: number) {
    this.rev++;
    this.songs.delete(id);
    this.tomb.set(id, this.rev);
  }
  visible() {
    return [...this.songs].filter(([, s]) => s.visible).sort((a, b) => a[0] - b[0]);
  }
  sig() {
    return this.visible()
      .map(([id, s]) => id + (s.mine ? 'm' : 'o'))
      .join('.');
  }
  fetch(limit: number): FetchPage {
    return async (q) => {
      this.calls++;
      const all = this.visible();
      const first = !q.after;
      let full = !!q.full;
      let vis = !!q.vis;
      if (first) {
        if (q.epoch !== this.epoch || q.since <= 0 || q.since > this.rev || q.since < this.floor) full = true;
        else if (q.sig !== this.sig()) vis = true;
      }
      const out: LibrarySyncPage = { epoch: this.epoch, rev: this.rev, full, vis, more: false, after: 0, total: all.length, rows: [], names: [], types: [], gone: [], sig: this.sig(), people: {}, groups: [] };
      if (first && !full) for (const [id, r] of this.tomb) if (r > q.since) out.gone.push(id);
      if (first && vis) {
        let last = 0;
        out.ids = all.map(([id]) => ((d) => ((last = id), d.toString(36)))(id - last)).join(',');
      }
      for (const [id, s] of all) {
        if (id <= (q.after ?? 0)) continue;
        if (!(full || (vis && !s.mine) || s.rev > q.since)) continue;
        if (out.rows.length === limit) {
          out.more = true;
          break;
        }
        let ai = out.names.indexOf(s.artist);
        if (ai < 0) ai = out.names.push(s.artist) - 1;
        if (!out.types.length) out.types.push('Chords');
        out.rows.push([id, id, s.title, ai, 0, s.rev, 0, 0, s.mine ? 0 : 2]);
        out.after = id;
      }
      if (!out.more) out.after = 0;
      return out;
    };
  }
}

const titles = (idx: Index) => new Map([...idx.rows.values()].map((r) => [rowId(r), rowTitle(r)]));
const expected = (s: Server) => new Map(s.visible().map(([id, x]) => [id, x.title]));

describe('the offline library index', () => {
  it('copies everything first, in pages, then only what changed', async () => {
    const s = new Server();
    for (let i = 1; i <= 25; i++) s.put(i, 'Song ' + i, { artist: i % 2 ? 'Odd' : 'Even' });
    const idx: Index = { rows: new Map(), state: null };
    const r1 = await syncIndex(idx, s.fetch(10));
    expect(r1.full).toBe(true);
    expect(r1.pages).toBe(3);
    expect(titles(idx)).toEqual(expected(s));
    expect(rowArtist(idx.rows.get(3)!)).toBe('Odd');

    s.put(4, 'Song four');
    s.del(7);
    s.put(30, 'New one');
    const r2 = await syncIndex(idx, s.fetch(10));
    expect(r2.full).toBe(false);
    expect([...r2.changed].sort()).toEqual([30, 4]);
    expect([...r2.removed]).toEqual([7]);
    expect(titles(idx)).toEqual(expected(s));

    // Nothing changed: nothing comes.
    const r3 = await syncIndex(idx, s.fetch(10));
    expect(r3.changed.size + r3.removed.size).toBe(0);
  });

  it('drops songs no longer visible, and gets ones newly visible with older revisions', async () => {
    const s = new Server();
    for (let i = 1; i <= 8; i++) s.put(i, 'S' + i, { mine: i <= 4 });
    s.put(9, 'Band song', { mine: false, visible: false });
    const idx: Index = { rows: new Map(), state: null };
    await syncIndex(idx, s.fetch(3));
    // A band left (5 and 6 go), another joined (9 shows, unchanged since long ago).
    const a = s.songs.get(5)!;
    a.visible = false;
    s.songs.get(6)!.visible = false;
    s.songs.get(9)!.visible = true;
    const r = await syncIndex(idx, s.fetch(3));
    expect(r.full).toBe(false);
    expect(titles(idx)).toEqual(expected(s));
    expect(r.removed).toEqual(new Set([5, 6]));
  });

  it('starts again after a restore (another epoch) or when too old for the tombstones', async () => {
    const s = new Server();
    for (let i = 1; i <= 5; i++) s.put(i, 'S' + i);
    const idx: Index = { rows: new Map(), state: null };
    await syncIndex(idx, s.fetch(100));
    s.epoch = 'e2';
    s.songs.delete(2); // gone without a tombstone (another database)
    let r = await syncIndex(idx, s.fetch(100));
    expect(r.full).toBe(true);
    expect(titles(idx)).toEqual(expected(s));
    s.del(3);
    s.floor = s.rev + 1; // tombstones pruned
    s.rev++;
    r = await syncIndex(idx, s.fetch(100));
    expect(r.full).toBe(true);
    expect(titles(idx)).toEqual(expected(s));
  });

  it('stays as it was when a page fails', async () => {
    const s = new Server();
    for (let i = 1; i <= 9; i++) s.put(i, 'S' + i);
    const idx: Index = { rows: new Map(), state: null };
    await syncIndex(idx, s.fetch(100));
    const before = titles(idx);
    const state = idx.state;
    s.put(1, 'changed');
    s.put(8, 'changed too');
    const f = s.fetch(1);
    let n = 0;
    await expect(syncIndex(idx, (q) => (n++ === 1 ? Promise.reject(new Error('offline')) : f(q)))).rejects.toThrow();
    expect(titles(idx)).toEqual(before);
    expect(idx.state).toBe(state);
    await syncIndex(idx, s.fetch(1));
    expect(titles(idx)).toEqual(expected(s));
  });

  it('agrees with the server through random changes', async () => {
    const s = new Server();
    const idx: Index = { rows: new Map(), state: null };
    let seed = 7;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed % n);
    for (let round = 0; round < 40; round++) {
      for (let k = 0; k < 15; k++) {
        const id = 1 + rnd(60);
        const op = rnd(10);
        if (op < 5) {
          const mine = rnd(3) > 0;
          s.put(id, `T${id}.${round}`, { mine, visible: mine || s.songs.get(id)?.visible });
        }
        else if (op < 7 && s.songs.has(id)) s.del(id);
        // Only others' songs come and go with bands and friends: my own always show.
        else if (s.songs.has(id) && !s.songs.get(id)!.mine) s.songs.get(id)!.visible = !s.songs.get(id)!.visible;
      }
      if (round % 13 === 12) s.epoch = 'e' + round;
      await syncIndex(idx, s.fetch(1 + rnd(20)));
      expect(titles(idx)).toEqual(expected(s));
    }
  });

  it('saves to shards and reads back; a one-row change writes one shard', async () => {
    const s = new Server();
    for (let i = 1; i <= 100; i++) s.put(i, 'S' + i);
    const kv = memoryKV();
    const idx: Index = { rows: new Map(), state: null };
    const res = await syncIndex(idx, s.fetch(1000));
    await saveIndex(kv, idx, res);
    const back = await loadIndex(kv);
    expect(titles(back)).toEqual(titles(idx));
    expect(back.state).toEqual(idx.state);

    const writes: string[] = [];
    const put = kv.put;
    kv.put = async (key, v) => {
      writes.push(key);
      return put(key, v);
    };
    s.put(SHARD_IDS * 2 + 5, 'In another shard');
    await saveIndex(kv, idx, await syncIndex(idx, s.fetch(1000)));
    expect(writes).toEqual(['lib:2', 'lib:meta']);
    expect(idx.state?.shards).toEqual([0, 2]);
    expect((await loadIndex(kv)).rows.size).toBe(101);
    const r: Row = [...idx.rows.get(5)!];
    r[2] = 'Starred here';
    writes.length = 0;
    await putRow(kv, idx, r);
    expect(writes).toEqual(['lib:0', 'lib:meta']);
    // The song in shard 2 goes: so does the shard.
    s.del(SHARD_IDS * 2 + 5);
    await saveIndex(kv, idx, await syncIndex(idx, s.fetch(1000)));
    expect(kv.data.has('lib:2')).toBe(false);
    expect(idx.state?.shards).toEqual([0]);
    expect(rowTitle((await loadIndex(kv)).rows.get(5)!)).toBe('Starred here');
    expect(indexBytes(idx)).toBeGreaterThan(100 * 10);
  });

  it('writes a group id once for versions one after another', () => {
    const rows: Row[] = [
      [3, 77, 'A', 'X', 'Chords'],
      [1, 77, 'A', 'X', 'Tabs'],
      [2, 77, 'A', 'Y', 'Chords'],
      [4, 0, 'Written here', 'X', 'Chords'],
      [5, 0, 'And another', 'X', 'Chords'],
      [6, 9, 'B', 'X', 'Chords'],
    ];
    const sh = packShard(rows);
    expect(sh.r.map((r) => r[1])).toEqual([77, 0, 0, -1, 0, 9]);
    expect(sh.n).toEqual(['X', 'Y']);
    expect(unpackShard(JSON.parse(JSON.stringify(sh)))).toEqual(rows.slice().sort((a, b) => (a[0] as number) - (b[0] as number)));
  });

  it('is empty with nothing saved', async () => {
    const idx = await loadIndex(memoryKV());
    expect(idx.rows.size).toBe(0);
    expect(idx.state).toBeNull();
  });
});
