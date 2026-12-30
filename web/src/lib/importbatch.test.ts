import { describe, expect, it, vi } from 'vitest';
import { emptyState, Receiver, type BatchBody, type Readiness } from './importbatch';

const UG = 'https://tabs.ultimate-guitar.com';

function setup(ready: Readiness = 'ready') {
  let readiness = ready;
  const calls: BatchBody[] = [];
  let release: (() => void) | null = null;
  let hold = false;
  let fail: Error | null = null;
  const server = {
    known: vi.fn(async (ids: number[]) => ids.filter((i) => i % 2 === 0)),
    batch: vi.fn(async (b: BatchBody) => {
      calls.push(b);
      if (hold) await new Promise<void>((r) => (release = r));
      if (fail) throw fail;
      return { artist_id: 7, results: (b.items ?? []).map((it, i) => (it.content ? { ug_id: it.ug_id ?? 0, id: 100 + i, updated: i === 1 } : { ug_id: it.ug_id ?? 0, error: 'content is empty' })) };
    }),
  };
  const state = emptyState();
  const r = new Receiver(server, () => readiness, [UG, 'https://www.ultimate-guitar.com'], state);
  const sent: { msg: Record<string, unknown>; origin: string }[] = [];
  const source = { postMessage: (msg: unknown, origin: string) => sent.push({ msg: msg as Record<string, unknown>, origin }) };
  const send = (data: unknown, origin = UG) => r.handle({ origin, data, source });
  return {
    r, state, server, sent, send, calls,
    setReady: (x: Readiness) => (readiness = x),
    hold: (h: boolean) => (hold = h),
    release: () => release?.(),
    fail: (e: Error | null) => (fail = e),
  };
}

const item = (ug: number, title = 'Song ' + ug) => ({ format: 'ug', content: '[ch]C[/ch] x', ug_id: ug, title, type: 'Chords' });

describe('import-batch receiver', () => {
  it('ignores messages from anywhere but UG', async () => {
    const t = setup();
    await t.send({ type: 'ug:hello' }, 'https://evil.example');
    await t.send({ type: 'ug:hello' }, 'http://tabs.ultimate-guitar.com');
    expect(t.sent).toHaveLength(0);
    expect(t.state.connected).toBe(false);
  });

  it('says wait until signed in, then ready with the tabs already in the library', async () => {
    const t = setup('signin');
    await t.send({ type: 'ug:hello', ug_ids: [1, 2, 3, 4] });
    expect(t.sent[0]).toEqual({ msg: { type: 'tabernacle:wait', reason: 'signin' }, origin: UG });
    expect(t.state.connected).toBe(true);
    t.setReady('ready');
    await t.send({ type: 'ug:hello', ug_ids: [1, 2, 3, 4] });
    await t.send({ type: 'ug:hello', ug_ids: [1, 2, 3, 4] });
    expect(t.sent[1].msg).toEqual({ type: 'tabernacle:ready', version: 1, known: [2, 4] });
    expect(t.server.known).toHaveBeenCalledTimes(1);
    // Replies go back to exactly the sender's origin.
    expect(t.sent.every((s) => s.origin === UG)).toBe(true);
  });

  it('stores a batch, acking each step only after the server has it, and once per seq', async () => {
    const t = setup();
    const artist = { ug_artist_id: 33314, name: 'Ben Folds' };
    await t.send({ type: 'ug:batch-start', batch_id: 'b1', seq: 0, artist, total: 3, plan: [{ ug_id: 1, url: 'u', song: 'A' }, { id: 2 }, { id: 3 }] });
    expect(t.sent.pop()!.msg).toEqual({ type: 'tabernacle:ack', batch_id: 'b1', seq: 0 });
    expect(t.calls[0]).toMatchObject({ batch_id: 'b1', artist, pending: [{ ug_id: 1 }, { ug_id: 2 }, { ug_id: 3 }] });
    expect(t.state.artistId).toBe(7);

    t.hold(true);
    const chunk = { type: 'ug:batch-chunk', batch_id: 'b1', seq: 1, items: [item(1), item(2), { ...item(3), content: '' }] };
    const first = t.send(chunk);
    const resend = t.send(chunk); // the ack was slow: the sender resent
    await Promise.resolve();
    expect(t.sent).toHaveLength(0); // nothing acked before it's stored
    t.release();
    await first;
    await resend;
    expect(t.server.batch).toHaveBeenCalledTimes(2); // start + one chunk, not two
    expect(t.sent.map((s) => s.msg)).toEqual([
      { type: 'tabernacle:ack', batch_id: 'b1', seq: 1, stored: 2 },
      { type: 'tabernacle:ack', batch_id: 'b1', seq: 1, stored: 2 },
    ]);
    expect(t.state).toMatchObject({ received: 3, created: 1, updated: 1 });
    expect(t.state.failed).toEqual([{ ug_id: 3, url: undefined, song: 'Song 3', type: 'Chords', error: 'content is empty' }]);
    expect(t.state.recent.map((r) => r.title)).toEqual(['Song 2', 'Song 1']);
    // Later chunks carry the artist, so tabs link to it.
    expect(t.calls[1].artist).toEqual(artist);

    // A late duplicate of an old chunk is acked without storing again.
    t.hold(false);
    t.sent.length = 0;
    await t.send(chunk);
    expect(t.server.batch).toHaveBeenCalledTimes(2);
    expect(t.sent[0].msg.type).toBe('tabernacle:ack');

    await t.send({
      type: 'ug:batch-end', batch_id: 'b1', seq: 2, ok: 2, cancelled: true,
      failed: [{ ug_id: 9, url: 'https://tabs.ultimate-guitar.com/tab/x', song: 'Nine', error: 'HTTP 404' }],
      remaining: [{ id: 10, url: 'https://tabs.ultimate-guitar.com/tab/y', song: 'Ten', type: 'Tabs' }],
    });
    expect(t.calls[2].failed).toEqual([
      { ug_id: 9, url: 'https://tabs.ultimate-guitar.com/tab/x', song: 'Nine', type: '', error: 'HTTP 404' },
      { ug_id: 10, url: 'https://tabs.ultimate-guitar.com/tab/y', song: 'Ten', type: 'Tabs', error: 'Cancelled before it was fetched.' },
    ]);
    expect(t.state).toMatchObject({ ended: true, cancelled: true });
    expect(t.state.remaining).toHaveLength(1);
    expect(t.state.failed.map((f) => f.ug_id)).toEqual([3, 9]);
  });

  it("nacks what it couldn't store, and stores it on the resend", async () => {
    const t = setup();
    await t.send({ type: 'ug:batch-start', batch_id: 'b2', seq: 0, artist: { ug_artist_id: 1, name: 'A' }, total: 1 });
    t.fail(new Error("Can't reach the server"));
    const chunk = { type: 'ug:batch-chunk', batch_id: 'b2', seq: 1, items: [item(1)] };
    await t.send(chunk);
    expect(t.sent.pop()!.msg).toEqual({ type: 'tabernacle:nack', batch_id: 'b2', seq: 1, retry: true, error: "Can't reach the server" });
    expect(t.state.error).toBe("Can't reach the server");
    t.fail(null);
    await t.send(chunk);
    expect(t.sent.pop()!.msg).toMatchObject({ type: 'tabernacle:ack', seq: 1 });
    expect(t.state.created).toBe(1);
    expect(t.state.error).toBe('');
  });

  it('nacks while signed out, and rejects malformed messages', async () => {
    const t = setup('signin');
    await t.send({ type: 'ug:batch-start', batch_id: 'b3', seq: 0, artist: { name: 'A' } });
    expect(t.sent.pop()!.msg).toMatchObject({ type: 'tabernacle:nack', retry: true });
    t.setReady('ready');
    await t.send({ type: 'ug:batch-start', batch_id: 'b3', seq: 0 });
    expect(t.sent.pop()!.msg).toMatchObject({ type: 'tabernacle:nack', retry: false, error: 'no artist' });
    await t.send({ type: 'ug:batch-chunk', batch_id: 'b3', seq: 'x' });
    await t.send({ type: 'ug:batch-chunk', seq: 1, items: [] });
    await t.send('not an object');
    expect(t.sent).toHaveLength(0);
    expect(t.server.batch).not.toHaveBeenCalled();
  });
});
