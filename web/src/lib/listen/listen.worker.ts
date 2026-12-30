// The Listen worker: pitch tracking, the note model (TensorFlow.js, loaded
// the first time chords are heard), tempo. Off the page's thread, so the
// page never stalls while it listens.

import { createHandler, type Envelope, type ModelFiles, type Reply } from './protocol';
import type { PolyEngine } from './analyze';

let engine: Promise<PolyEngine & { ms: number }> | null = null;

function loadPoly(files: ModelFiles, backend?: 'webgl' | 'wasm' | 'cpu') {
  engine ??= (async () => {
    const poly = await import('./poly');
    const { backend: b, ms } = await poly.loadPolyModel(files, backend);
    return { backend: b, ms, infer: poly.inferPoly };
  })().catch((e) => {
    engine = null;
    throw e;
  });
  return engine;
}

const handle = createHandler(loadPoly);
const post = (r: Reply, transfer?: Transferable[]) => (self as unknown as Worker).postMessage(r, transfer ?? []);

self.onmessage = (e: MessageEvent<Envelope>) => void handle(e.data, post);
