// The storage worker: recordings land here straight from the audio thread
// and are on disk within half a second (the browser's private file system;
// its database where that's missing), so a crash or a closed lid loses next
// to nothing. It also does the slow work: FLAC, MP3, checksums, waveforms.
//
// A recording is <take>.pcm (raw 32-bit float, interleaved) until it's been
// encoded; audio that's ready or fetched is <take>.bin.

import { encodeFlac, FlacEncoder, flacHeader, toInts } from './flac';
import type { FromWorker, ToWorker } from './files';
import { encodeMp3 } from './mp3';
import { Peaks, peaksOf, peakStep, toBase64 } from './peaks';
import type { EncodedTake } from './sync';
import { wavParts } from './wavout';

interface Appender {
  write(x: Float32Array<ArrayBuffer>): void;
  flush(): Promise<void> | void;
  close(): Promise<void>;
}
interface Disk {
  append(name: string): Promise<Appender>;
  put(name: string, b: Blob): Promise<void>;
  get(name: string): Promise<Blob | null>;
  del(name: string): Promise<void>;
  list(): Promise<string[]>;
  wipe(): Promise<void>;
}

/** Not in TypeScript's DOM types (it's for workers). */
interface SyncHandle {
  truncate(n: number): void;
  write(b: AllowSharedBufferSource, o: { at: number }): number;
  flush(): void;
  close(): void;
}
const syncHandle = (h: FileSystemFileHandle) => (h as unknown as { createSyncAccessHandle(): Promise<SyncHandle> }).createSyncAccessHandle();

const post = (m: FromWorker, t: Transferable[] = []) => (self as unknown as Worker).postMessage(m, t);
const full = (e: unknown) => (/quota/i.test((e as Error)?.name + (e as Error)?.message) ? "This device's storage is full" : (e as Error)?.message || String(e));

async function opfs(folder: string, user: number): Promise<Disk> {
  const root = await navigator.storage.getDirectory();
  const name = `${folder}-u${user}`;
  let dir = await root.getDirectoryHandle(name, { create: true });
  if (typeof (FileSystemFileHandle.prototype as { createSyncAccessHandle?: unknown }).createSyncAccessHandle !== 'function') throw new Error('no sync access');
  const write = async (n: string, b: Blob) => {
    const h = await syncHandle(await dir.getFileHandle(n, { create: true }));
    try {
      h.truncate(0);
      for (let at = 0; at < b.size; ) {
        const part = new Uint8Array(await b.slice(at, at + (4 << 20)).arrayBuffer());
        const k = h.write(part, { at });
        if (k !== part.length) throw new Error("This device's storage is full");
        at += k;
      }
      h.flush();
    } finally {
      h.close();
    }
  };
  const del = (n: string) => dir.removeEntry(n).catch(() => {});
  return {
    async append(n) {
      const h = await syncHandle(await dir.getFileHandle(n, { create: true }));
      let at = 0;
      h.truncate(0);
      return {
        write(x) {
          const k = h.write(x, { at });
          at += k;
          if (k !== x.byteLength) throw new Error("This device's storage is full");
        },
        flush: () => h.flush(),
        async close() {
          h.flush();
          h.close();
        },
      };
    },
    async put(n, b) {
      // Written whole under another name first: a file that's there is complete.
      try {
        await write(n + '.part', b);
        const part = await dir.getFileHandle(n + '.part');
        const move = (part as unknown as { move?: (to: string) => Promise<void> }).move;
        if (move) await move.call(part, n);
        else {
          await write(n, b);
          await del(n + '.part');
        }
      } catch (e) {
        await del(n + '.part');
        throw e;
      }
    },
    get: async (n) => dir.getFileHandle(n).then((h) => h.getFile(), () => null),
    del,
    async list() {
      const out: string[] = [];
      for await (const k of (dir as unknown as { keys(): AsyncIterable<string> }).keys()) out.push(k);
      return out;
    },
    async wipe() {
      await root.removeEntry(name, { recursive: true }).catch(() => {});
      dir = await root.getDirectoryHandle(name, { create: true });
    },
  };
}

/** The same in IndexedDB: a file is its pieces, under [name, n]. */
async function idb(folder: string, user: number): Promise<Disk> {
  const open = indexedDB.open(`tabernacle-${folder}-files-u${user}`, 1);
  open.onupgradeneeded = () => open.result.createObjectStore('parts');
  const db = await wait(open);
  db.onversionchange = () => db.close();
  function wait<T>(r: IDBRequest<T>): Promise<T> {
    return new Promise((ok, no) => {
      r.onsuccess = () => ok(r.result);
      r.onerror = () => no(r.error);
    });
  }
  const all = (n: string) => IDBKeyRange.bound([n, 0], [n, Infinity]);
  const tx = <T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>) =>
    new Promise<T>((ok, no) => {
      const t = db.transaction('parts', mode);
      const r = f(t.objectStore('parts'));
      t.oncomplete = () => ok(r.result);
      t.onerror = t.onabort = () => no(t.error ?? r.error);
    });
  return {
    async append(n) {
      await tx('readwrite', (s) => s.delete(all(n)));
      let part = 0;
      let held: Float32Array<ArrayBuffer>[] = [];
      let failed: unknown = null;
      const flush = async () => {
        if (failed) throw failed;
        if (!held.length) return;
        const b = new Blob(held);
        held = [];
        await tx('readwrite', (s) => s.put(b, [n, part++])).catch((e) => {
          failed = e;
          throw e;
        });
      };
      return {
        write: (x) => void held.push(x),
        flush,
        close: flush,
      };
    },
    async put(n, b) {
      await tx('readwrite', (s) => {
        s.delete(all(n));
        return s.put(b, [n, 0]);
      });
    },
    async get(n) {
      const parts = (await tx('readonly', (s) => s.getAll(all(n)))) as Blob[];
      return parts.length ? new Blob(parts, { type: parts[0].type }) : null;
    },
    del: (n) => tx('readwrite', (s) => s.delete(all(n))).then(() => {}),
    list: async () => [...new Set(((await tx('readonly', (s) => s.getAllKeys())) as [string, number][]).map((k) => k[0]))],
    wipe: () => tx('readwrite', (s) => s.clear()).then(() => {}),
  };
}

let disk: Promise<Disk> | null = null;
const live = new Set<string>();

/** Recordings in pieces: ends the piece being written. */
const cuts = new Map<string, () => void>();

/**
 * Writes what comes in on the port to <take>.pcm; with `roll` (seconds), to
 * <take>.0.pcm, <take>.1.pcm, … one after another with no sample lost
 * between, each told of when it's whole (so a long recording can be packed,
 * and let go of, as it goes).
 */
async function record(d: Disk, m: Extract<ToWorker, { type: 'record' }>) {
  const { roll } = m;
  let n = 0;
  const name = (k: number) => (roll ? `${m.take}.${k}.pcm` : `${m.take}.pcm`);
  let file = await d.append(name(0));
  /** The next piece's file, open and waiting: changing over takes no time. */
  let ready: Appender | null = roll ? await d.append(name(1)) : null;
  let frames = 0;
  let piece = 0;
  let since = 0;
  let broken = false;
  let cutting = false;
  let chain: Promise<unknown> = Promise.resolve();
  const peaks = new Peaks(Math.round(m.rate / 50));
  const fail = (e: unknown) => {
    if (broken) return;
    broken = true;
    post({ rec: m.take, error: full(e) });
  };
  const change = () => {
    if (!ready || !piece) return;
    const [old, k, len] = [file, n, piece];
    file = ready;
    ready = null;
    cutting = false;
    n++;
    piece = 0;
    chain = chain
      .then(() => old.close())
      .then(() => post({ rec: m.take, piece: k, frames: len }))
      .then(async () => void (ready = await d.append(name(k + 2))))
      .catch(fail);
  };
  if (roll)
    cuts.set(m.take, () => {
      cutting = piece > 0;
      change();
    });
  live.add(m.take);
  m.port.onmessage = ({ data }: MessageEvent<{ type: 'pcm'; data: Float32Array<ArrayBuffer> } | { type: 'end' }>) => {
    if (data.type === 'end') {
      cuts.delete(m.take);
      // (What `chain` still has to do may open one more file: that's waited for first.)
      chain = chain
        .then(() => file.close())
        .then(async () => {
          if (!roll) return;
          await ready?.close();
          await d.del(name(n + 1));
          if (piece) post({ rec: m.take, piece: n, frames: piece });
          else await d.del(name(n));
        })
        .catch(fail)
        .then(() => {
          live.delete(m.take);
          m.port.close();
          post({ rec: m.take, done: frames });
        });
      return;
    }
    if (broken) return;
    try {
      file.write(data.data);
    } catch (e) {
      return fail(e);
    }
    const len = data.data.length / m.channels;
    frames += len;
    piece += len;
    since += len;
    peaks.add(data.data, m.channels);
    if (since > m.rate / 3) {
      since = 0;
      const now = file;
      chain = chain.then(() => (now === file ? now.flush() : undefined)).catch(fail);
      post({ rec: m.take, frames, peaks: peaks.take() });
    }
    if (roll && (cutting || piece >= roll * m.rate)) change();
  };
}

const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');
const sha = async (b: Blob) => hex(await crypto.subtle.digest('SHA-256', await b.arrayBuffer()));

async function floats(b: Blob): Promise<Float32Array<ArrayBuffer>> {
  // A crash can leave half a sample at the end.
  return new Float32Array(await b.slice(0, b.size - (b.size % 4)).arrayBuffer());
}

/** <take>.pcm to FLAC in <take>.bin, a second or so at a time. */
async function encode(d: Disk, m: Extract<ToWorker, { type: 'encode' }>): Promise<EncodedTake> {
  const raw = await d.get(m.take + '.pcm');
  if (!raw) throw new Error("That recording isn't on this device");
  const ch = m.channels as 1 | 2;
  const frames = Math.floor(raw.size / 4 / ch);
  const f = { sampleRate: m.rate, channels: ch, bits: 24 as const };
  const enc = new FlacEncoder(f);
  const parts: Uint8Array<ArrayBuffer>[] = [Uint8Array.from(flacHeader(f, frames))];
  const peaks = new Peaks(peakStep(frames, m.rate));
  const chunk = enc.block * 16;
  for (let at = 0; at < frames; at += chunk) {
    const x = await floats(raw.slice(at * ch * 4, Math.min(frames, at + chunk) * ch * 4));
    peaks.add(x, ch);
    for (let i = 0; i < x.length / ch; i += enc.block) {
      const b = x.subarray(i * ch, (i + enc.block) * ch);
      parts.push(Uint8Array.from(enc.encode(Array.from({ length: ch }, (_, c) => toInts(b, 24, ch, c)))));
    }
  }
  const blob = new Blob(parts, { type: 'audio/flac' });
  await d.put(m.take + '.bin', blob);
  return { size: blob.size, sha256: await sha(blob), peaks: toBase64(peaks.all()), duration_ms: Math.round((frames / m.rate) * 1000), mime: 'audio/flac' };
}

async function mp3(chans: Float32Array[], rate: number, kbps: number) {
  return new Blob(await encodeMp3(chans, rate, kbps), { type: 'audio/mpeg' });
}

async function handle(m: ToWorker): Promise<[unknown, Transferable[]?]> {
  if (m.type === 'open') {
    let kind: 'opfs' | 'idb' = 'opfs';
    disk = opfs(m.folder, m.user).catch(() => {
      kind = 'idb';
      return idb(m.folder, m.user);
    });
    await disk;
    return [kind];
  }
  if (m.type === 'mp3') return [await mp3(m.chans, m.rate, m.kbps)];
  if (!disk) throw new Error('not open');
  const d = await disk;
  switch (m.type) {
    case 'record':
      return [await record(d, m)];
    case 'cut':
      return [cuts.get(m.take)?.()];
    case 'pcm': {
      const raw = await d.get(m.take + '.pcm');
      if (!raw) return [[]];
      const x = await floats(raw);
      const n = Math.floor(x.length / m.channels);
      const out = m.channels === 1 ? [x] : Array.from({ length: m.channels }, (_, c) => Float32Array.from({ length: n }, (_, i) => x[i * m.channels + c]));
      return [out, out.map((o) => o.buffer)];
    }
    case 'encode':
      if (live.has(m.take)) throw new Error('still recording');
      return [await encode(d, m)];
    case 'store': {
      const blob =
        m.as === 'mp3'
          ? await mp3(m.chans, m.rate, m.kbps)
          : new Blob(encodeFlac(m.chans, m.rate, m.bits ?? 24).map((p) => Uint8Array.from(p)), { type: 'audio/flac' });
      await d.put(m.name, blob);
      const r: EncodedTake = { size: blob.size, sha256: await sha(blob), peaks: toBase64(peaksOf(m.chans, m.rate)), duration_ms: Math.round((m.chans[0].length / m.rate) * 1000), mime: blob.type };
      return [r];
    }
    case 'finish':
      for (const f of m.files) {
        const parts = f.as === 'mp3' ? await encodeMp3(m.chans, m.rate, 320) : f.as === 'wav' ? wavParts(m.chans, m.rate, 16) : encodeFlac(m.chans, m.rate, 24).map((p) => Uint8Array.from(p));
        await d.put(f.name, new Blob(parts));
      }
      return [undefined];
    case 'put':
      return [await d.put(m.name, m.blob)];
    case 'get':
      return [await d.get(m.name)];
    case 'size':
      return [(await d.get(m.name))?.size ?? 0];
    case 'del':
      return [await d.del(m.name)];
    case 'list':
      return [await d.list()];
    case 'wipe':
      return [await d.wipe()];
  }
}

self.onmessage = async ({ data: m }: MessageEvent<ToWorker & { id: number }>) => {
  try {
    const [ok, transfer] = await handle(m);
    post({ id: m.id, ok }, transfer);
  } catch (e) {
    post({ id: m.id, error: full(e) });
  }
};
