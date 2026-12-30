// The page's handle on the Listen worker: started the first time Listen is
// used, then kept for the session. The note model (~900 KB) and the
// TensorFlow.js engine load in the worker only when chords need hearing;
// the service worker keeps them after the first time, so it works offline.

import wasmPlain from '@tensorflow/tfjs-backend-wasm/dist/tfjs-backend-wasm.wasm?url';
import wasmSimd from '@tensorflow/tfjs-backend-wasm/dist/tfjs-backend-wasm-simd.wasm?url';
import { ListenClient, type ModelFiles, type Port } from './protocol';
import type { Analysis, AnalyzeRequest } from './types';

/** The model's files, served from our own origin (vite.config.ts puts them there). */
export const MODEL_URL = '/listen/basic-pitch/model.json';

export const FILES: ModelFiles = {
  model: MODEL_URL,
  wasm: { 'tfjs-backend-wasm.wasm': wasmPlain, 'tfjs-backend-wasm-simd.wasm': wasmSimd },
};

export const listenService = $state({
  busy: false,
  stage: '',
  progress: 0,
  backend: '',
  error: '',
});

let client: ListenClient | null = null;
let worker: Worker | null = null;

function start(): ListenClient {
  if (client) return client;
  worker = new Worker(new URL('./listen.worker.ts', import.meta.url), { type: 'module', name: 'listen' });
  const c = new ListenClient(worker as unknown as Port);
  worker.onerror = (e) => {
    c.fail(e.message || 'Listen stopped');
    listenService.error = e.message || 'Listen stopped.';
    worker?.terminate();
    worker = null;
    client = null;
  };
  client = c;
  return c;
}

/** Hears a clip (mono, 22,050 Hz). The samples are handed to the worker (the array is emptied). */
export async function listenTo(req: AnalyzeRequest, backend?: 'webgl' | 'wasm' | 'cpu'): Promise<Analysis> {
  const c = start();
  listenService.busy = true;
  listenService.error = '';
  listenService.stage = 'Listening';
  listenService.progress = 0;
  try {
    const r = await c.analyze(
      req,
      FILES,
      (stage, p) => {
        listenService.stage = stage;
        listenService.progress = p;
      },
      backend,
    );
    if (r.backend) listenService.backend = r.backend;
    return r;
  } catch (e) {
    listenService.error = navigator.onLine ? (e as Error).message : 'The note model needs a connection the first time.';
    throw e;
  } finally {
    listenService.busy = false;
  }
}

/** Starts loading the note model ahead of need. */
export function warmListen() {
  start()
    .warm(FILES)
    .then((r) => (listenService.backend = r.backend))
    .catch(() => {});
}
