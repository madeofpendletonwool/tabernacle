// The person's albums and sound templates, as last seen: shown from this
// device at once (and offline, for reading), then from the server. Changing
// one needs a connection, like setlists; a song on one is a draft, and
// drafts are written offline as ever.

import { isNetworkError } from '../../api';
import { auth } from '../../auth.svelte';
import { openKV } from '../drafts.svelte';
import { albumApi } from './api';
import type { Album, SoundTemplate } from './types';

class AlbumBook {
  list = $state.raw<Album[] | null>(null);
  templates = $state.raw<SoundTemplate[] | null>(null);
  private user = 0;

  /** Someone else signed in: not theirs. */
  private check() {
    const uid = auth.user?.id ?? 0;
    if (uid === this.user) return;
    this.user = uid;
    this.list = this.templates = null;
  }

  private async read<T>(key: 'albums' | 'templates', get: () => Promise<T>, show: (v: T) => void) {
    this.check();
    const uid = this.user;
    const kv = await openKV();
    const kept = await kv?.get<T>(key);
    if (kept && uid === this.user) show(kept);
    try {
      const v = await get();
      if (uid !== this.user) return;
      show(v);
      await kv?.put(key, v);
    } catch (e) {
      if (!(kept && isNetworkError(e))) throw e;
    }
  }

  load = () => this.read('albums', albumApi.list, (v) => (this.list = v));
  loadTemplates = () => this.read('templates', albumApi.templates, (v) => (this.templates = v));

  get = (id: number) => this.list?.find((a) => a.id === id);
  /** Albums a song is on, the current one first. */
  with = (song: number) => (this.list ?? []).filter((a) => a.tracks.some((t) => t.song?.id === song));

  /** An album as the server has it now. */
  put(a: Album) {
    const l = this.list ?? [];
    this.list = l.some((x) => x.id === a.id) ? l.map((x) => (x.id === a.id ? a : x)) : [a, ...l];
    void this.keep('albums', this.list);
  }
  drop(id: number) {
    this.list = (this.list ?? []).filter((a) => a.id !== id);
    void this.keep('albums', this.list);
  }
  putTemplates(l: SoundTemplate[]) {
    this.templates = l;
    void this.keep('templates', l);
  }
  private keep = async (key: string, v: unknown) => (await openKV())?.put(key, $state.snapshot(v));
}

export const albums = new AlbumBook();
