// Audio kept on this device, by name, for one person: what the storage
// worker does, and the page's side of talking to it. The worker owns the
// files, so a busy page never holds a recording up.

import type { EncodedTake } from './sync';
import TakeWorker from './take.worker.ts?worker';

export type ToWorker =
  | { type: 'open'; folder: string; user: number }
  | { type: 'record'; take: string; channels: number; rate: number; port: MessagePort; roll?: number }
  | { type: 'cut'; take: string }
  | { type: 'pcm'; take: string; channels: number }
  | { type: 'encode'; take: string; channels: number; rate: number }
  | { type: 'store'; name: string; chans: Float32Array[]; rate: number; as: 'flac' | 'mp3'; kbps: number; bits?: 16 | 24 }
  | { type: 'finish'; chans: Float32Array[]; rate: number; files: { name: string; as: 'flac' | 'mp3' | 'wav' }[] }
  | { type: 'mp3'; chans: Float32Array[]; rate: number; kbps: number }
  | { type: 'put'; name: string; blob: Blob }
  | { type: 'get'; name: string }
  | { type: 'size'; name: string }
  | { type: 'del'; name: string }
  | { type: 'list' }
  | { type: 'wipe' };

export type FromWorker =
  | { id: number; ok: unknown }
  | { id: number; error: string }
  | { rec: string; frames: number; peaks: Uint8Array }
  | { rec: string; piece: number; frames: number }
  | { rec: string; error: string }
  | { rec: string; done: number };

export interface RecordingEvents {
  progress(frames: number, peaks: Uint8Array): void;
  error(message: string): void;
  /** Recording in pieces: number `n` is whole on disk, as <take>.<n>. */
  piece?(n: number, frames: number): void;
}

export class TakeFiles {
  private w: Worker;
  private n = 0;
  private waiting = new Map<number, { ok: (v: never) => void; no: (e: Error) => void }>();
  private rec = new Map<string, RecordingEvents & { done: (frames: number) => void }>();
  /** Where the audio is kept: the browser's file system, or its database. */
  readonly ready: Promise<'opfs' | 'idb'>;

  /** `folder`: one for the recorder's takes, one for Noodle's sessions (each looks after its own files). */
  constructor(user: number, folder = 'takes') {
    this.w = new TakeWorker({ name: folder });
    this.w.onmessage = ({ data: m }: MessageEvent<FromWorker>) => {
      if ('rec' in m) {
        const r = this.rec.get(m.rec);
        if ('error' in m) r?.error(m.error);
        else if ('done' in m) {
          this.rec.delete(m.rec);
          r?.done(m.done);
        } else if ('piece' in m) r?.piece?.(m.piece, m.frames);
        else r?.progress(m.frames, m.peaks);
        return;
      }
      const p = this.waiting.get(m.id);
      this.waiting.delete(m.id);
      if ('error' in m) p?.no(new Error(m.error));
      else p?.ok(m.ok as never);
    };
    this.w.onerror = (e) => {
      for (const p of this.waiting.values()) p.no(new Error(e.message || 'The audio storage stopped working'));
      this.waiting.clear();
    };
    this.ready = this.ask({ type: 'open', folder, user });
  }

  private ask<T>(m: ToWorker, transfer: Transferable[] = []): Promise<T> {
    const id = ++this.n;
    return new Promise<T>((ok, no) => {
      this.waiting.set(id, { ok, no });
      this.w.postMessage({ ...m, id }, transfer);
    });
  }

  /** Opens a file for a recording. Give `port` to the recorder's worklet; `done` when its last sample is on disk. */
  async record(take: string, channels: number, rate: number, on: RecordingEvents, roll?: number): Promise<{ port: MessagePort; done: Promise<number> }> {
    const ch = new MessageChannel();
    let done!: (n: number) => void;
    const end = new Promise<number>((r) => (done = r));
    this.rec.set(take, { ...on, done });
    try {
      await this.ask({ type: 'record', take, channels, rate, port: ch.port1, roll }, [ch.port1]);
    } catch (e) {
      this.rec.delete(take);
      throw e;
    }
    return { port: ch.port2, done: end };
  }

  /** Recording in pieces: ends the one being written (its `piece` follows). */
  cut = (take: string) => this.ask<void>({ type: 'cut', take });
  /** A recording's samples as captured, by channel. */
  pcm = (take: string, channels: number) => this.ask<Float32Array<ArrayBuffer>[]>({ type: 'pcm', take, channels });
  encode = (take: string, channels: number, rate: number) => this.ask<EncodedTake>({ type: 'encode', take, channels, rate });
  /** Encodes a mixdown straight into the store, ready to send. */
  store = (name: string, chans: Float32Array[], rate: number, as: 'flac' | 'mp3', kbps = 192, bits: 16 | 24 = 24) => this.ask<EncodedTake>({ type: 'store', name, chans, rate, as, kbps, bits });
  /** A finished song in each format, one after another (MP3 320, FLAC 24-bit, WAV 16-bit). `chans` are handed over, not copied. */
  finish = (chans: Float32Array<ArrayBuffer>[], rate: number, files: { name: string; as: 'flac' | 'mp3' | 'wav' }[]) =>
    this.ask<void>({ type: 'finish', chans, rate, files }, chans.map((c) => c.buffer));
  mp3 = (chans: Float32Array[], rate: number, kbps: number) => this.ask<Blob>({ type: 'mp3', chans, rate, kbps });
  put = (name: string, blob: Blob) => this.ask<void>({ type: 'put', name, blob });
  get = (name: string) => this.ask<Blob | null>({ type: 'get', name });
  /** Bytes of the file (0: not there). */
  size = (name: string) => this.ask<number>({ type: 'size', name });
  del = (name: string) => this.ask<void>({ type: 'del', name });
  list = () => this.ask<string[]>({ type: 'list' });
  wipe = () => this.ask<void>({ type: 'wipe' });
  close() {
    this.w.terminate();
  }
}
