// The Listen worker's messages. Every request has an id; the worker sends
// progress (stage, 0..1) for it, then one reply with a result or an error.
// The handler runs in the worker; the tests call it directly.

import { analyze, type AnalyzeDeps, type PolyEngine } from './analyze';
import type { Analysis, AnalyzeRequest } from './types';

export interface ModelFiles {
  model: string;
  wasm: Record<string, string>;
}

export type ListenRequest = { type: 'analyze'; req: AnalyzeRequest; files: ModelFiles; backend?: 'webgl' | 'wasm' | 'cpu' } | { type: 'warm'; files: ModelFiles };

export type Envelope = ListenRequest & { id: number };
export type Reply =
  | { id: number; kind: 'progress'; stage: string; p: number }
  | { id: number; kind: 'done'; result: Analysis | { backend: string; ms: number } }
  | { id: number; kind: 'error'; error: string };

export interface Port {
  postMessage(m: unknown, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent) => void) | null;
}

/** The worker's side: what to do with a request, posting progress and the reply. */
export function createHandler(loadPoly: (files: ModelFiles, backend?: 'webgl' | 'wasm' | 'cpu') => Promise<PolyEngine & { ms: number }>) {
  return async (m: Envelope, post: (r: Reply, transfer?: Transferable[]) => void) => {
    try {
      if (m.type === 'warm') {
        const e = await loadPoly(m.files);
        post({ id: m.id, kind: 'done', result: { backend: e.backend, ms: e.ms } });
        return;
      }
      const deps: AnalyzeDeps = {
        poly: () => loadPoly(m.files, m.backend),
        progress: (stage, p) => post({ id: m.id, kind: 'progress', stage, p }),
      };
      const result = await analyze(m.req, deps);
      post({ id: m.id, kind: 'done', result }, [result.onsets.buffer, result.chroma.buffer] as Transferable[]);
    } catch (e) {
      post({ id: m.id, kind: 'error', error: (e as Error).message || String(e) });
    }
  };
}

/** The page's side: a promise per request, with progress. */
export class ListenClient {
  private seq = 0;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; progress?: (stage: string, p: number) => void }>();
  private port: Port;

  constructor(port: Port) {
    this.port = port;
    port.onmessage = (e) => {
      const r = e.data as Reply;
      const p = this.pending.get(r.id);
      if (!p) return;
      if (r.kind === 'progress') {
        p.progress?.(r.stage, r.p);
        return;
      }
      this.pending.delete(r.id);
      if (r.kind === 'done') p.resolve(r.result);
      else p.reject(new Error(r.error));
    };
  }

  analyze(req: AnalyzeRequest, files: ModelFiles, progress?: (stage: string, p: number) => void, backend?: 'webgl' | 'wasm' | 'cpu'): Promise<Analysis> {
    return this.send({ type: 'analyze', req, files, backend }, progress, [req.audio.buffer as ArrayBuffer]) as Promise<Analysis>;
  }

  warm(files: ModelFiles): Promise<{ backend: string; ms: number }> {
    return this.send({ type: 'warm', files }) as Promise<{ backend: string; ms: number }>;
  }

  private send(m: ListenRequest, progress?: (stage: string, p: number) => void, transfer: Transferable[] = []): Promise<unknown> {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, progress });
      this.port.postMessage({ ...m, id } as Envelope, transfer);
    });
  }

  /** Everything still waiting fails (the worker died). */
  fail(error: string) {
    for (const p of this.pending.values()) p.reject(new Error(error));
    this.pending.clear();
  }
}
