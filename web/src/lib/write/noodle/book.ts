// Noodle's sessions on this device, and what was kept from them on its way
// to the ideas inbox. Pure: storage, server and clock come from outside.
//
// A session's audio is on disk in pieces of half a minute (<id>.0, <id>.1,
// …), journalled as they're finished, so a crash or a closed tab leaves all
// of it but the last moment, and an hour never sits in memory. Nothing in a
// session is ever sent. What's kept is copied out of it into a recording of
// its own; that goes to the inbox, and stays here until it's there.
//
// The rest goes KEEP_MS after the session: said on the screen, and cleared
// when the app next starts after that.

import type { KV } from '../../offline/kv';
import type { Idea } from '../types';
import type { Found } from './phrases';

/** What isn't kept is deleted this long after the session. */
export const KEEP_MS = 3 * 24 * 3600_000;
/** A session stops by itself here. */
export const MAX_SEC = 2 * 3600;
export const PIECE_SEC = 30;
/** A recording in the inbox is at most this long: longer ones are sent as several. */
export const CLIP_SEC = 300;

export interface NoodleSession {
  id: string;
  /** When it began, and when it ended or was last known to be going (ms). */
  at: number;
  end: number;
  state: 'live' | 'ended';
  /** It wasn't stopped: the tab closed or crashed. */
  cutOff?: boolean;
  rate: number;
  channels: number;
  /** Frames in each piece. */
  pieces: number[];
  /** What the analysis found, once it has. */
  found?: Found;
  /** Thrown away in the list (by the first phrase's start). */
  dropped: number[];
}

export interface Keep {
  id: string;
  session: string;
  /** Seconds in the session. */
  a: number;
  b: number;
  name: string;
  key: string;
  note: string;
  /** "Keep that", or picked from the list (by the idea's first phrase's start). */
  from: 'that' | number;
  /** marked: still to be cut out of the session. sent: in the inbox. */
  state: 'marked' | 'ready' | 'sent';
  /** When it was played (ms). */
  at: number;
  /** Its recordings, in order: <id>.<n>.bin. */
  clips: { size: number; ms: number; sent?: boolean }[];
  idea?: number;
  /** An idea was asked for and no answer came: it may be there. */
  asked?: boolean;
  error?: string;
  /** Needs the person (no space, say); others are tried again. */
  stuck?: boolean;
}

export interface BookFiles {
  get(name: string): Promise<Blob | null>;
  size(name: string): Promise<number>;
  del(name: string): Promise<void>;
  list(): Promise<string[]>;
}

export interface IdeasApi {
  create(p: { kind: 'audio'; title: string; body: string; key: string }): Promise<Idea>;
  patch(id: number, p: { title: string }): Promise<unknown>;
  remove(id: number): Promise<unknown>;
  list(): Promise<Idea[]>;
  upload(b: Blob, p: { idea_id: number; name: string; duration_ms: number; recorded_at: string; sent_at: string }): Promise<unknown>;
  /** The server answered, and said no (null: it didn't answer). */
  refusal(e: unknown): { status: number; message: string } | null;
}

const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (x) => 'abcdefghijklmnopqrstuvwxyz234567'[x & 31]).join('');
const iso = (ms: number) => new Date(ms).toISOString();

export const secondsIn = (s: NoodleSession) => s.pieces.reduce((n, p) => n + p, 0) / s.rate;

/** The pieces with seconds [a, b) in them, each with where it starts and which of its frames are wanted. */
export function spread(s: NoodleSession, a: number, b: number): { n: number; from: number; to: number; at: number }[] {
  const [fa, fb] = [Math.max(0, Math.round(a * s.rate)), Math.round(b * s.rate)];
  const out: { n: number; from: number; to: number; at: number }[] = [];
  let start = 0;
  s.pieces.forEach((len, n) => {
    const from = Math.max(0, fa - start);
    const to = Math.min(len, fb - start);
    if (to > from) out.push({ n, from, to, at: start + from - fa });
    start += len;
  });
  return out;
}

export class NoodleBook {
  sessions = new Map<string, NoodleSession>();
  keeps = new Map<string, Keep>();
  changed: () => void = () => {};
  private loaded: Promise<void> | null = null;
  private running: Promise<void> | null = null;
  private again = false;

  constructor(
    private kv: KV,
    private files: BookFiles,
    private api: IdeasApi,
    private o: { now?: () => number; online?: () => boolean; live?: () => Promise<Set<string>> } = {},
  ) {}
  private now = () => (this.o.now ?? Date.now)();

  load(): Promise<void> {
    return (this.loaded ??= (async () => {
      for (const k of await this.kv.keys()) {
        if (k.startsWith('s:')) this.sessions.set(k.slice(2), (await this.kv.get<NoodleSession>(k))!);
        if (k.startsWith('k:')) this.keeps.set(k.slice(2), (await this.kv.get<Keep>(k))!);
      }
      await this.tidy();
      this.changed();
    })());
  }

  // Changes are written in the order they're made.
  private chain: Promise<unknown> = Promise.resolve();
  private write(key: string, v: unknown): Promise<void> {
    const copy = JSON.parse(JSON.stringify(v)) as unknown;
    const p = this.chain.then(() => this.kv.put(key, copy));
    this.chain = p.catch(() => {});
    return p;
  }
  private saveSession(s: NoodleSession) {
    this.sessions.set(s.id, s);
    this.changed();
    return this.write('s:' + s.id, s);
  }
  private saveKeep(k: Keep) {
    this.keeps.set(k.id, k);
    this.changed();
    return this.write('k:' + k.id, k);
  }
  private async dropKeep(k: Keep) {
    this.keeps.delete(k.id);
    this.changed();
    await this.chain;
    await this.kv.del('k:' + k.id);
    for (let n = 0; n < Math.max(1, k.clips.length); n++) await this.files.del(`${k.id}.${n}.bin`);
  }

  // ---- sessions ----

  /** Journals a session that's about to start. */
  async begin(rate: number, channels: number): Promise<NoodleSession> {
    await this.load();
    const s: NoodleSession = { id: newId(), at: this.now(), end: this.now(), state: 'live', rate, channels, pieces: [], dropped: [] };
    await this.saveSession(s);
    return s;
  }
  async piece(id: string, n: number, frames: number) {
    const s = this.sessions.get(id);
    if (!s) return;
    const pieces = [...s.pieces];
    pieces[n] = frames;
    await this.saveSession({ ...s, pieces, end: this.now() });
  }
  async end(id: string) {
    const s = this.sessions.get(id);
    if (!s) return;
    if (!s.pieces.length) return this.forget(id);
    await this.saveSession({ ...s, state: 'ended', end: this.now() });
  }
  async found(id: string, found: Found) {
    const s = this.sessions.get(id);
    if (s) await this.saveSession({ ...s, found });
  }
  async drop(id: string, first: number, on = true) {
    const s = this.sessions.get(id);
    if (s) await this.saveSession({ ...s, dropped: on ? [...s.dropped, first] : s.dropped.filter((x) => x !== first) });
  }

  /** When what wasn't kept of a session goes. */
  goes = (s: NoodleSession) => s.end + KEEP_MS;

  /** Deletes a session's audio. What was kept from it is safe: it's a copy, or (still to be cut out) this waits. */
  async forget(id: string): Promise<boolean> {
    if ([...this.keeps.values()].some((k) => k.session === id && k.state === 'marked')) return false;
    this.sessions.delete(id);
    this.changed();
    await this.chain;
    await this.kv.del('s:' + id);
    for (const f of await this.files.list()) if (f.startsWith(id + '.')) await this.files.del(f);
    for (const k of [...this.keeps.values()]) if (k.session === id && k.state === 'sent') await this.dropKeep(k);
    return true;
  }

  /** The pieces that are on disk: those journalled, and what was written and never journalled as whole. */
  private async count(s: NoodleSession): Promise<{ pieces: number[]; more: number }> {
    const pieces: number[] = [];
    let more = 0;
    for (let n = 0; ; n++) {
      let frames = s.pieces[n] ?? 0;
      if (!frames) more += frames = Math.floor((await this.files.size(`${s.id}.${n}.pcm`)) / 4 / s.channels);
      if (!frames) return { pieces, more };
      pieces.push(frames);
    }
  }
  async recount(id: string) {
    const s = this.sessions.get(id);
    if (s) await this.saveSession({ ...s, pieces: (await this.count(s)).pieces });
  }

  /** Sessions a closed tab or a crash cut short are ended, with every piece that's on disk; old ones go; so do files nobody knows. */
  private async tidy() {
    const live = (await this.o.live?.()) ?? new Set<string>();
    for (const s of [...this.sessions.values()]) {
      if (s.state === 'live' && !live.has(s.id)) {
        const { pieces, more } = await this.count(s);
        if (pieces.reduce((n, p) => n + p, 0) < s.rate) await this.forget(s.id);
        else await this.saveSession({ ...s, pieces, state: 'ended', cutOff: true, end: s.end + (more / s.rate) * 1000 });
      }
      const cur = this.sessions.get(s.id);
      if (cur?.state === 'ended' && this.now() > this.goes(cur)) await this.forget(s.id);
    }
    const known = new Set([...this.sessions.keys(), ...this.keeps.keys()]);
    for (const f of await this.files.list()) if (!known.has(f.split('.')[0]) && !live.has(f.split('.')[0])) await this.files.del(f);
  }

  // ---- keeping ----

  async mark(p: Pick<Keep, 'session' | 'a' | 'b' | 'name' | 'key' | 'note' | 'from'>): Promise<Keep> {
    const s = this.sessions.get(p.session);
    const k: Keep = { ...p, id: newId(), state: 'marked', at: (s?.at ?? this.now()) + p.a * 1000, clips: [] };
    await this.saveKeep(k);
    return k;
  }
  async trim(id: string, a: number, b: number) {
    const k = this.keeps.get(id);
    if (k?.state === 'marked') await this.saveKeep({ ...k, a, b, at: k.at + (a - k.a) * 1000 });
  }
  /** Its recordings are cut out and on disk. */
  async ready(id: string, clips: { size: number; ms: number }[]) {
    const k = this.keeps.get(id);
    if (!k) return;
    await this.saveKeep({ ...k, state: 'ready', clips, error: undefined });
    void this.run();
  }
  async failed(id: string, error: string) {
    const k = this.keeps.get(id);
    if (k) await this.saveKeep({ ...k, error });
  }

  async rename(id: string, name: string) {
    const k = this.keeps.get(id);
    if (!k || k.name === name) return;
    await this.saveKeep({ ...k, name });
    if (k.idea && k.state === 'sent') await this.api.patch(k.idea, { title: name });
  }
  /** Not wanted after all: off this device, and out of the inbox if it got there. */
  async discard(id: string) {
    const k = this.keeps.get(id);
    if (!k) return;
    if (k.idea) await this.api.remove(k.idea).catch((e) => {
      if (this.api.refusal(e)?.status !== 404) throw e;
    });
    await this.dropKeep(k);
  }

  /** Kept, and not in the inbox yet. */
  waiting = () => [...this.keeps.values()].filter((k) => k.state !== 'sent');

  /** Sends what's kept. One at a time; a call while it runs makes it look again. */
  run(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      await this.load();
      do {
        this.again = false;
        for (const k of [...this.keeps.values()]) {
          if (k.state !== 'ready' || k.stuck || !(this.o.online?.() ?? true)) continue;
          if (!(await this.send(k.id))) return;
        }
      } while (this.again);
    })().finally(() => (this.running = null));
    return this.running;
  }
  async retry() {
    for (const k of this.waiting()) if (k.stuck || k.error) await this.saveKeep({ ...k, stuck: undefined, error: undefined });
    return this.run();
  }

  /** False when the server can't be reached. */
  private async send(id: string): Promise<boolean> {
    const get = () => this.keeps.get(id);
    let k = get()!;
    /** Tried before: some of it may have got through. */
    const before = !!k.asked;
    const title = k.name || 'Noodle';
    try {
      if (!k.idea) {
        let idea: Idea | undefined;
        if (before) {
          // It may have got through the last time: one of this name with nothing in it.
          const taken = new Set([...this.keeps.values()].map((x) => x.idea));
          idea = (await this.api.list()).find((i) => i.kind === 'audio' && i.title === title && !i.clips.length && !taken.has(i.id));
        } else await this.saveKeep({ ...k, asked: true });
        idea ??= await this.api.create({ kind: 'audio', title, body: k.note, key: k.key });
        if (!get()) {
          await this.api.remove(idea.id);
          return true;
        }
        await this.saveKeep({ ...get()!, idea: idea.id });
      }
      k = get()!;
      let at = k.at;
      for (let n = 0; n < k.clips.length; n++) {
        const c = k.clips[n];
        if (!c.sent) {
          const name = k.clips.length > 1 ? `${title.slice(0, 60)} ${n + 1}` : title.slice(0, 60);
          const there = before ? (await this.api.list()).find((i) => i.id === k.idea)?.clips.some((x) => x.name === name && x.duration_ms === c.ms) : false;
          if (!there) {
            const b = await this.files.get(`${id}.${n}.bin`);
            if (!b) throw new Error('Its audio is missing from this device');
            await this.api.upload(new Blob([b], { type: 'audio/flac' }), { idea_id: k.idea!, name, duration_ms: c.ms, recorded_at: iso(at), sent_at: iso(this.now()) });
          }
          if (!get()) return true;
          const clips = get()!.clips.map((x, i) => (i === n ? { ...x, sent: true } : x));
          await this.saveKeep({ ...get()!, clips });
        }
        at += c.ms;
      }
      const done = get();
      if (!done) return true;
      await this.saveKeep({ ...done, state: 'sent', error: undefined, asked: undefined });
      for (let n = 0; n < done.clips.length; n++) await this.files.del(`${id}.${n}.bin`);
      // Named while it was on its way.
      if (done.name !== k.name) await this.api.patch(done.idea!, { title: done.name || 'Noodle' });
      // Its session's gone: nothing left to show it by.
      if (!this.sessions.has(done.session)) await this.dropKeep(done);
      return true;
    } catch (e) {
      const no = this.api.refusal(e);
      const cur = get();
      if (cur && no) {
        // The idea was deleted in the inbox meanwhile: a new one, next time.
        if (no.status === 404 && cur.idea) await this.saveKeep({ ...cur, idea: undefined, asked: undefined, clips: cur.clips.map((c) => ({ ...c, sent: undefined })) });
        else await this.saveKeep({ ...cur, error: no.message, ...(no.status < 500 ? { stuck: true } : {}) });
      } else if (cur && /missing from this device/.test((e as Error).message)) await this.saveKeep({ ...cur, error: (e as Error).message, stuck: true });
      else return !!no;
      return true;
    }
  }
}
