// The page's handle on the lyric worker: started the first time lyric
// tools are used, then kept for the session. The data files load lazily
// (not precached: the service worker keeps them after the first time).

import dictUrl from './data/cmudict.bin?url';
import relatedUrl from './data/related.bin?url';
import { LyricClient, type LyricRequest, type Port, type Results } from './protocol';

export const lyricService = $state({
  status: 'idle' as 'idle' | 'loading' | 'ready' | 'error',
  error: '',
  words: 0,
  /** From asking to answering the first time: fetch, unzip, decode. */
  loadMs: 0,
});

let client: LyricClient | null = null;
let ready: Promise<LyricClient> | null = null;

function start(): Promise<LyricClient> {
  const t0 = performance.now();
  const worker = new Worker(new URL('./lyric.worker.ts', import.meta.url), { type: 'module', name: 'lyrics' });
  const c = new LyricClient(worker as unknown as Port);
  worker.onerror = (e) => {
    c.fail(e.message || 'the lyric tools stopped');
    lyricService.status = 'error';
    lyricService.error = e.message || 'The lyric tools stopped.';
    ready = null;
    client = null;
  };
  lyricService.status = 'loading';
  return c.call({ type: 'init', dict: dictUrl, related: relatedUrl }).then(
    (r) => {
      lyricService.status = 'ready';
      lyricService.words = r.words;
      lyricService.loadMs = Math.round(performance.now() - t0);
      client = c;
      return c;
    },
    (e: Error) => {
      lyricService.status = 'error';
      lyricService.error = navigator.onLine ? e.message : 'The word list needs a connection the first time.';
      worker.terminate();
      ready = null;
      throw e;
    },
  );
}

/** Asks the worker (starting it if need be). */
export async function lyrics<T extends LyricRequest['type']>(req: Extract<LyricRequest, { type: T }>): Promise<Results[T]> {
  ready ??= start();
  const c = client ?? (await ready);
  return c.call(req);
}

/** Starts loading ahead of need (e.g. when lyric tools are switched on). */
export function warmLyrics() {
  ready ??= start();
  ready.catch(() => {});
}
