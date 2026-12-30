// Band mode, client side: one live session at a time per tab.
//
// The server pushes over Server-Sent Events (see band.go); everything the
// client says goes in plain POSTs. This module owns the stream (with
// reconnects, backoff and a heartbeat watchdog), the session as last seen,
// and following: when the leader moves, a following device goes there.
//
// Pages tell it where this device is (setHere) and, when leading, what to
// broadcast (report). Stage mode and the song reader read band state to
// follow pages, scroll and key. Nothing here is cached by the service worker
// or the offline layer: it all lives under /api/, which neither touches.

import { router } from '../router.svelte';
import { stageSession } from '../stage';
import * as L from './logic';

export type { BandView, BandState, BandMember, BandCue, Here } from './logic';

type UserCtx = { kind: 'user'; sid: string; setlistId: number; userId: number };
type GuestCtx = { kind: 'guest'; token: string; key: string; name: string };
export type BandCtx = UserCtx | GuestCtx;

export type BandStatus = 'idle' | 'connecting' | 'live' | 'reconnecting';

export const band = $state({
  ctx: null as BandCtx | null,
  session: null as L.BandView | null,
  /** My member id in the session. */
  you: '',
  status: 'idle' as BandStatus,
  /** Go where the leader goes. Off: browse freely until "Re-sync". */
  following: true,
  /** Play in the leader's key (each person's capo still adapts the shapes). */
  followKey: true,
  /** Where this device is in the session's setlist (set by the song pages). */
  here: null as L.Here | null,
  /** Stage mode is open on this device. */
  inStage: false,
  /** The session panel (code, QR, members, controls) is open. */
  panel: false,
  /** A cue to show now. */
  cue: null as L.BandCue | null,
  /** A short message after the session ends for this device. */
  notice: '',
  /** Song titles of the session's setlist, for "Bob is on …". */
  titles: [] as string[],
  /** The setlist this page could start a session on (signed in, in a setlist), or 0. */
  startable: 0,
});

const STORE = 'sg.band';
const GUEST_KEY = 'sg.band.guest';
const WATCHDOG_MS = 40_000; // the server pings every 15s

export const inSession = () => !!band.ctx;
export const isLeader = () => !!band.session && !!band.you && band.session.leader === band.you;
export const isGuest = () => band.ctx?.kind === 'guest';
/** This device is on the leader's song. */
export const atLeaderSong = () => L.atLeaderSong(band.session?.state, band.here);
/** This device should mirror the leader right now (page, scroll, key). */
export const mirroring = () => !!band.ctx && !isLeader() && band.following && atLeaderSong();

// ---- persistence (a reload in the same tab rejoins) ----

function save() {
  try {
    if (band.ctx) sessionStorage.setItem(STORE, JSON.stringify({ ctx: band.ctx, following: band.following, followKey: band.followKey }));
    else sessionStorage.removeItem(STORE);
  } catch {}
}

function saved(): { ctx: BandCtx; following: boolean; followKey: boolean } | null {
  try {
    return JSON.parse(sessionStorage.getItem(STORE) || 'null');
  } catch {
    return null;
  }
}

// ---- HTTP ----

class BandError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      cache: 'no-store',
      headers: { 'X-Requested-With': 'fetch', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new BandError("Can't reach the server", 0);
  }
  if (!res.ok) {
    let msg = res.statusText;
    try {
      msg = (await res.json()).error ?? msg;
    } catch {}
    throw new BandError(msg, res.status);
  }
  return res.status === 204 ? (undefined as T) : res.json();
}

const base = (c: UserCtx) => `/api/band/sessions/${encodeURIComponent(c.sid)}`;
const guestBase = (c: GuestCtx) => `/api/public/${encodeURIComponent(c.token)}/band`;

function eventsURL(c: BandCtx): string {
  if (c.kind === 'user') return base(c) + '/events';
  return `${guestBase(c)}/events?key=${encodeURIComponent(c.key)}&name=${encodeURIComponent(c.name)}`;
}

// ---- the stream ----

let es: EventSource | null = null;
let gen = 0;
let attempt = 0;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let watchdog: ReturnType<typeof setTimeout> | undefined;
let lastCue = 0;
let cueTimer: ReturnType<typeof setTimeout> | undefined;

function closeStream() {
  gen++;
  es?.close();
  es = null;
  clearTimeout(retryTimer);
  clearTimeout(watchdog);
}

function kickWatchdog(my: number) {
  clearTimeout(watchdog);
  watchdog = setTimeout(() => {
    if (my === gen) reconnectSoon(); // silent dead stream (sleeping phone, dropped Wi-Fi)
  }, WATCHDOG_MS);
}

function reconnectSoon() {
  if (!band.ctx) return;
  es?.close();
  es = null;
  gen++;
  band.status = 'reconnecting';
  clearTimeout(retryTimer);
  clearTimeout(watchdog);
  retryTimer = setTimeout(() => connect(true), L.backoff(attempt++));
}

/** Is the session still there? false = gone for good; null = can't tell (offline). */
async function stillThere(c: BandCtx): Promise<boolean | null> {
  try {
    if (c.kind === 'user') {
      await call('GET', base(c));
      return true;
    }
    const r = await call<{ session: L.BandView | null }>('GET', guestBase(c));
    return !!r.session;
  } catch (e) {
    const s = (e as BandError).status;
    if (s === 404 || s === 403 || s === 401) return false;
    return null;
  }
}

async function connect(probe: boolean) {
  const c = band.ctx;
  if (!c) return;
  const my = ++gen;
  es?.close();
  es = null;
  band.status = band.session ? 'reconnecting' : 'connecting';
  if (probe) {
    const ok = await stillThere(c);
    if (my !== gen) return;
    if (ok === false) return finish('gone');
    if (ok === null) return reconnectSoon();
  }
  const src = new EventSource(eventsURL(c));
  es = src;
  const on = (name: string, f: (data: any) => void) =>
    src.addEventListener(name, (e) => {
      if (my !== gen) return;
      kickWatchdog(my);
      try {
        f(JSON.parse((e as MessageEvent).data));
      } catch {}
    });
  on('hello', (d) => (band.you = d.you));
  on('session', (v: L.BandView) => onSession(v));
  on('state', (s: L.BandState) => onState(s, true));
  on('ended', (d) => finish(d.reason));
  on('ping', () => {});
  src.onopen = () => {
    if (my !== gen) return;
    attempt = 0;
    band.status = 'live';
    kickWatchdog(my);
  };
  src.onerror = () => {
    if (my !== gen) return;
    // EventSource retries on its own at a fixed pace, and gives up for good
    // on an HTTP error. Take over: back off, and check the session first.
    reconnectSoon();
  };
}

function onSession(v: L.BandView) {
  const first = !band.session;
  const wasLeader = isLeader();
  band.session = v;
  if (first) lastCue = v.state.cue?.id ?? 0; // don't replay an old cue
  if (isLeader()) {
    band.following = true;
    if (!wasLeader) {
      // Just became the leader (or reconnected as it): say where we are.
      if (band.here) report({ pos: band.here.pos, song_id: band.here.songId });
      flushReport();
    }
  }
  applyFollow();
  sendPresence();
}

function onState(s: L.BandState, live: boolean) {
  if (!band.session) return;
  band.session.state = s;
  if (L.freshCue(s.cue, lastCue, live)) {
    lastCue = s.cue!.id;
    band.cue = s.cue!;
    clearTimeout(cueTimer);
    cueTimer = setTimeout(() => (band.cue = null), L.cueShowMs(s.cue!));
  }
  applyFollow();
}

// ---- following ----

/** Where the band recently sent this device, to tell that apart from browsing
 * (the leader can move again before the page it sent us to has opened). */
let sentTo: L.Here[] = [];

function applyFollow() {
  const c = band.ctx;
  const s = band.session?.state;
  if (!c || !s || isLeader() || !band.following) return;
  const href = L.followHref(s, band.here, c.kind === 'guest' ? { kind: 'guest', token: c.token } : { kind: 'user', setlistId: c.setlistId }, band.inStage);
  if (!href || location.pathname + location.search === href) return;
  sentTo = [...sentTo.slice(-4), { pos: s.pos, songId: s.song_id }];
  if (band.inStage) stageSession.navigating = true; // stay full screen
  router.go(href);
}

/** The song pages call this when they open (and with null when they close). */
export function setHere(h: L.Here | null) {
  band.here = h;
  if (!band.ctx || !h) return;
  if (isLeader()) {
    report({ pos: h.pos, song_id: h.songId, page: 0, scroll: 0 });
    return;
  }
  const sent = sentTo.find((t) => t.pos === h.pos && t.songId === h.songId) ?? null;
  if (band.following && L.wentBrowsing(band.session?.state, h, sent)) {
    band.following = false;
    save();
  }
  sentTo = [];
  // Arrived somewhere the leader already left: catch up.
  if (band.following) applyFollow();
  sendPresence();
}

export function setFollowing(on: boolean) {
  band.following = on;
  save();
  sendPresence();
  if (on) applyFollow();
}

/** Jump back to wherever the leader is. */
export const resync = () => setFollowing(true);

/** A follower turned a page or changed song by hand: they're browsing now. */
export function manualMove() {
  if (band.ctx && !isLeader() && band.following && atLeaderSong()) setFollowing(false);
}

export function setFollowKey(on: boolean) {
  band.followKey = on;
  save();
}

let presenceTimer: ReturnType<typeof setTimeout> | undefined;
function sendPresence() {
  const c = band.ctx;
  if (!c || !band.session) return;
  clearTimeout(presenceTimer);
  presenceTimer = setTimeout(() => {
    const body = { following: band.following, pos: band.here?.pos ?? -1, song_id: band.here?.songId ?? 0 };
    const url = c.kind === 'user' ? base(c) + '/me' : guestBase(c) + '/me';
    call('POST', url, c.kind === 'user' ? body : { ...body, key: c.key }).catch(() => {});
  }, 250);
}

// ---- leading ----

let pending: Partial<L.BandState> = {};
let flushTimer: ReturnType<typeof setTimeout> | undefined;
let inflight = false;

/** The leader says where they are; merged and sent shortly (one POST per burst). */
export function report(p: Partial<Pick<L.BandState, 'pos' | 'song_id' | 'page' | 'pages' | 'scroll' | 'stage' | 'transpose'>>) {
  const c = band.ctx;
  if (!c || c.kind !== 'user' || !isLeader() || !band.session) return;
  const st = band.session.state;
  // Only what changed (a new song always goes, with its page and scroll).
  const changed = Object.entries(p).filter(([k, v]) => k === 'pos' || (st as any)[k] !== v || k in pending);
  if (!changed.length) return;
  for (const [k, v] of changed) (pending as any)[k] = v;
  if (p.pos !== undefined && p.pos !== st.pos) {
    pending.page ??= 0;
    pending.scroll ??= 0;
  }
  Object.assign(band.session.state, pending);
  clearTimeout(flushTimer);
  flushTimer = setTimeout(flushReport, 30);
}

async function flushReport() {
  const c = band.ctx;
  if (!c || c.kind !== 'user' || inflight || !Object.keys(pending).length) return;
  if (!isLeader()) {
    pending = {};
    return;
  }
  const body = pending;
  pending = {};
  inflight = true;
  try {
    await call('POST', base(c) + '/state', body);
  } catch (e) {
    const status = (e as BandError).status;
    // Offline: keep it for when the stream is back. Not leader any more: drop it.
    if (status === 0 || status >= 500) pending = { ...body, ...pending };
  } finally {
    inflight = false;
  }
  if (Object.keys(pending).length) flushTimer = setTimeout(flushReport, band.status === 'live' ? 30 : 2000);
}

export async function cue(kind: 'countin' | 'next') {
  const c = band.ctx;
  if (c?.kind !== 'user') return;
  await call('POST', base(c) + '/cue', { kind });
}

export async function handoff(memberId: string) {
  const c = band.ctx;
  if (c?.kind !== 'user') return;
  band.session = await call<L.BandView>('POST', base(c) + '/leader', { member: memberId });
}

export async function setAllowGuests(on: boolean) {
  const c = band.ctx;
  if (c?.kind !== 'user') return;
  band.session = await call<L.BandView>('PATCH', base(c), { allow_guests: on });
}

// ---- joining & leaving ----

function begin(ctx: BandCtx, session: L.BandView | null = null) {
  closeStream();
  band.ctx = ctx;
  band.session = session;
  band.you = '';
  band.notice = '';
  band.following = true;
  band.followKey = true;
  attempt = 0;
  lastCue = session?.state.cue?.id ?? 0;
  save();
  connect(false);
}

/** Start (or, if one's running, join) the session on a setlist. */
export async function startSession(setlistId: number, userId: number): Promise<L.BandView> {
  const v = await call<L.BandView>('POST', '/api/band/sessions', { setlist_id: setlistId });
  if (band.ctx?.kind === 'user' && band.ctx.sid === v.id) return v;
  begin({ kind: 'user', sid: v.id, setlistId, userId });
  return v;
}

export function join(sid: string, setlistId: number, userId: number) {
  if (band.ctx?.kind === 'user' && band.ctx.sid === sid) return;
  begin({ kind: 'user', sid, setlistId, userId });
}

function guestKey(): string {
  let k = '';
  try {
    k = localStorage.getItem(GUEST_KEY) ?? '';
  } catch {}
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(k)) {
    const b = crypto.getRandomValues(new Uint8Array(18));
    k = btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    try {
      localStorage.setItem(GUEST_KEY, k);
    } catch {}
  }
  return k;
}

export function joinAsGuest(token: string, name: string) {
  begin({ kind: 'guest', token, key: guestKey(), name: name.trim().slice(0, 32) || 'Guest' });
}

/** Look up a join code: where to go to join it. */
export async function resolveCode(code: string): Promise<{ as: 'member'; session_id: string; setlist_id: number } | { as: 'guest'; token: string }> {
  return call('GET', `/api/band/code/${encodeURIComponent(code)}`);
}

/** Invite a band (group) to the session I lead; shared = the setlist was shared with it to let them in. */
export async function inviteGroup(groupId: number): Promise<{ session: L.BandView; shared: boolean }> {
  const c = band.ctx;
  if (c?.kind !== 'user') throw new BandError('Not in a session', 0);
  const r = await call<{ session: L.BandView; shared: boolean }>('POST', base(c) + '/groups', { group_id: groupId });
  if (band.ctx === c) band.session = r.session;
  return r;
}

export async function uninviteGroup(groupId: number): Promise<void> {
  const c = band.ctx;
  if (c?.kind !== 'user') return;
  const v = await call<L.BandView>('DELETE', `${base(c)}/groups/${groupId}`);
  if (band.ctx === c) band.session = v;
}

/** Sessions my bands are invited to that I'm not in (the "Live now" banner). */
export async function liveInvites(): Promise<L.LiveInvite[]> {
  return call<L.LiveInvite[]>('GET', '/api/band/live');
}

/** Live session on a setlist, if any (for the "Live · Join" banner). */
export async function liveOn(setlistId: number): Promise<L.BandView | null> {
  return (await call<{ session: L.BandView | null }>('GET', `/api/band/setlists/${setlistId}`)).session;
}

export async function liveOnPublic(token: string): Promise<L.BandView | null> {
  return (await call<{ session: L.BandView | null }>('GET', `/api/public/${encodeURIComponent(token)}/band`)).session;
}

/** After a reload: rejoin the session this tab was in (if it's this user's / this link's). */
export function resume(match: { userId: number } | { token: string }) {
  if (band.ctx) return;
  const s = saved();
  if (!s) return;
  if ('userId' in match ? s.ctx.kind !== 'user' || s.ctx.userId !== match.userId : s.ctx.kind !== 'guest' || s.ctx.token !== match.token) return;
  begin(s.ctx);
  band.following = s.following;
  band.followKey = s.followKey;
  save();
}

const REASONS: Record<string, string> = {
  ended: 'The band session has ended.',
  inactive: 'The band session ended after a while with nothing happening.',
  gone: 'The band session is no longer running.',
  access: "You no longer have access to this setlist, so you've left the band session.",
  guests_off: 'The leader turned off guests for this band session.',
  deleted: 'The setlist was deleted, so the band session ended.',
  left: '',
};

function finish(reason: string) {
  closeStream();
  clearTimeout(presenceTimer);
  clearTimeout(flushTimer);
  pending = {};
  band.ctx = null;
  band.session = null;
  band.you = '';
  band.status = 'idle';
  band.panel = false;
  band.cue = null;
  band.following = true;
  band.notice = REASONS[reason] ?? REASONS.ended;
  save();
  if (band.notice) setTimeout(() => (band.notice = ''), 6000);
}

export async function leave() {
  const c = band.ctx;
  if (!c) return;
  finish('left');
  const url = c.kind === 'user' ? base(c) + '/leave' : guestBase(c) + '/leave';
  await call('POST', url, c.kind === 'user' ? undefined : { key: c.key }).catch(() => {});
}

export async function end() {
  const c = band.ctx;
  if (c?.kind !== 'user') return;
  await call('DELETE', base(c));
  finish('left');
}

// Back online, or back to the tab: don't wait out the backoff.
if (typeof window !== 'undefined') {
  addEventListener('online', () => band.ctx && band.status !== 'live' && ((attempt = 0), connect(true)));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && band.ctx && band.status !== 'live') connect(true);
  });
}

export { BandError };
