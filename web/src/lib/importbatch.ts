// The receiving end of an artist import: the /import-batch window that the
// bookmarklet opens from a UG tab page. They talk over postMessage:
//
//   UG tab                                   this window
//   ug:hello {ug_ids}          (every 0.5 s) → tabernacle:wait {reason}   not signed in / offline / loading
//                                            → tabernacle:ready {version, known}
//   ug:batch-start {artist, total, plan}     → tabernacle:ack {batch_id, seq}
//   ug:batch-chunk {seq, items}              → tabernacle:ack   (once stored on the server)
//   ug:batch-end {failed, remaining, …}      → tabernacle:ack
//
// Anything we couldn't store gets tabernacle:nack {retry, error} instead, so
// the sender doesn't sit out its timeout. The sender resends when an ack goes
// missing, so each (batch_id, seq) is handled once and later copies just get
// the same answer. Messages from anywhere but Ultimate Guitar are ignored.

import type { ImportPayload } from './bookmarklet';

export type Readiness = 'ready' | 'signin' | 'offline' | 'loading';

export interface UGArtistInfo {
  ug_artist_id: number;
  name: string;
  url?: string;
  image?: string | null;
  [k: string]: unknown;
}

export interface BatchRef {
  ug_id: number;
  url?: string;
  song?: string;
  type?: string;
  error?: string;
}

export interface BatchBody {
  batch_id: string;
  artist?: UGArtistInfo;
  pending?: BatchRef[];
  items?: ImportPayload[];
  failed?: BatchRef[];
}

export interface BatchItemResult {
  ug_id: number;
  id?: number;
  updated?: boolean;
  error?: string;
}

export interface BatchServer {
  known(ugIds: number[]): Promise<number[]>;
  batch(body: BatchBody): Promise<{ artist_id: number | null; results: BatchItemResult[] }>;
}

export interface Recent {
  id: number;
  title: string;
  type: string;
  updated: boolean;
}

/** What the window shows. Kept as a plain object so the app can make it reactive. */
export interface BatchState {
  /** A UG tab has said hello. */
  connected: boolean;
  batchId: string;
  artist: UGArtistInfo | null;
  artistId: number | null;
  total: number;
  /** Tabs that arrived (stored or not). */
  received: number;
  created: number;
  updated: number;
  recent: Recent[];
  failed: BatchRef[];
  /** Planned tabs that were never sent (cancelled or stopped). */
  remaining: BatchRef[];
  ended: boolean;
  cancelled: boolean;
  /** The last thing that went wrong talking to the server. */
  error: string;
}

export function emptyState(): BatchState {
  return {
    connected: false,
    batchId: '',
    artist: null,
    artistId: null,
    total: 0,
    received: 0,
    created: 0,
    updated: 0,
    recent: [],
    failed: [],
    remaining: [],
    ended: false,
    cancelled: false,
    error: '',
  };
}

type Reply = Record<string, unknown>;

export interface IncomingMessage {
  origin: string;
  data: unknown;
  source: { postMessage(msg: unknown, targetOrigin: string): void } | null;
}

const MAX_RECENT = 8;
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const str = (v: unknown, n = 300) => (typeof v === 'string' ? v.slice(0, n) : '');

function refs(list: unknown, error?: string): BatchRef[] {
  if (!Array.isArray(list)) return [];
  return list
    .filter((r) => r && typeof r === 'object')
    .map((r) => ({
      ug_id: num(r.ug_id ?? r.id),
      url: str(r.url, 2000),
      song: str(r.song),
      type: str(r.type, 60),
      error: error ?? str(r.error),
    }))
    .filter((r) => r.ug_id > 0 || r.error);
}

export class Receiver {
  private handled = new Map<string, Promise<Reply>>();
  private known: Promise<number[]> | null = null;
  private knownFor = '';

  constructor(
    private server: BatchServer,
    private readiness: () => Readiness,
    private allowed: string[],
    readonly state: BatchState,
    /** Server errors worth a retry (network trouble) vs. not (bad data). */
    private retryable: (e: unknown) => boolean = () => true,
  ) {}

  handle = async (e: IncomingMessage): Promise<void> => {
    if (!this.allowed.includes(e.origin) || !e.source) return;
    const m = e.data as Record<string, unknown>;
    if (!m || typeof m !== 'object' || typeof m.type !== 'string') return;
    const source = e.source;
    const reply = (msg: Reply) => source.postMessage(msg, e.origin);

    if (m.type === 'ug:hello') {
      this.state.connected = true;
      const r = this.readiness();
      if (r !== 'ready') return reply({ type: 'tabernacle:wait', reason: r });
      // Which of these tabs are already in the library (looked up once).
      const ids = Array.isArray(m.ug_ids) ? m.ug_ids.filter((x): x is number => typeof x === 'number' && x > 0).slice(0, 10000) : [];
      const key = ids.join(',');
      if (!this.known || this.knownFor !== key) {
        this.knownFor = key;
        this.known = ids.length ? this.server.known(ids) : Promise.resolve([]);
        this.known.catch(() => (this.known = null));
      }
      let known: number[] = [];
      try {
        known = await this.known;
      } catch {
        // Not worth failing the import over.
      }
      return reply({ type: 'tabernacle:ready', version: 1, known });
    }

    if (m.type !== 'ug:batch-start' && m.type !== 'ug:batch-chunk' && m.type !== 'ug:batch-end') return;
    const batchId = str(m.batch_id, 100);
    const seq = m.seq;
    if (!batchId || typeof seq !== 'number') return;
    const key = batchId + ':' + seq;
    let p = this.handled.get(key);
    if (!p) {
      if (this.readiness() !== 'ready') {
        return reply({ type: 'tabernacle:nack', batch_id: batchId, seq, retry: true, error: 'Tabernacle is not ready (signed out or offline)' });
      }
      p = this.process(m, batchId, seq);
      this.handled.set(key, p);
    }
    const r = await p;
    // Not stored: forget it, so a resend tries again.
    if (r.type === 'tabernacle:nack') this.handled.delete(key);
    reply(r);
  };

  private async process(m: Record<string, unknown>, batchId: string, seq: number): Promise<Reply> {
    const s = this.state;
    const ack = { type: 'tabernacle:ack', batch_id: batchId, seq };
    try {
      if (m.type === 'ug:batch-start') {
        const artist = m.artist as UGArtistInfo;
        if (!artist || typeof artist !== 'object' || !artist.name) throw new BadMessage('no artist');
        if (s.batchId !== batchId) Object.assign(s, emptyState(), { connected: true });
        s.batchId = batchId;
        s.artist = artist;
        s.total = num(m.total);
        const res = await this.server.batch({ batch_id: batchId, artist, pending: refs(m.plan) });
        s.artistId = res.artist_id;
        s.error = '';
        return ack;
      }
      if (m.type === 'ug:batch-chunk') {
        const items = Array.isArray(m.items) ? (m.items as ImportPayload[]) : null;
        if (!items) throw new BadMessage('no items');
        if (s.batchId && s.batchId !== batchId) throw new BadMessage('unknown batch');
        const res = await this.server.batch({ batch_id: batchId, artist: s.artist ?? undefined, items });
        s.error = '';
        res.results.forEach((r, i) => {
          const it = items[i] ?? ({} as ImportPayload);
          s.received++;
          if (r.error) {
            s.failed.push({ ug_id: r.ug_id, url: it.source_url, song: it.title, type: it.type, error: r.error });
            return;
          }
          if (r.updated) s.updated++;
          else s.created++;
          s.recent.unshift({ id: r.id ?? 0, title: it.title ?? '', type: it.type ?? '', updated: !!r.updated });
        });
        s.recent.splice(MAX_RECENT);
        return { ...ack, stored: res.results.filter((r) => !r.error).length };
      }
      // batch-end
      const failed = refs(m.failed);
      const remaining = refs(m.remaining, m.cancelled ? 'Cancelled before it was fetched.' : 'The import stopped before this one was fetched.');
      await this.server.batch({ batch_id: batchId, artist: s.artist ?? undefined, failed: [...failed, ...remaining] });
      const seen = new Set(s.failed.map((f) => f.ug_id));
      s.failed.push(...failed.filter((f) => !f.ug_id || !seen.has(f.ug_id)));
      s.remaining = remaining;
      s.cancelled = !!m.cancelled;
      s.ended = true;
      s.error = '';
      return ack;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      s.error = msg;
      return { type: 'tabernacle:nack', batch_id: batchId, seq, retry: !(e instanceof BadMessage) && this.retryable(e), error: msg };
    }
  }
}

class BadMessage extends Error {}
