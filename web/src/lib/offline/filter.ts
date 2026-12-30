// The library's search, filters and sorting, done on the saved song list
// so they work the same offline. Mirrors Store.ListSongs on the server.

import type { Song } from '../api';
import { canonicalType } from '../parts';

export interface SongQuery {
  q?: string;
  type?: string;
  favorite?: boolean;
  sort?: string;
  /** groups: seen through a band (not my own). */
  scope?: 'mine' | 'shared' | 'groups' | 'friends' | 'all';
}

const fold = (s: string) => s.toLocaleLowerCase();
const cmp = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' });
const time = (s: string | null) => (s ? Date.parse(s) || 0 : 0);

/**
 * @param me       the signed-in user's id
 * @param sharedIds songs shared with me directly (the "Shared with me" scope)
 */
export function filterSongs(all: Song[], q: SongQuery, me: number, sharedIds: Set<number>): Song[] {
  const terms = fold(q.q ?? '').split(/\s+/).filter(Boolean);
  const out = all.filter((s) => {
    if (q.scope === 'shared') {
      if (!sharedIds.has(s.id)) return false;
    } else if (q.scope === 'groups') {
      if (s.owner_id === me || !s.via_groups?.length) return false;
    } else if (q.scope === 'friends') {
      if (s.owner_id === me || !s.via_friend) return false;
    } else if (q.scope !== 'all' && s.owner_id !== me) return false;
    // "Tab" and "Tabs", "Bass" and "Bass Tabs"…: one type either way.
    if (q.type && canonicalType(s.type) !== canonicalType(q.type)) return false;
    if (q.favorite && !s.favorite) return false;
    return terms.every((t) => fold(s.title).includes(t) || fold(s.artist).includes(t));
  });
  switch (q.sort) {
    case 'title':
      return out.sort((a, b) => cmp(a.title, b.title) || cmp(a.artist, b.artist));
    case 'artist':
      return out.sort((a, b) => cmp(a.artist, b.artist) || cmp(a.title, b.title));
    case 'opened':
      return out.sort((a, b) => time(b.last_opened_at) - time(a.last_opened_at));
    default:
      return out.sort((a, b) => time(b.created_at) - time(a.created_at));
  }
}
