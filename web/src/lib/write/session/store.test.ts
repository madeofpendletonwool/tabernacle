import { beforeEach, expect, it, vi } from 'vitest';

const server = { online: true, sent: [] as [string, Record<string, unknown>][], refuse: 0 };
vi.mock('../../offline/data.svelte', () => ({ canReachServer: () => server.online }));
vi.mock('../../auth.svelte', () => ({ auth: { user: { id: 1 } } }));
vi.mock('../../api', () => {
  class ApiError extends Error {
    constructor(
      m: string,
      readonly status: number,
    ) {
      super(m);
    }
  }
  return {
    ApiError,
    req: async (method: string, path: string, body?: Record<string, unknown>) => {
      if (server.refuse) throw new ApiError('no', server.refuse);
      if (method === 'PUT') server.sent.push([path, body!]);
      return { sessions: [], notes: [] };
    },
  };
});

import { change } from './done';
import { AT } from './fixtures';

const kept = new Map<string, string>();
beforeEach(() => {
  kept.clear();
  Object.assign(server, { online: true, sent: [], refuse: 0 });
  vi.useFakeTimers({ now: Date.parse('2027-02-10T20:00:00Z') });
  vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
  vi.stubGlobal('document', { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} });
  vi.stubGlobal('location', { pathname: '/write/7' });
  vi.stubGlobal('addEventListener', () => {});
  vi.stubGlobal('removeEventListener', () => {});
});
/** As after a reload: only what's in localStorage. */
async function open() {
  vi.resetModules();
  const { session } = await import('./session.svelte');
  return { session, stop: session.start(1) };
}
const was = (facts: typeof AT.noBass) => ({ title: 'River Lights', stage: '' as const, facts });
const bass = { kind: 'take' as const, song: 7, title: 'River Lights', what: 'Record the bass', href: '/write/7?tracking=1' };

it('goes on after a reload, and says what got done', async () => {
  let { session, stop } = await open();
  session.setPrefs({ minutes: 25, quiet: false });
  session.begin(bass, 1);
  session.saw(7, was(AT.noBass), change);
  session.busy = 'recording';
  await vi.advanceTimersByTimeAsync(300_000);
  stop();
  ({ session, stop } = await open());
  expect(session.active?.steps[0].seconds).toBeGreaterThan(250);
  expect(Math.round(session.left / 60_000)).toBe(20);
  session.saw(7, was(AT.recorded), change);
  expect(session.finished).toBe(true);
  session.end();
  session.note(7, ' louder ');
  await session.flush();
  await session.flush();
  expect(session.last?.songs[7].lines).toEqual(['bass recorded']);
  expect(server.sent.map(([p]) => p)).toEqual([`/api/work/sessions/${session.last!.uid}`, '/api/work/notes/7']);
  expect(server.sent[0][1]).toMatchObject({ minutes: 25, quiet: false, steps: [{ song_id: 7, kind: 'take', units: 1 }] });
  expect(session.notes).toMatchObject([{ song_id: 7, text: 'louder' }]);
  stop();
});

it('ends by itself when the laptop was closed on it, at the last thing done', async () => {
  let { session, stop } = await open();
  session.setPrefs({ minutes: 25, quiet: false });
  session.begin(bass, null);
  session.busy = 'playing';
  await vi.advanceTimersByTimeAsync(60_000);
  stop();
  vi.setSystemTime(Date.parse('2027-02-10T23:00:00Z'));
  ({ session, stop } = await open());
  expect(session.active).toBeNull();
  expect(session.last?.alone).toBe(true);
  expect(session.history[0].ended_at).toBe('2027-02-10T20:01:00.000Z');
  stop();
});

it('keeps what it can’t send, and gives up on what’s refused', async () => {
  const { session, stop } = await open();
  server.online = false;
  session.note(7, 'later');
  await session.flush();
  expect(session.notes.length).toBe(1);
  server.online = true;
  server.refuse = 500;
  await session.flush();
  expect(await session.beforeLeaving()).toBe(1);
  server.refuse = 404;
  expect(await session.beforeLeaving()).toBe(0);
  stop();
});

it('one that came to nothing leaves nothing; ended too soon, it goes on', async () => {
  const { session, stop } = await open();
  session.begin(bass, null);
  session.end();
  expect(session.history).toEqual([]);
  session.resume();
  expect(session.active?.steps.length).toBe(1);
  expect(session.last).toBeNull();
  stop();
});
