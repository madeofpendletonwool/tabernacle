// Recordings between this device and the server. A take is journalled
// before its first sample and goes one way:
//
//   recording → recorded (raw, on disk) → ready (FLAC, on disk) → synced
//
// Audio that isn't on the server is never thrown away here, whatever goes
// wrong; audio that is stays as a cache for playing offline, oldest-used out
// first. Uploads carry on where they stopped (the server says where). Pure:
// storage, server and clock come from outside, so tests can pull the plug.

import type { KV } from '../../offline/kv';
import type { PartInput, Take, TakeRec, TakeUpload } from '../types';

export interface EncodedTake {
  size: number;
  sha256: string;
  /** base64. */
  peaks: string;
  duration_ms: number;
  mime: string;
}

/** What a recording needs to be put on the timeline by someone who wasn't there (after a crash). */
export interface TakePlan {
  track: string;
  a: number;
  b: number;
  loop: boolean;
  /** Seconds. */
  latency: number;
  fileStart: number;
  passes: { t: number; sec: number }[];
  /** The pass marked as the one to hear (0-based). */
  keep?: number;
}

export interface LocalTake {
  uid: string;
  draft: number;
  kind: 'take' | 'mix';
  name: string;
  state: 'recording' | 'recorded' | 'ready' | 'synced';
  /** When it was made, and last played (ms). */
  at: number;
  used: number;
  channels: number;
  rate: number;
  rec: TakeRec;
  /** A mixdown's code for what it was made from (album/print.ts). */
  print?: string;
  plan?: TakePlan;
  enc?: EncodedTake;
  /** Bytes here (synced: 0 once the audio has been let go). */
  bytes: number;
  /** Why it isn't going up: `stuck` ones wait for the person (no space, no access), others are tried again. */
  error?: string;
  stuck?: boolean;
  /** Bytes on the server so far. */
  sent?: number;
  /** The server's id once there. */
  id?: number;
  /** A part suggested for the song, sent with it (absent: a take like any other). */
  part?: PartInput;
  /** Not to be sent yet: whoever played it is still listening back. */
  hold?: boolean;
  /** Deleted before it was ever sent (ms): kept a while, in case of an undo. */
  deleted?: number;
}

export interface TakeStore {
  encode(take: string, channels: number, rate: number): Promise<EncodedTake>;
  get(name: string): Promise<Blob | null>;
  put(name: string, b: Blob): Promise<void>;
  size(name: string): Promise<number>;
  del(name: string): Promise<void>;
  list(): Promise<string[]>;
}

export interface TakesApi {
  begin(draft: number, p: { uid: string; kind: 'take' | 'mix'; name: string; rec: TakeRec; part?: PartInput; print?: string; recorded_at: string; sent_at: string } & Omit<EncodedTake, 'mime'>): Promise<TakeUpload>;
  /** Throws {status, offset?} on a refusal. */
  append(id: number, offset: number, chunk: Blob): Promise<TakeUpload>;
  audio(url: string): Promise<Blob>;
}

/** The server said no: status, and for 409 where it is. */
export class Refused extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly offset?: number,
  ) {
    super(message);
  }
}

const CHUNK = 2 << 20;
/** Deleted here before being sent: gone for good after this. */
const TRASH_MS = 14 * 24 * 3600_000;
const key = (uid: string) => 't:' + uid;
const iso = (ms: number) => new Date(ms).toISOString();

export class TakeSync {
  private takes = new Map<string, LocalTake>();
  private loaded: Promise<void> | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private fetching = new Map<string, Promise<Blob>>();
  changed: () => void = () => {};
  /** A take arrived on the server. */
  arrived: (t: LocalTake, take: Take) => void = () => {};

  constructor(
    private kv: KV,
    private files: TakeStore,
    private api: TakesApi,
    private o: {
      now?: () => number;
      online?: () => boolean;
      chunk?: number;
      /** Which recordings are being made right now, in any tab. */
      live?: () => Promise<Set<string>>;
    } = {},
  ) {}

  private now = () => (this.o.now ?? Date.now)();

  load(): Promise<void> {
    return (this.loaded ??= (async () => {
      for (const k of await this.kv.keys()) {
        if (!k.startsWith('t:')) continue;
        const t = await this.kv.get<LocalTake>(k);
        if (t && !this.takes.has(t.uid)) this.takes.set(t.uid, t);
      }
      this.changed();
    })());
  }

  all = () => [...this.takes.values()];
  of = (draft: number) => this.all().filter((t) => t.draft === draft);
  get = (uid: string) => this.takes.get(uid);
  /** Not on the server yet (recordings underway too). */
  waiting = () => this.all().filter((t) => t.state !== 'synced' && !t.deleted);

  private async save(t: LocalTake) {
    this.takes.set(t.uid, t);
    await this.kv.put(key(t.uid), t);
    this.changed();
  }

  /** Journals a recording that's about to start. */
  async begin(t: Pick<LocalTake, 'uid' | 'draft' | 'name' | 'channels' | 'rate' | 'rec' | 'plan' | 'part' | 'hold'>) {
    await this.load();
    await this.save({ ...t, kind: 'take', state: 'recording', at: this.now(), used: this.now(), bytes: 0 });
  }

  /** What's learnt while recording (when the first sample was, each pass). */
  async note(uid: string, p: Partial<Pick<LocalTake, 'plan' | 'rec' | 'name' | 'part'>>) {
    const t = this.takes.get(uid);
    if (t) await this.save({ ...t, ...p });
  }

  /** The last sample is on disk. */
  async recorded(uid: string, frames: number, p: Partial<Pick<LocalTake, 'plan' | 'rec'>> = {}) {
    const t = this.takes.get(uid);
    if (!t) return;
    await this.save({ ...t, ...p, state: 'recorded', bytes: frames * t.channels * 4 });
    void this.run();
  }

  /** Listened back and sent off. */
  async release(uid: string, part: PartInput) {
    const t = this.takes.get(uid);
    if (!t) return;
    await this.save({ ...t, part, hold: undefined, error: undefined, stuck: undefined });
    void this.run();
  }

  /** A file that's ready to go as it is (a mixdown; stored under `uid`.bin already). */
  async add(t: Pick<LocalTake, 'uid' | 'draft' | 'kind' | 'name' | 'channels' | 'rate' | 'rec' | 'print'>, enc: EncodedTake) {
    await this.load();
    // One mixdown a draft: an older one that never went up is replaced by this.
    if (t.kind === 'mix') for (const o of this.of(t.draft)) if (o.kind === 'mix' && o.uid !== t.uid) await this.forget(o.uid);
    await this.save({ ...t, state: 'ready', at: this.now(), used: this.now(), enc, bytes: enc.size });
    void this.run();
  }

  /** Recordings cut short: journalled as underway, but nobody's making them. Those with no audio are dropped. */
  async interrupted(): Promise<(LocalTake & { frames: number })[]> {
    await this.load();
    const live = (await this.o.live?.()) ?? new Set<string>();
    const out: (LocalTake & { frames: number })[] = [];
    for (const t of this.all()) {
      if (t.state !== 'recording' || live.has(t.uid)) continue;
      const frames = Math.floor((await this.files.size(t.uid + '.pcm')) / 4 / t.channels);
      if (frames < t.rate * 0.25) await this.forget(t.uid);
      else out.push({ ...t, frames });
    }
    return out;
  }

  /** Takes a recording off this device for good. */
  async forget(uid: string) {
    this.takes.delete(uid);
    await this.kv.del(key(uid));
    await this.files.del(uid + '.pcm');
    await this.files.del(uid + '.bin');
    this.changed();
  }

  /** Deletes a take that never reached the server; kept (not sent) until TRASH_MS is up. */
  async trash(uid: string, on: boolean) {
    const t = this.takes.get(uid);
    if (!t || t.state === 'synced' || !!t.deleted === on) return;
    const { deleted: _, ...rest } = t;
    await this.save(on ? { ...rest, deleted: this.now() } : rest);
    if (!on) void this.run();
  }

  /** What a draft plays now: takes deleted here that it uses again (undo) are back. */
  async reconcile(draft: number, used: Set<string>) {
    for (const t of this.of(draft)) if (t.deleted && used.has(t.uid)) await this.trash(t.uid, false);
  }

  /** Try the stuck ones again (space was made, or the person asked). */
  async retry() {
    for (const t of this.all()) if (t.error) await this.save({ ...t, error: undefined, stuck: undefined });
    return this.run();
  }

  /** Encodes and sends whatever's waiting. One at a time; a call while it runs makes it look again. */
  run(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      await this.load();
      do {
        this.again = false;
        for (const t of this.all().sort((a, b) => a.at - b.at)) {
          if (t.deleted) {
            if (this.now() - t.deleted > TRASH_MS) await this.forget(t.uid);
            continue;
          }
          try {
            if (t.state === 'recorded') await this.encode(t.uid);
          } catch (e) {
            await this.fail(t.uid, `Couldn't prepare it: ${(e as Error).message}`, false);
          }
        }
        for (const t of this.all().sort((a, b) => a.at - b.at)) {
          if (t.state !== 'ready' || t.deleted || t.stuck || t.hold || !(this.o.online?.() ?? true)) continue;
          if (!(await this.send(t.uid))) break; // no connection: later
        }
      } while (this.again);
    })().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async fail(uid: string, error: string, stuck: boolean) {
    const t = this.takes.get(uid);
    if (t) await this.save({ ...t, error, ...(stuck ? { stuck } : {}) });
  }

  private async encode(uid: string) {
    const t = this.takes.get(uid)!;
    const enc = await this.files.encode(uid, t.channels, t.rate);
    const cur = this.takes.get(uid);
    if (!cur) return;
    await this.save({ ...cur, enc, state: 'ready', bytes: enc.size, error: undefined });
    // Only now that the encoded file is whole and journalled.
    await this.files.del(uid + '.pcm');
  }

  /** Sends one. False when the server can't be reached. */
  private async send(uid: string): Promise<boolean> {
    const t = this.takes.get(uid);
    if (!t?.enc) return true;
    const blob = await this.files.get(uid + '.bin');
    if (!blob || blob.size !== t.enc.size) {
      const raw = await this.files.size(uid + '.pcm');
      if (raw) await this.save({ ...t, state: 'recorded', enc: undefined });
      else await this.fail(uid, 'Its audio is missing from this device', true);
      this.again ||= raw > 0;
      return true;
    }
    const size = this.o.chunk ?? CHUNK;
    try {
      const { mime: _, ...meta } = t.enc;
      const start = () => this.api.begin(t.draft, { uid, kind: t.kind, name: this.takes.get(uid)?.name ?? t.name, rec: t.rec, ...(t.part ? { part: t.part } : {}), ...(t.print ? { print: t.print } : {}), recorded_at: iso(t.at), sent_at: iso(this.now()), ...meta });
      let up = await start();
      let damaged = 0;
      while (!up.take) {
        if (this.takes.get(uid)?.deleted || !this.takes.has(uid)) return true;
        const { offset } = up;
        this.progress(uid, offset);
        const id = up.id!;
        try {
          up = { id, ...(await this.api.append(id, offset, blob.slice(offset, offset + size))) };
        } catch (e) {
          if (!(e instanceof Refused) || (e.status !== 409 && e.status !== 404)) throw e;
          // Somewhere else than thought (or gone, or arrived damaged and starting over): ask, a few times.
          if (++damaged > 5) throw e;
          up = e.status === 409 && e.offset !== undefined ? { id, offset: e.offset } : await start();
        }
      }
      const cur = this.takes.get(uid);
      if (!cur) return true;
      await this.save({ ...cur, state: 'synced', id: up.take.id, sent: undefined, error: undefined, stuck: undefined, plan: undefined });
      this.arrived(cur, up.take);
      return true;
    } catch (e) {
      if (!(e instanceof Refused)) {
        this.progress(uid, undefined);
        return false;
      }
      // 5xx: the server's having trouble; the rest is an answer.
      await this.fail(uid, e.message, e.status < 500);
      return true;
    }
  }

  private progress(uid: string, sent: number | undefined) {
    const t = this.takes.get(uid);
    if (!t) return;
    this.takes.set(uid, { ...t, sent });
    this.changed();
  }

  /** A take's audio: from here, or fetched and kept. */
  async audio(uid: string, remote?: Take): Promise<Blob | null> {
    await this.load();
    const t = this.takes.get(uid);
    const have = t && t.state !== 'recording' && t.state !== 'recorded' ? await this.files.get(uid + '.bin') : null;
    if (have && t) {
      if (this.now() - t.used > 60_000) await this.save({ ...t, used: this.now() });
      return have;
    }
    if (!remote) return null;
    let f = this.fetching.get(uid);
    if (!f) {
      f = (async () => {
        const blob = await this.api.audio(remote.url);
        try {
          await this.files.put(uid + '.bin', blob);
          await this.save({
            uid,
            draft: t?.draft ?? 0,
            kind: remote.kind,
            name: remote.name,
            state: 'synced',
            at: t?.at ?? (Date.parse(remote.recorded_at ?? remote.created_at) || this.now()),
            used: this.now(),
            channels: remote.channels,
            rate: remote.sample_rate,
            rec: remote.rec,
            bytes: blob.size,
            id: remote.id,
          });
        } catch {
          // No room to keep it: it's only a cache.
        }
        return blob;
      })().finally(() => this.fetching.delete(uid));
      this.fetching.set(uid, f);
    }
    return f;
  }

  /** Bytes kept only for playing offline. */
  cached = () => this.all().reduce((n, t) => n + (t.state === 'synced' ? t.bytes : 0), 0);

  /** Lets go of audio that's safely on the server, least recently played first, down to `budget` bytes. Never anything else. */
  async evict(budget: number, keep: Set<string> = new Set()) {
    let left = this.cached();
    for (const t of this.all().sort((a, b) => a.used - b.used)) {
      if (left <= budget) break;
      if (t.state !== 'synced' || !t.bytes || keep.has(t.uid)) continue;
      left -= t.bytes;
      await this.forget(t.uid);
    }
    // Files nobody knows (a write cut short).
    const known = new Set(this.takes.keys());
    for (const f of await this.files.list()) if (!known.has(f.split('.')[0]) && !this.fetching.has(f.split('.')[0])) await this.files.del(f);
  }

  /** Signing out: what's on the server goes from here; what isn't stays for the next sign-in. Returns how many stayed. */
  async leave(): Promise<number> {
    await this.load();
    for (const t of this.all()) if (t.state === 'synced' || t.deleted) await this.forget(t.uid);
    return this.takes.size;
  }
}
