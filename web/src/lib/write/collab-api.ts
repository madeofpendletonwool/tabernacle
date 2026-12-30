// Writing together: the server's side of it (collab.go). Out of lib/api.ts
// so it loads with the editor.

import { req } from '../api';
import type { CommentInput, DraftCollab, DraftLive } from './types';

/** Every change answers with everything around the draft as it is now. */
export const collabApi = {
  live: (id: number) => req<DraftLive>('GET', `/api/drafts/${id}/live`),
  all: (id: number) => req<DraftCollab>('GET', `/api/drafts/${id}/collab`),
  seen: (id: number, n: number, rev: number) => req<void>('POST', `/api/drafts/${id}/seen`, { n, rev }),
  comment: (id: number, c: CommentInput) => req<DraftCollab>('POST', `/api/drafts/${id}/comments`, c),
  patchComment: (cid: number, c: CommentInput) => req<DraftCollab>('PATCH', `/api/draft-comments/${cid}`, c),
  deleteComment: (cid: number) => req<DraftCollab>('DELETE', `/api/draft-comments/${cid}`),
  answerPart: (pid: number, status: 'new' | 'added' | 'declined', reply = '') => req<DraftCollab>('PATCH', `/api/draft-parts/${pid}`, { status, reply }),
  withdrawPart: (pid: number) => req<DraftCollab>('DELETE', `/api/draft-parts/${pid}`),
  /** Not here any more (sent even as the page goes). */
  leave: (id: number) => void fetch(`/api/drafts/${id}/live`, { method: 'DELETE', headers: { 'X-Requested-With': 'fetch' }, keepalive: true }).catch(() => {}),
};
