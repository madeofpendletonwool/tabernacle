// The page's side of sound.worker.ts, for a job at a time.

import type { SoundAnswers, SoundJob } from './sound.worker';
import SoundWorker from './sound.worker.ts?worker';

/** Stopped by the person: not an error to show. */
export class Cancelled extends Error {
  constructor() {
    super('Stopped');
  }
}

export class Listener {
  private w: Worker | null = null;
  private n = 0;
  private waiting = new Map<number, { ok: (v: never) => void; no: (e: Error) => void }>();

  /** `chans` are handed over: they're empty here afterwards. */
  ask<K extends SoundJob['type']>(job: Extract<SoundJob, { type: K }>): Promise<SoundAnswers[K]> {
    if (!this.w) {
      this.w = new SoundWorker({ name: 'sound' });
      this.w.onmessage = ({ data }: MessageEvent<{ id: number; ok?: unknown; error?: string }>) => {
        const p = this.waiting.get(data.id);
        this.waiting.delete(data.id);
        if (data.error !== undefined) p?.no(new Error(data.error));
        else p?.ok(data.ok as never);
      };
      this.w.onerror = (e) => this.fail(new Error(e.message || 'Listening to the audio failed'));
    }
    const id = ++this.n;
    return new Promise((ok, no) => {
      this.waiting.set(id, { ok, no });
      this.w!.postMessage({ ...job, id }, [...new Set(job.chans.map((c) => c.buffer))] as Transferable[]);
    });
  }

  private fail(e: Error) {
    for (const p of this.waiting.values()) p.no(e);
    this.waiting.clear();
  }

  /** Ends it, whatever it was doing. */
  close() {
    this.w?.terminate();
    this.w = null;
    this.fail(new Cancelled());
  }
}
