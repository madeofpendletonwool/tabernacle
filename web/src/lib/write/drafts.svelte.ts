// The notebook's offline copy for the signed-in person (store.ts does the
// work): opened lazily, sent when the server is back, deleted on sign-out.

import { auth } from '../auth.svelte';
import { write } from '../api';
import { canReachServer } from '../offline/data.svelte';
import { deleteIDB, memoryKV, openIDB, type KV } from '../offline/kv';
import { DraftStore, draftsDbName } from './store';

let kv: KV | null = null;
let kvUser = 0;
let opening: Promise<KV | null> | null = null;

/** Also holds the person's albums, for reading offline (album/albums.svelte.ts). */
export function openKV(): Promise<KV | null> {
  const uid = auth.user?.id ?? 0;
  if (!uid) return Promise.resolve(null);
  if (kv && kvUser === uid) return Promise.resolve(kv);
  if (opening && kvUser === uid) return opening;
  kvUser = uid;
  opening = (typeof indexedDB === 'undefined' ? Promise.resolve(memoryKV() as KV) : openIDB(draftsDbName(uid)))
    .then((k) => (kv = k))
    .catch(() => (kv = memoryKV()));
  return opening;
}

export const drafts = new DraftStore(openKV, write);

export const draftSync = $state({ pending: 0 });

export async function flushDrafts() {
  if (!auth.user || !canReachServer()) return;
  await drafts.flush().catch(() => 0);
  draftSync.pending = await drafts.pendingCount().catch(() => 0);
}

let installed = false;
/** Sends drafts written offline when the connection comes back. */
export function installDrafts() {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  window.addEventListener('online', () => setTimeout(flushDrafts, 1500));
  // Recordings that hadn't gone up when the app was last closed (the studio's code only loads if there may be any).
  setTimeout(() => {
    if (auth.user && hasTakes(auth.user.id)) import('./studio/takes.svelte').then((m) => m.takes()).catch(() => {});
    // Noodle: what was kept goes up, what wasn't and is past its time goes (anyone's who used this device).
    const uid = auth.user?.id ?? 0;
    if (uid && hasNoodle(uid)) import('./noodle/noodle.svelte').then((m) => m.shelf()).catch(() => {});
    if (noodleDue(uid)) import('./noodle/noodle.svelte').then((m) => m.sweep(uid)).catch(() => {});
  }, 5000);
  setInterval(() => {
    if (draftSync.pending && document.visibilityState === 'visible') flushDrafts();
  }, 30_000);
}

/** Someone's recorded on this device (studio/takes.svelte.ts sets it). */
const hasTakes = (uid: number) => typeof localStorage !== 'undefined' && !!localStorage.getItem(`tbn-takes-${uid}`);

/** Noodle sessions on this device, and when each person's last one goes (noodle/noodle.svelte.ts sets it). */
const hasNoodle = (uid: number) => typeof localStorage !== 'undefined' && !!localStorage.getItem(`tbn-noodle-${uid}`);
const noodleDue = (me: number) => typeof localStorage !== 'undefined' && Object.keys(localStorage).some((k) => /^tbn-noodle-\d+$/.test(k) && k !== `tbn-noodle-${me}` && Number(localStorage.getItem(k)) < Date.now());

/** Before signing out: sends recordings that haven't gone up, and says how many still haven't. */
export async function pendingTakes(): Promise<number> {
  const uid = auth.user?.id ?? 0;
  if (!uid) return 0;
  const [takes, kept] = await Promise.all([
    hasTakes(uid) ? import('./studio/takes.svelte').then((m) => m.beforeLeaving()).catch(() => 0) : 0,
    hasNoodle(uid) ? import('./noodle/noodle.svelte').then((m) => m.beforeLeaving()).catch(() => 0) : 0,
  ]);
  return takes + kept;
}

/** Drafts edited here and not sent yet (asked before signing out). */
export async function pendingDrafts(): Promise<number> {
  if (!auth.user) return 0;
  return drafts.pendingCount().catch(() => 0);
}

export async function forgetDrafts(uid: number) {
  kv = null;
  kvUser = 0;
  opening = null;
  await deleteIDB(draftsDbName(uid));
  if (hasTakes(uid)) await import('./studio/takes.svelte').then((m) => m.leaveTakes(uid)).catch(() => {});
  if (hasNoodle(uid)) await import('./noodle/noodle.svelte').then((m) => m.leaveNoodle(uid)).catch(() => {});
  if (localStorage.getItem(`tbn-finish-${uid}`)) await import('./album/finishing.svelte').then((m) => m.leaveFinish(uid)).catch(() => {});
}
