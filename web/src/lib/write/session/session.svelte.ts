// The working session that's on: what was asked for, what's being worked
// on, the time left, and what's kept of it afterwards. Small, because the
// header needs it everywhere; choosing (choose.ts) loads with its sheet.
//
// All of it is in localStorage, written as it changes, so closing the
// laptop or reloading loses nothing. The server gets a session once it's
// over (work.go), and notes to self as they're written; what couldn't be
// sent waits here.

import { untrack } from 'svelte';
import { ApiError, req } from '../../api';
import { auth } from '../../auth.svelte';
import { canReachServer } from '../../offline/data.svelte';
import { msLeft, over, type Running } from './clock';
import type { Change, Was } from './done';
import type { PastSession, PastStep, SelfNote, StepKind, Work } from './types';

export interface Doing {
  kind: StepKind;
  song: number | null;
  title: string;
  what: string;
  /** Where it's done. */
  href: string;
  /** Time at it. */
  seconds: number;
  /** Finished of its kind in this song before it began. */
  had: number;
}

/** A song worked on: how it was, how it is, what that comes to. */
export interface Worked extends Change {
  title: string;
  was: Was | null;
  is: Was;
}

export interface Session extends Running {
  uid: string;
  quiet: boolean;
  /** Only this album. */
  album: number | null;
  steps: Doing[];
  songs: Record<number, Worked>;
  /** Kept in Noodle. */
  kept: number;
}

export interface Ended extends Session {
  ended: number;
  /** Nobody ended it. */
  alone: boolean;
}

interface Saved {
  active: Session | null;
  last: Ended | null;
  work: Work;
  out: { sessions: PastSession[]; notes: SelfNote[] };
  /** Turned down: suggestion id, when. */
  passed: [id: string, at: number][];
}

const NOTHING = (): Saved => ({ active: null, last: null, work: { sessions: [], notes: [] }, out: { sessions: [], notes: [] }, passed: [] });
const PREFS = 'tbn-session-prefs';
const keyOf = (uid: number) => `tbn-session-${uid}`;
const TICK = 5000;
/** Not at it any more, though the page is open. */
const AWAY = 3 * 60_000;
const PASSED_FOR = 36 * 3600_000;

const read = <T>(key: string): T | null => {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') as T | null;
  } catch {
    return null;
  }
};

class SessionStore {
  private s = $state.raw<Saved>(NOTHING());
  private user = 0;
  now = $state(Date.now());
  /** The last answers; quiet null: never asked. */
  prefs = $state<{ minutes: number; quiet: boolean | null }>({ minutes: 25, quiet: null, ...read<object>(PREFS) });
  /** The sheet: choosing (for an album, maybe), or wrapping up. */
  sheet = $state<{ view: 'choose' | 'wrap'; album: number | null } | null>(null);
  /** Set by the page being worked on. 'recording': nothing may get in the way. */
  busy = $state<'' | 'playing' | 'recording'>('');

  active = $derived(this.s.active);
  last = $derived(this.s.last);
  left = $derived(this.s.active ? msLeft(this.s.active, this.now) : 0);
  step = $derived(this.s.active?.steps.at(-1) ?? null);
  /** What's being worked on got finished. */
  finished = $derived(!!this.step && this.unitsOf(this.step) > this.step.had);
  passed = $derived(this.s.passed.map(([id]) => id));
  /** With what hasn't been sent; the newest first. */
  history = $derived.by(() => {
    const m = new Map([...this.s.work.sessions, ...this.s.out.sessions].map((x) => [x.uid, x]));
    return [...m.values()].sort((a, b) => b.started_at.localeCompare(a.started_at));
  });
  notes = $derived.by(() => {
    const m = new Map<number, SelfNote>();
    for (const n of [...this.s.work.notes, ...this.s.out.notes]) if (n.at >= (m.get(n.song_id)?.at ?? '')) m.set(n.song_id, n);
    return [...m.values()].filter((n) => n.text);
  });

  private set(p: Partial<Saved>) {
    this.s = { ...this.s, ...p };
    if (!this.user) return;
    try {
      localStorage.setItem(keyOf(this.user), JSON.stringify(this.s));
    } catch {
      // (Full: it goes on in this tab.)
    }
  }
  private read() {
    this.s = { ...NOTHING(), ...read<Saved>(keyOf(this.user)) };
  }
  private change(f: (a: Session) => Session) {
    if (this.s.active) this.set({ active: f(this.s.active) });
  }

  setPrefs(p: Partial<{ minutes: number; quiet: boolean }>) {
    this.prefs = { ...this.prefs, ...p };
    localStorage.setItem(PREFS, JSON.stringify(this.prefs));
  }

  // ---- working ----

  /** Starts on something: the session too, if there isn't one. */
  begin(d: Pick<Doing, 'kind' | 'song' | 'title' | 'what' | 'href'>, album: number | null) {
    const now = (this.now = Date.now());
    const a: Session = this.s.active ?? {
      uid: [...crypto.getRandomValues(new Uint8Array(12))].map((b) => (b % 36).toString(36)).join(''),
      started: now, minutes: this.prefs.minutes, touched: now, quiet: !!this.prefs.quiet, album, steps: [], songs: {}, kept: 0,
    };
    const step: Doing = { ...d, seconds: 0, had: 0 };
    step.had = this.unitsOf(step, a);
    // (Looked at and left at once: not worked on.)
    const steps = a.steps.filter((s) => s.seconds >= 20 || this.unitsOf(s, a) > s.had).slice(-39);
    this.set({ active: { ...a, touched: now, steps: [...steps, step] } });
  }
  private unitsOf(s: Doing, a = this.s.active): number {
    return s.kind === 'noodle' ? (a?.kept ?? 0) : s.song ? (a?.songs[s.song]?.units[s.kind] ?? 0) : 0;
  }

  /** The open draft, as it is: at first sight, and after every change. */
  saw(song: number, is: Was, compare: (was: Was | null, is: Was) => Change) {
    const a = this.s.active;
    if (!a) return;
    const had = a.songs[song];
    // A song that was only started here has no before.
    const was = had ? had.was : a.steps.some((s) => s.song === song && (s.kind === 'start' || s.kind === 'idea' || s.kind === 'new')) ? null : is;
    if (had && JSON.stringify(had.is) === JSON.stringify(is)) return;
    this.change((a) => ({ ...a, songs: { ...a.songs, [song]: { title: is.title, was, is, ...compare(was, is) } } }));
  }
  /** What was on this device wasn't the latest: that's how it was. */
  rebase(song: number, is: Was, compare: (was: Was | null, is: Was) => Change) {
    this.change((a) => {
      const { [song]: _, ...songs } = a.songs;
      return { ...a, songs };
    });
    this.saw(song, is, compare);
  }
  /** A draft made during the session (an idea, something new): what's being worked on. */
  made(song: number, title: string) {
    const s = this.step;
    if (!s || s.song || (s.kind !== 'idea' && s.kind !== 'new')) return;
    this.change((a) => {
      // (Seen before it was known to be new.)
      const { [song]: _, ...songs } = a.songs;
      return { ...a, songs, steps: [...a.steps.slice(0, -1), { ...s, song, title, href: `/write/${song}` }] };
    });
  }
  addKept(n: number) {
    this.change((a) => ({ ...a, kept: a.kept + n }));
  }
  extend(minutes: number) {
    // From now, when it's already past.
    this.now = Date.now();
    this.change((a) => ({ ...a, touched: this.now, minutes: Math.min(600, a.minutes + minutes + Math.max(0, Math.ceil(-msLeft(a, this.now) / 60_000))) }));
  }
  pass(id: string) {
    this.set({ passed: [...this.s.passed.filter(([p, at]) => p !== id && Date.now() - at < PASSED_FOR), [id, Date.now()] as [string, number]].slice(-40) });
  }

  // ---- the end ----

  end(at = Date.now(), alone = false) {
    const a = this.s.active;
    if (!a) return;
    const ended: Ended = { ...a, ended: Math.max(a.started, at), alone };
    const units = new Set<string>();
    const steps: PastStep[] = [...a.steps].reverse().map((s) => {
      // Each thing finished counts once, for the last time it was worked on.
      const k = `${s.song}:${s.kind}`;
      const n = units.has(k) ? 0 : Math.max(0, this.unitsOf(s, a) - (a.steps.find((x) => x.song === s.song && x.kind === s.kind)?.had ?? 0));
      units.add(k);
      return { song_id: s.song, kind: s.kind, seconds: Math.round(s.seconds), units: n };
    });
    const past: PastSession = {
      uid: a.uid, started_at: new Date(a.started).toISOString(), ended_at: new Date(ended.ended).toISOString(), minutes: a.minutes, quiet: a.quiet,
      steps: steps.reverse().filter((s) => s.seconds >= 20 || s.units),
    };
    // (Opened, and nothing came of it: there's nothing to remember.)
    const some = past.steps.length > 0;
    this.set({ active: null, last: some || !alone ? ended : this.s.last, out: { ...this.s.out, sessions: some ? [...this.s.out.sessions.filter((x) => x.uid !== a.uid), past] : this.s.out.sessions } });
    void this.flush();
  }
  /** Ended too soon. */
  resume() {
    const l = this.s.last;
    if (!l || this.s.active) return;
    const { ended: _, alone: __, ...a } = l;
    const drop = (x: PastSession[]) => x.filter((s) => s.uid !== a.uid);
    this.now = Date.now();
    this.set({ active: { ...a, touched: this.now }, last: null, work: { ...this.s.work, sessions: drop(this.s.work.sessions) }, out: { ...this.s.out, sessions: drop(this.s.out.sessions) } });
  }
  forgetLast() {
    if (this.s.last) this.set({ last: null });
  }
  note(song: number, text: string) {
    const n: SelfNote = { song_id: song, text: text.trim(), at: new Date().toISOString() };
    this.set({ out: { ...this.s.out, notes: [...this.s.out.notes.filter((x) => x.song_id !== song), n] } });
  }

  // ---- the server ----

  private sending: Promise<void> | null = null;
  flush = (): Promise<void> => (this.sending ??= this.send().finally(() => (this.sending = null)));
  private async send() {
    const uid = this.user;
    while (uid && uid === this.user && canReachServer()) {
      const [x] = this.s.out.sessions;
      const [n] = this.s.out.notes;
      if (!x && !n) return;
      try {
        const sent_at = new Date().toISOString();
        if (x) await req<void>('PUT', `/api/work/sessions/${x.uid}`, { ...x, sent_at });
        else await req<void>('PUT', `/api/work/notes/${n.song_id}`, { ...n, sent_at });
      } catch (e) {
        // Refused for good (the song's gone): there's no point in keeping it. Anything else is tried again.
        if (!(e instanceof ApiError) || ![400, 403, 404].includes(e.status)) return;
      }
      if (uid !== this.user) return;
      const { out, work } = this.s;
      if (x) this.set({ out: { ...out, sessions: out.sessions.filter((y) => y !== x) }, work: { ...work, sessions: [x, ...work.sessions.filter((y) => y.uid !== x.uid)] } });
      else this.set({ out: { ...out, notes: out.notes.filter((y) => y !== n) }, work: { ...work, notes: [n, ...work.notes.filter((y) => y.song_id !== n.song_id)] } });
    }
  }
  /** What other devices did. Without a connection: what's known here. */
  async load() {
    const uid = this.user;
    if (!uid || !canReachServer()) return;
    await this.flush();
    try {
      const w = await req<Work>('GET', '/api/work');
      if (uid === this.user) this.set({ work: w });
    } catch {
      // (It's only for better suggestions.)
    }
  }

  // ---- being there ----

  private touched = Date.now();
  private at = Date.now();
  private tick = () => {
    if (document.visibilityState !== 'visible') return;
    const now = Date.now();
    const gone = Math.min(TICK * 2, now - this.at);
    this.at = now;
    this.now = now;
    const a = this.s.active;
    if (!a) return;
    if (this.busy) this.touched = now;
    const touched = Math.max(a.touched, this.touched);
    const end = over({ ...a, touched }, now);
    if (end !== null) {
      this.end(end, true);
      if (this.sheet) this.sheet = null;
      return;
    }
    const s = a.steps.at(-1);
    const here = !!s && location.pathname === s.href.split('?')[0];
    if (touched !== a.touched || (here && now - touched < AWAY))
      this.change((a) => ({ ...a, touched, steps: here && now - touched < AWAY ? [...a.steps.slice(0, -1), { ...s, seconds: s.seconds + gone / 1000 }] : a.steps }));
  };

  /** Once somebody's signed in. */
  start(uid: number) {
    if (this.user === uid) return () => {};
    this.user = uid;
    this.read();
    this.touched = this.s.active?.touched ?? 0;
    this.tick();
    void this.flush();
    const act = () => {
      // (Back after a while: it may have been over before this.)
      if (Date.now() - this.touched > 60_000) this.tick();
      this.touched = Date.now();
    };
    const seen = () => {
      if (document.visibilityState !== 'visible') return this.set({});
      // Another tab may have gone on with it.
      this.read();
      this.at = Date.now();
      this.tick();
    };
    const other = (e: StorageEvent) => {
      if (e.key === keyOf(uid) && document.visibilityState !== 'visible') this.read();
    };
    const online = () => setTimeout(this.flush, 2000);
    const t = setInterval(this.tick, TICK);
    for (const e of ['pointerdown', 'keydown', 'input']) addEventListener(e, act, { capture: true, passive: true });
    document.addEventListener('visibilitychange', seen);
    addEventListener('storage', other);
    addEventListener('online', online);
    return () => {
      clearInterval(t);
      for (const e of ['pointerdown', 'keydown', 'input']) removeEventListener(e, act, { capture: true });
      document.removeEventListener('visibilitychange', seen);
      removeEventListener('storage', other);
      removeEventListener('online', online);
      this.user = 0;
      this.s = NOTHING();
      this.sheet = null;
    };
  }

  /** Before signing out: ends it and sends what it can. How much is only here still. */
  async beforeLeaving(): Promise<number> {
    this.end();
    await this.flush();
    return this.s.out.sessions.length + this.s.out.notes.length;
  }
  forget(uid: number) {
    this.s = NOTHING();
    localStorage.removeItem(keyOf(uid));
  }
}

export const session = new SessionStore();

/** For App: while this person's signed in. */
export const watchSession = () => untrack(() => session.start(auth.user!.id));
