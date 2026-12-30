// The recorder's side of the server's API (takes.go). Kept out of lib/api.ts
// so it loads with the studio.

import { ApiError, GATEWAY, hooks, NetworkError, req } from '../../api';
import type { Take, TakeUpload } from '../types';
import { Refused, type TakesApi } from './sync';

async function refused<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (e) {
    if (e instanceof ApiError) throw new Refused(e.message, e.status);
    throw e;
  }
}

/** Server calls as TakeSync wants them: a refusal is a Refused, anything else means try later. */
export const takesApi: TakesApi = {
  begin: (draft, p) => refused(req<TakeUpload>('POST', `/api/drafts/${draft}/takes`, p, { timeout: 60_000 })),
  async append(id, offset, chunk) {
    let res: Response;
    try {
      res = await fetch(`/api/takes/uploads/${id}?offset=${offset}`, {
        method: 'PUT',
        headers: { 'X-Requested-With': 'fetch', 'Content-Type': 'application/octet-stream' },
        body: chunk,
        signal: AbortSignal.timeout(5 * 60_000),
      });
    } catch {
      hooks.reachable(false);
      throw new NetworkError();
    }
    if (GATEWAY.includes(res.status)) throw new NetworkError();
    hooks.reachable(true);
    if (res.status === 401) {
      hooks.unauthorized();
      throw new NetworkError('Signed out');
    }
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Refused(j.error ?? res.statusText, res.status, j.offset);
    return j as TakeUpload;
  },
  async audio(url) {
    let res: Response;
    try {
      res = await fetch(url, { headers: { 'X-Requested-With': 'fetch' } });
      if (GATEWAY.includes(res.status)) throw new NetworkError();
      if (!res.ok) throw new Refused("The recording couldn't be fetched", res.status);
      return await res.blob();
    } catch (e) {
      if (e instanceof Refused) throw e;
      throw new NetworkError("Can't fetch the recording: no connection");
    }
  },
};

export async function fetchPeaks(id: number): Promise<Uint8Array> {
  const res = await fetch(`/api/takes/${id}/peaks`, { headers: { 'X-Requested-With': 'fetch' } });
  if (!res.ok) throw new Error('no waveform');
  return new Uint8Array(await res.arrayBuffer());
}

export const takeFromClip = (draft: number, clip: number, uid: string) => req<Take>('POST', `/api/drafts/${draft}/takes/clip`, { clip_id: clip, uid }, { timeout: 60_000 });
export const renameTake = (id: number, name: string) => req<Take>('PATCH', `/api/takes/${id}`, { name });
export const trashTake = (id: number, forever = false) => req<void>('DELETE', `/api/takes/${id}${forever ? '?forever=1' : ''}`);
export const restoreTake = (id: number) => req<Take>('POST', `/api/takes/${id}/restore`);
