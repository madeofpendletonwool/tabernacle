// The signed-in person's recordings on this device (sync.ts does the work;
// files.ts holds the audio), opened on first use, and sent in the background
// for as long as the app is open, whatever page it's on.

import { auth } from '../../auth.svelte';
import { canReachServer } from '../../offline/data.svelte';
import { deleteIDB, openIDB } from '../../offline/kv';
import type { Take } from '../types';
import { takesApi } from './api';
import { TakeFiles } from './files';
import { type LocalTake, TakeSync } from './sync';

const db = (uid: number) => `tabernacle-takes-u${uid}`;
/** Set once someone's recorded here: the app then looks for unsent takes when it starts. */
const flag = (uid: number) => `tbn-takes-${uid}`;
const lockName = (take: string) => 'tbn-rec-' + take;

export interface Shelf {
  user: number;
  sync: TakeSync;
  files: TakeFiles;
}

/** What's on this device, for showing. */
export const shelf = $state<{ takes: LocalTake[]; where: '' | 'opfs' | 'idb' }>({ takes: [], where: '' });
const arrivals = new Set<(t: LocalTake, take: Take) => void>();
/** Told when a take reaches the server. Returns the way to stop. */
export function onArrival(f: (t: LocalTake, take: Take) => void) {
  arrivals.add(f);
  return () => void arrivals.delete(f);
}

let open: Promise<Shelf> | null = null;
let openFor = 0;

export function takes(): Promise<Shelf> {
  const user = auth.user?.id ?? 0;
  if (!user) return Promise.reject(new Error('Sign in first'));
  if (open && openFor === user) return open;
  openFor = user;
  open = (async () => {
    const files = new TakeFiles(user);
    const where = await files.ready;
    const kv = await openIDB(db(user));
    const sync = new TakeSync(kv, files, takesApi, {
      online: canReachServer,
      live: async () => new Set(((await navigator.locks?.query())?.held ?? []).flatMap((l) => (l.name?.startsWith('tbn-rec-') ? [l.name.slice(8)] : []))),
    });
    sync.changed = () => (shelf.takes = sync.all());
    sync.arrived = (t, take) => arrivals.forEach((f) => f(t, take));
    await sync.load();
    shelf.where = where;
    addEventListener('online', () => setTimeout(() => send(sync), 1500));
    setInterval(() => {
      if (openFor === user && sync.waiting().some((t) => t.state !== 'recording' && !t.stuck)) send(sync);
    }, 10_000);
    send(sync);
    void tidy(sync);
    return { user, sync, files };
  })();
  open.catch(() => (open = null));
  return open;
}

/** Sends what's waiting: in one tab at a time. */
export function send(sync: TakeSync) {
  if (!canReachServer() || !auth.user) return;
  if (!navigator.locks) return void sync.run();
  void navigator.locks.request('tbn-takes-send', { ifAvailable: true }, async (l) => {
    if (l) await sync.run();
  });
}

/** The cache for playing offline: at most 2 GB, and no more than a fifth of what the browser allows. */
async function tidy(sync: TakeSync) {
  const quota = (await navigator.storage?.estimate?.().catch(() => null))?.quota ?? 10 * 2 ** 30;
  await sync.evict(Math.min(2 * 2 ** 30, quota / 5)).catch(() => {});
}

/** Marks a recording as being made in this tab (until the returned function is called, or the tab goes). */
export function holdTake(take: string): () => void {
  localStorage.setItem(flag(openFor), '1');
  // Ask the browser not to clear this away when space is short.
  void navigator.storage?.persist?.().catch(() => false);
  let done = () => {};
  const until = new Promise<void>((r) => (done = r));
  void navigator.locks?.request(lockName(take), () => until);
  return done;
}

export const hasRecordings = (uid: number) => !!localStorage.getItem(flag(uid));

/** Before signing out: sends what it can. How many recordings are only on this device still. */
export async function beforeLeaving(): Promise<number> {
  const { sync } = await takes();
  await Promise.race([sync.run(), new Promise((r) => setTimeout(r, 20_000))]);
  return sync.waiting().length;
}

/** Signed out: only recordings that never got to the server stay (for the next time this person signs in here). */
export async function leaveTakes(uid: number) {
  if (!open || openFor !== uid) return;
  const s = await open;
  const left = await s.sync.leave();
  if (!left) {
    await s.files.wipe();
    localStorage.removeItem(flag(uid));
  }
  s.files.close();
  open = null;
  openFor = 0;
  shelf.takes = [];
  if (!left) await deleteIDB(db(uid));
}
