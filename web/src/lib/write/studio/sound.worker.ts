// Listening to audio and mastering it, off the page. The samples are handed
// over, not copied: whoever asks lets go of them (and gets them back only
// from the jobs that make audio).

import { type Heard, type MasterResult } from '../album/types';
import { edge, hear, makeMaster, type Recipe } from '../album/master';
import { fromDb, limit, loudnessOf } from './loudness';
import { clipping, type Clipping, type Sound, soundOf } from './sound';

export type SoundJob =
  | { type: 'sound'; chans: Float32Array[]; rate: number }
  | { type: 'clipping'; chans: Float32Array[]; rate: number; spans: [number, number][] }
  | { type: 'master-bus'; chans: Float32Array[]; rate: number; gain: number; limiter: boolean }
  | { type: 'hear'; chans: Float32Array[]; rate: number }
  | { type: 'master'; chans: Float32Array[]; rate: number; recipe: Recipe }
  | { type: 'edge'; chans: Float32Array[]; rate: number; low: number; high: number; gain: number };

export interface SoundAnswers {
  sound: Sound;
  /** One for each span. */
  clipping: Clipping[];
  'master-bus': { chans: Float32Array<ArrayBuffer>[]; lufs: number };
  hear: Heard;
  edge: { chans: Float32Array<ArrayBuffer>[] };
  master: { chans: Float32Array<ArrayBuffer>[]; result: Omit<MasterResult, 'key' | 'at'> };
}

function run(j: SoundJob): [unknown, Transferable[]?] {
  const { chans, rate } = j;
  const back = chans as Float32Array<ArrayBuffer>[];
  switch (j.type) {
    case 'sound':
      return [soundOf(chans, rate)];
    case 'clipping':
      return [j.spans.map(([a, b]) => clipping(chans, rate, Math.max(0, Math.floor(a * rate)), Math.min(chans[0].length, Math.ceil(b * rate))))];
    case 'master-bus': {
      const g = fromDb(j.gain);
      for (const c of chans) for (let i = 0; i < c.length; i++) c[i] *= g;
      if (j.limiter) limit(chans, rate, fromDb(-1));
      return [{ chans: back, lufs: loudnessOf(chans, rate) }, back.map((c) => c.buffer)];
    }
    case 'hear':
      return [hear(chans, rate)];
    case 'edge':
      edge(chans, rate, j);
      return [{ chans: back }, back.map((c) => c.buffer)];
    case 'master': {
      const result = makeMaster(chans, rate, j.recipe);
      return [{ chans: back, result }, back.map((c) => c.buffer)];
    }
  }
}

self.onmessage = ({ data }: MessageEvent<SoundJob & { id: number }>) => {
  try {
    const [ok, transfer] = run(data);
    (self as unknown as Worker).postMessage({ id: data.id, ok }, transfer ?? []);
  } catch (e) {
    (self as unknown as Worker).postMessage({ id: data.id, error: (e as Error).message });
  }
};
