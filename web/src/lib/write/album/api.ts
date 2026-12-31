// The server's side of albums and sound templates (albums.go).

import { ApiError, req, write } from '../../api';
import type { Draft, Stage } from '../types';
import type { Album, AlbumPatch, SoundSetup, SoundTemplate, TrackPatch } from './types';

/** Every change to an album answers with it as it is now, every change to a template with all of them. */
export const albumApi = {
  list: () => req<Album[]>('GET', '/api/albums'),
  create: (p: AlbumPatch) => req<Album>('POST', '/api/albums', p),
  patch: (id: number, p: AlbumPatch) => req<Album>('PATCH', `/api/albums/${id}`, p),
  remove: (id: number) => req<void>('DELETE', `/api/albums/${id}`),
  order: (id: number, tracks: number[]) => req<Album>('PUT', `/api/albums/${id}/order`, { tracks }),
  addTrack: (id: number, p: TrackPatch) => req<Album>('POST', `/api/albums/${id}/tracks`, p),
  patchTrack: (id: number, tid: number, p: TrackPatch) => req<Album>('PATCH', `/api/albums/${id}/tracks/${tid}`, p),
  dropTrack: (id: number, tid: number) => req<Album>('DELETE', `/api/albums/${id}/tracks/${tid}`),
  start: (id: number, tid: number) => req<Album>('POST', `/api/albums/${id}/tracks/${tid}/start`),
  get: (id: number) => req<Album>('GET', `/api/albums/${id}`),
  setCover: (id: number, body: Blob) => req<Album>('PUT', `/api/albums/${id}/cover`, undefined, { raw: { body, type: body.type || 'application/octet-stream' }, timeout: 60_000 }),
  dropCover: (id: number) => req<Album>('DELETE', `/api/albums/${id}/cover`),

  templates: () => req<SoundTemplate[]>('GET', '/api/templates'),
  newTemplate: (name: string, setup: SoundSetup) => req<SoundTemplate[]>('POST', '/api/templates', { name, setup }),
  patchTemplate: (id: number, p: { name?: string; setup?: SoundSetup }) => req<SoundTemplate[]>('PATCH', `/api/templates/${id}`, p),
  dropTemplate: (id: number) => req<SoundTemplate[]>('DELETE', `/api/templates/${id}`),
};

/** Sets a song's stage from outside the editor: a save like the editor's, on the latest revision. */
export async function setStage(song: number, stage: Stage): Promise<void> {
  let rev = (await write.getDraft(song)).rev;
  for (let n = 0; ; n++) {
    try {
      await write.saveDraft(song, { base_rev: rev, stage });
      return;
    } catch (e) {
      const now = e instanceof ApiError && e.status === 409 ? (e.data as { draft?: Draft } | null)?.draft : undefined;
      if (!now || n > 3) throw e;
      rev = now.rev;
    }
  }
}
