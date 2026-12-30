// The search palette's state (open, query), and running a search: on the
// server when it can be reached, else over the songs saved on this device.

import { api, isNetworkError } from './api';
import { auth } from './auth.svelte';
import { canReachServer, net, savedSongs } from './offline/data.svelte';
import { buildOfflineIndex, searchOffline, type OfflineIndex, type SearchResult } from './search';

export const palette = $state({
  open: false,
  /** The query it opens with. */
  q: '',
  /** Bumped on each open, so an open palette takes a new query. */
  n: 0,
});

/** Opens the search palette (with a query, from the library or an artist page). */
export function openSearch(q = '') {
  palette.q = q;
  palette.n++;
  palette.open = true;
}

export function closeSearch() {
  palette.open = false;
}

export interface RunOptions {
  limit?: number;
  scope?: string;
  artistId?: number;
}

let index: { user: number; rev: number; idx: OfflineIndex } | null = null;
let building: Promise<OfflineIndex> | null = null;

/** The offline index, rebuilt when the saved copy changes. */
async function offlineIndex(): Promise<OfflineIndex> {
  const user = auth.user?.id ?? 0;
  if (index && index.user === user && index.rev === net.revision) return index.idx;
  if (!building) {
    const rev = net.revision;
    building = savedSongs()
      .then((songs) => {
        const idx = buildOfflineIndex(songs);
        index = { user, rev, idx };
        return idx;
      })
      .finally(() => (building = null));
  }
  return building;
}

export async function searchSaved(q: string, o: RunOptions = {}): Promise<SearchResult> {
  const idx = await offlineIndex();
  return searchOffline(idx, q, { me: auth.user?.id ?? 0, limit: o.limit, artistId: o.artistId });
}

/** Searches on the server, or (offline, or when it can't be reached) on this device. */
export async function runSearch(q: string, o: RunOptions = {}): Promise<SearchResult> {
  if (canReachServer()) {
    try {
      return await api.search(q, o);
    } catch (e) {
      if (!isNetworkError(e)) throw e;
    }
  }
  return searchSaved(q, o);
}
