// Noodle: listening while someone plays, and keeping the good bits. The
// microphone goes through the recorder's own input (studio/input.svelte.ts)
// and storage worker (studio/files.ts), into a folder of its own; book.ts
// says what's kept and what goes. It's only ever on because somebody pressed
// Start, and off when they press Stop or leave the page.

import { ApiError, write } from '../../api';
import { claimAudio, releaseAudio } from '../../audio/exclusive';
import { unlockAudio } from '../../audio/engine';
import { auth } from '../../auth.svelte';
import { canReachServer } from '../../offline/data.svelte';
import { deleteIDB, openIDB } from '../../offline/kv';
import { holdWakeLock, releaseWakeLock } from '../../wakelock';
import { TakeFiles } from '../studio/files';
import { input } from '../studio/input.svelte';
import { CLIP_SEC, type Keep, KEEP_MS, MAX_SEC, NoodleBook, type NoodleSession, PIECE_SEC, secondsIn, spread } from './book';
import { RATE } from './features';
import type { Ask } from './noodle.worker';
import NoodleWorker from './noodle.worker.ts?worker';
import type { Found, FoundIdea } from './phrases';

const db = (uid: number) => `tabernacle-noodle-u${uid}`;
/** Set while there's anything of someone's here: when the last of it goes (ms). */
const flag = (uid: number) => `tbn-noodle-${uid}`;
const PREFS = 'tbn-noodle-prefs';
const LOCK = 'tbn-noodle-';
const LISTEN = Symbol('noodle');
const PLAY = Symbol('noodle-play');

/** Seconds "Keep that" can reach back. */
export const REACH = [30, 60, 120, 180, 300];

interface Shelf {
  user: number;
  book: NoodleBook;
  /** One worker does nothing but write the recording; the other cuts, packs and reads. */
  rec: TakeFiles;
  files: TakeFiles;
}

let open: Promise<Shelf> | null = null;
let openFor = 0;

export function shelf(): Promise<Shelf> {
  const user = auth.user?.id ?? 0;
  if (!user) return Promise.reject(new Error('Sign in first'));
  if (open && openFor === user) return open;
  openFor = user;
  open = (async () => {
    const files = new TakeFiles(user, 'noodle');
    const rec = new TakeFiles(user, 'noodle');
    await Promise.all([files.ready, rec.ready]);
    const book = new NoodleBook(await openIDB(db(user)), files, {
      create: (p) => write.createIdea(p),
      patch: (id, p) => write.patchIdea(id, p),
      remove: (id) => write.deleteIdea(id),
      list: () => write.ideas(),
      upload: (b, p) => write.uploadClip(b, p),
      refusal: (e) => (e instanceof ApiError ? { status: e.status, message: e.message } : null),
    }, {
      online: () => canReachServer() && !!auth.user,
      live: async () => new Set(((await navigator.locks?.query())?.held ?? []).flatMap((l) => (l.name?.startsWith(LOCK) ? [l.name.slice(LOCK.length)] : []))),
    });
    book.changed = () => {
      noodle.sessions = [...book.sessions.values()].sort((a, b) => b.at - a.at);
      noodle.keeps = [...book.keeps.values()].sort((a, b) => a.at - b.at);
      // For the app's start: whether to look here, and until when.
      const until = Math.max(0, ...[...book.sessions.values()].map(book.goes), ...(book.waiting().length ? [Date.now() + 365 * 24 * 3600_000] : []));
      try {
        if (until) localStorage.setItem(flag(user), String(until));
        else localStorage.removeItem(flag(user));
      } catch {}
    };
    await book.load();
    addEventListener('online', () => setTimeout(() => send(book), 1500));
    setInterval(() => openFor === user && book.waiting().some((k) => k.state === 'ready' && !k.stuck) && send(book), 10_000);
    const s = { user, book, rec, files };
    // Kept, and never cut out (the tab closed on it).
    void finishKeeps(s).then(() => send(book));
    return s;
  })();
  open.catch(() => (open = null));
  return open;
}

/** One tab at a time. */
function send(book: NoodleBook) {
  if (!canReachServer() || !auth.user) return;
  if (!navigator.locks) return void book.run();
  void navigator.locks.request('tbn-noodle-send', { ifAvailable: true }, async (l) => {
    if (l) await book.run();
  });
}

/** Before signing out: sends what it can. How many kept recordings are only here still. */
export async function beforeLeaving(): Promise<number> {
  await noodle.stop();
  const { book } = await shelf();
  await Promise.race([book.run(), new Promise((r) => setTimeout(r, 20_000))]);
  return book.waiting().length;
}

/** Signed out: what was kept and hasn't been sent stays for next time; so do sessions, until they're due to go. */
export async function leaveNoodle(uid: number) {
  if (!open || openFor !== uid) return;
  const s = await open;
  s.files.close();
  s.rec.close();
  open = null;
  openFor = 0;
  noodle.reset();
}

/** Sessions of people who've signed out, once their time's up. */
export async function sweep(me: number) {
  for (const k of Object.keys(localStorage)) {
    const uid = Number(k.match(/^tbn-noodle-(\d+)$/)?.[1] ?? 0);
    if (!uid || uid === me || Number(localStorage.getItem(k)) > Date.now()) continue;
    const f = new TakeFiles(uid, 'noodle');
    await f.wipe().catch(() => {});
    f.close();
    await deleteIDB(db(uid));
    localStorage.removeItem(k);
  }
}

// ---- the worker that listens ----

let worker: Worker | null = null;
let asks = 0;
const answers = new Map<number, { ok: (v: never) => void; no: (e: Error) => void }>();
type AskP = Ask extends infer A ? A : never;
function ask<T>(m: AskP, transfer: Transferable[] = []): Promise<T> {
  if (!worker) {
    worker = new NoodleWorker({ name: 'noodle' });
    worker.onmessage = ({ data }: MessageEvent<{ id: number; ok?: unknown; error?: string }>) => {
      const p = answers.get(data.id);
      answers.delete(data.id);
      if (data.error !== undefined) p?.no(new Error(data.error));
      else p?.ok(data.ok as never);
    };
    worker.onerror = (e) => {
      for (const p of answers.values()) p.no(new Error(e.message || 'Listening back stopped working'));
      answers.clear();
      worker = null;
    };
  }
  const id = ++asks;
  return new Promise<T>((ok, no) => {
    answers.set(id, { ok, no });
    worker!.postMessage({ ...m, id }, transfer);
  });
}

// ---- a session's audio ----

/** One piece decoded, at `rate`: packed if it has been, else as it was written. */
async function pieceAt(s: Shelf, se: NoodleSession, n: number, rate: number): Promise<Float32Array<ArrayBuffer>[]> {
  const packed = await s.files.get(`${se.id}.${n}.bin`);
  const ctx = new OfflineAudioContext(1, 1, rate);
  if (packed) {
    const b = await ctx.decodeAudioData(await packed.arrayBuffer());
    return Array.from({ length: b.numberOfChannels }, (_, c) => b.getChannelData(c));
  }
  const raw = await s.files.pcm(`${se.id}.${n}`, se.channels);
  if (!raw.length || !raw[0].length || rate === se.rate) return raw;
  const len = Math.max(1, Math.round((raw[0].length * rate) / se.rate));
  const off = new OfflineAudioContext(raw.length, len, rate);
  const b = new AudioBuffer({ length: raw[0].length, numberOfChannels: raw.length, sampleRate: se.rate });
  raw.forEach((c, i) => b.copyToChannel(c, i));
  const src = off.createBufferSource();
  src.buffer = b;
  src.connect(off.destination);
  src.start();
  const out = await off.startRendering();
  return raw.map((_, c) => out.getChannelData(c));
}

/** Seconds [a, b) of a session, as recorded. */
async function audioOf(s: Shelf, se: NoodleSession, a: number, b: number): Promise<Float32Array<ArrayBuffer>[]> {
  const parts = spread(se, a, b);
  const len = parts.reduce((m, p) => Math.max(m, p.at + p.to - p.from), 0);
  const out = Array.from({ length: se.channels }, () => new Float32Array(len));
  for (const p of parts) {
    const x = await pieceAt(s, se, p.n, se.rate);
    out.forEach((o, c) => o.set((x[c] ?? x[0]).subarray(p.from, p.to), p.at));
  }
  return out;
}

const listening = new Map<string, Promise<void>>();
/** Has the worker listen to every finished piece it hasn't heard. */
function hear(s: Shelf, id: string): Promise<void> {
  const p = (listening.get(id) ?? Promise.resolve()).catch(() => {}).then(async () => {
    let next = await ask<number>({ type: 'open', session: id });
    for (;;) {
      const se = s.book.sessions.get(id);
      if (!se || !(se.pieces[next] > 0)) return;
      const ch = await pieceAt(s, se, next, RATE);
      const x = ch.length > 1 ? ch[0].map((v, i) => (v + ch[1][i]) / 2) : Float32Array.from(ch[0] ?? []);
      // Whole pieces only, so times stay true whatever the decoder rounds to.
      const want = Math.round((se.pieces[next] / se.rate) * RATE);
      const y = x.length === want ? x : Float32Array.from({ length: want }, (_, i) => x[i] ?? 0);
      next = await ask<number>({ type: 'audio', session: id, n: next, x: y }, [y.buffer]);
    }
  });
  listening.set(id, p);
  return p;
}

const cutting = new Map<string, Promise<void>>();
/** Copies what was kept out of its session into recordings of its own. */
function cutOut(s: Shelf, k: Keep): Promise<void> {
  const have = cutting.get(k.id);
  if (have) return have;
  const p = (async () => {
    try {
      const se = s.book.sessions.get(k.session);
      if (!se) throw new Error('The session it was in is gone');
      const b = Math.min(k.b, secondsIn(se));
      const n = Math.max(1, Math.ceil((b - k.a) / CLIP_SEC - 0.02));
      const each = (b - k.a) / n;
      const clips: Keep['clips'] = [];
      for (let i = 0; i < n; i++) {
        let x = await audioOf(s, se, k.a + i * each, k.a + (i + 1) * each);
        if (!x[0]?.length) throw new Error('There’s no sound there');
        let enc = await s.files.store(`${k.id}.${i}.bin`, x, se.rate, 'flac');
        // The inbox takes 40 MB a recording: five minutes in stereo may need to be smaller.
        if (enc.size > 38e6) enc = await s.files.store(`${k.id}.${i}.bin`, x, se.rate, 'flac', 0, 16);
        if (enc.size > 38e6) {
          x = [x[0].map((v, j) => (v + (x[1] ?? x[0])[j]) / 2)];
          enc = await s.files.store(`${k.id}.${i}.bin`, x, se.rate, 'flac', 0, 16);
        }
        clips.push({ size: enc.size, ms: enc.duration_ms });
      }
      if (s.book.keeps.has(k.id)) await s.book.ready(k.id, clips);
      else for (let i = 0; i < n; i++) await s.files.del(`${k.id}.${i}.bin`);
    } catch (e) {
      await s.book.failed(k.id, `Couldn’t be cut out: ${(e as Error).message}`);
    } finally {
      cutting.delete(k.id);
    }
  })();
  cutting.set(k.id, p);
  return p;
}

/** Kept things still in their session (one that isn't being recorded into any more, or has got that far). */
async function finishKeeps(s: Shelf) {
  for (const k of s.book.waiting()) {
    if (k.state !== 'marked') continue;
    const se = s.book.sessions.get(k.session);
    if (!se || (secondsIn(se) < k.b - 0.05 && se.state === 'live')) continue;
    if (k.from === 'that' && !cutting.has(k.id)) {
      // Trimmed to the playing, now that it's been listened to.
      await hear(s, k.session).catch(() => {});
      const t = await ask<{ a: number; b: number } | null>({ type: 'trim', session: k.session, a: k.a, b: Math.min(k.b, secondsIn(se)) }).catch(() => ({ a: k.a, b: k.b }));
      if (!t) {
        await s.book.discard(k.id);
        noodle.note = 'Nothing was played there, so there was nothing to keep.';
        continue;
      }
      await s.book.trim(k.id, t.a, t.b);
    }
    const cur = s.book.keeps.get(k.id);
    if (cur) await cutOut(s, cur);
  }
}

class Noodle {
  phase = $state<'off' | 'starting' | 'on' | 'stopping'>('off');
  /** The session being recorded, or the one being looked through. */
  id = $state<string | null>(null);
  seconds = $state(0);
  /** The last minutes' level, 50 a second (0..1). */
  wave = $state.raw<number[]>([]);
  sessions = $state.raw<NoodleSession[]>([]);
  keeps = $state.raw<Keep[]>([]);
  loaded = $state(false);
  error = $state('');
  note = $state('');
  /** Looking for phrases in a session. */
  looking = $state(false);
  /** What's being played back. */
  playing = $state('');
  reach = $state(120);

  session = $derived(this.sessions.find((s) => s.id === this.id) ?? null);
  mine = $derived(this.keeps.filter((k) => k.session === this.id));

  private stopRec: (() => void) | null = null;
  private done: Promise<void> | null = null;
  private lastKeep = { at: 0, b: 0 };

  constructor() {
    if (typeof localStorage === 'undefined') return;
    try {
      const r = Number(JSON.parse(localStorage.getItem(PREFS) ?? '{}').reach);
      if (REACH.includes(r)) this.reach = r;
    } catch {}
  }

  setReach(sec: number) {
    this.reach = sec;
    try {
      localStorage.setItem(PREFS, JSON.stringify({ reach: sec }));
    } catch {}
  }

  reset() {
    Object.assign(this, { phase: 'off', id: null, seconds: 0, wave: [], sessions: [], keeps: [], loaded: false, error: '', note: '', looking: false });
  }

  async load() {
    try {
      await shelf();
      this.loaded = true;
    } catch (e) {
      this.error = `Recordings can’t be kept on this device: ${(e as Error).message}`;
    }
  }

  /** Starts listening. Call from a click or key. */
  async start(): Promise<void> {
    if (this.phase !== 'off') return;
    this.phase = 'starting';
    this.error = this.note = '';
    this.silence();
    const ctx = unlockAudio();
    let s: Shelf;
    try {
      s = await shelf();
      if (!ctx || !(await input.start())) throw new Error(input.error || 'This browser can’t record here.');
    } catch (e) {
      this.error = (e as Error).message;
      this.phase = 'off';
      return;
    }
    claimAudio(LISTEN, () => {});
    const channels = input.ch === 2 ? 2 : 1;
    const rate = ctx.sampleRate;
    let release = () => {};
    try {
      const se = await s.book.begin(rate, channels);
      void navigator.storage?.persist?.().catch(() => false);
      const until = new Promise<void>((r) => (release = r));
      void navigator.locks?.request(LOCK + se.id, () => until);
      this.id = se.id;
      this.seconds = 0;
      this.wave = [];
      this.lastKeep = { at: 0, b: 0 };
      let bad = '';
      const packing: Promise<unknown>[] = [];
      const file = await s.rec.record(
        se.id,
        channels,
        rate,
        {
          progress: (frames, peaks) => {
            this.seconds = frames / rate;
            this.wave = [...this.wave, ...Array.from(peaks, (p) => p / 255)].slice(-Math.max(...REACH) * 50);
            if (this.seconds >= MAX_SEC) {
              this.note = `It stopped by itself after ${MAX_SEC / 3600} hours. It’s all here.`;
              void this.stop();
            }
          },
          error: (m) => {
            bad = m;
            void this.stop();
          },
          piece: (n, frames) =>
            packing.push(
              s.book.piece(se.id, n, frames).then(async () => {
                await s.files.encode(`${se.id}.${n}`, channels, rate);
                await s.files.del(`${se.id}.${n}.pcm`);
                void hear(s, se.id).then(() => finishKeeps(s));
              }).catch((e) => (bad ||= (e as Error).message)),
            ),
        },
        PIECE_SEC,
      );
      const { node } = input;
      if (!node) throw new Error('The input closed');
      input.onlost = () => void this.stop();
      node.port.postMessage({ type: 'sink', port: file.port }, [file.port]);
      node.port.postMessage({ type: 'start', frame: 0 });
      holdWakeLock('noodle');
      this.phase = 'on';
      this.done = (async () => {
        await new Promise<void>((r) => (this.stopRec = r));
        this.stopRec = null;
        this.phase = 'stopping';
        node.port.postMessage({ type: 'stop', frame: 0 });
        const lost = new Promise<null>((r) => setTimeout(() => r(null), 3000));
        const whole = await Promise.race([file.done, lost]);
        input.onlost = null;
        input.stop();
        releaseWakeLock('noodle');
        releaseAudio(LISTEN);
        await Promise.all(packing);
        // (The sound stopped coming altogether: what's written and never closed counts too.)
        if (whole === null) await s.book.recount(se.id);
        await s.book.end(se.id);
        release();
        if (bad) this.error = `${bad}: it stopped listening. What was played until then is kept.`;
        if (input.error) this.error = `${input.error} What was played until then is here.`;
        this.phase = 'off';
        if (s.book.sessions.has(se.id)) void this.look(se.id);
        else this.id = null;
      })();
    } catch (e) {
      release();
      input.stop();
      releaseAudio(LISTEN);
      this.error = (e as Error).message;
      this.phase = 'off';
      this.id = null;
    }
  }

  async stop(): Promise<void> {
    this.stopRec?.();
    await this.done;
  }

  /** "Keep that": the last stretch, back to where the playing starts. */
  async keepThat() {
    if (this.phase !== 'on' || !this.id) return;
    // A pedal can bounce.
    if (performance.now() - this.lastKeep.at < 1500) return;
    const s = await shelf();
    const b = this.seconds + 0.3;
    // From where the last one ended, so the same playing isn't kept twice.
    const a = Math.max(0, this.lastKeep.b, b - this.reach);
    this.lastKeep = { at: performance.now(), b };
    this.note = '';
    await s.book.mark({ session: this.id, a, b, name: nameAt(Date.now()), key: '', note: '', from: 'that' });
    setTimeout(() => this.phase === 'on' && void s.rec.cut(this.id!).catch(() => {}), 500);
  }

  // ---- looking through a session ----

  async look(id: string) {
    this.id = id;
    this.looking = true;
    this.error = '';
    try {
      const s = await shelf();
      const se = s.book.sessions.get(id);
      if (!se) return;
      await finishKeeps(s);
      if (!se.found) {
        await hear(s, id);
        const found = await ask<Found>({ type: 'find', session: id });
        await s.book.found(id, found);
        void ask({ type: 'close', session: id }).catch(() => {});
        listening.delete(id);
      }
    } catch (e) {
      this.error = `It couldn’t be listened back to: ${(e as Error).message}. The recording is still here.`;
    } finally {
      this.looking = false;
    }
  }
  close() {
    this.silence();
    if (this.phase === 'off') this.id = null;
  }

  async keepIdea(i: FoundIdea, which: number, name: string) {
    const s = await shelf();
    const se = this.session;
    if (!se) return;
    const p = i.phrases[which];
    const note = [i.times > 1 ? `Played ${i.times} times` : '', i.bpm ? `about ${i.bpm} BPM` : ''].filter(Boolean).join(', ');
    const k = await s.book.mark({ session: se.id, a: Math.max(0, p.a - 0.2), b: Math.min(secondsIn(se), p.b + 0.3), name: name || nameAt(se.at + p.a * 1000), key: i.key ?? '', note, from: i.phrases[0].a });
    await cutOut(s, k);
    send(s.book);
  }
  async drop(i: FoundIdea, on = true) {
    await (await shelf()).book.drop(this.id!, i.phrases[0].a, on);
  }
  async rename(k: Keep, name: string) {
    try {
      await (await shelf()).book.rename(k.id, name.trim().slice(0, 80));
    } catch (e) {
      this.error = `It couldn’t be renamed: ${(e as Error).message}`;
    }
  }
  async discard(k: Keep) {
    this.silence();
    try {
      await (await shelf()).book.discard(k.id);
    } catch (e) {
      this.error = `It couldn’t be deleted: ${(e as Error).message}`;
    }
  }
  async retry() {
    const s = await shelf();
    await finishKeeps(s);
    void s.book.retry();
  }
  /** Deletes a session's audio now. */
  async forget(id: string) {
    this.silence();
    const s = await shelf();
    if (!(await s.book.forget(id))) this.error = 'Something you kept is still being saved from it. Try again in a moment.';
    else if (this.id === id) this.id = null;
  }

  // ---- hearing it ----

  private src: AudioBufferSourceNode | null = null;
  silence() {
    if (this.src) {
      this.src.onended = null;
      this.src.stop();
      this.src = null;
      releaseAudio(PLAY);
    }
    this.playing = '';
  }
  /** Plays seconds [a, b) of the session, or stops it if that's what's playing. */
  async play(key: string, a: number, b: number) {
    const was = this.playing;
    this.silence();
    if (was === key || this.phase !== 'off') return;
    const ctx = unlockAudio();
    const se = this.session;
    if (!ctx || !se) return;
    this.playing = key;
    try {
      const x = await audioOf(await shelf(), se, a, b);
      if (this.playing !== key || !x[0].length) return;
      const buf = new AudioBuffer({ length: x[0].length, numberOfChannels: x.length, sampleRate: se.rate });
      x.forEach((c, i) => buf.copyToChannel(c, i));
      const n = ctx.createBufferSource();
      n.buffer = buf;
      n.connect(ctx.destination);
      n.onended = () => this.silence();
      claimAudio(PLAY, () => this.silence());
      n.start();
      this.src = n;
    } catch (e) {
      this.playing = '';
      this.error = `It couldn’t be played: ${(e as Error).message}`;
    }
  }
}

export const nameAt = (ms: number) => `Noodle, ${new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`;
export const KEEP_DAYS = KEEP_MS / 24 / 3600_000;
export const noodle = new Noodle();
