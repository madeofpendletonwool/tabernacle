// Loading a whole setlist's songs (with content and each viewer's own
// settings) for printing and PDF export.

import { fetchPublic, type EntryInput, type PublicItem, type PublicSong, type SetlistEntry } from './api';
import type { PlanSong } from './setbuilder';
import { formatGig } from './home';
import * as data from './offline/data.svelte';
import { isInstrument, type Instrument } from './chorddb';
import type { PdfSong } from './pdf';
import { prefs } from './settings.svelte';
import { isSimplifyLevel, type SimplifyLevel } from './simplify';
import { isViewMode, type ViewMode } from './views';

/** What the stage run sheet needs: the songs, how the set plays them, the target. */
export interface SetPlan {
  songs: PlanSong[];
  entries: (SetlistEntry | EntryInput)[];
  targetSec: number | null;
  gig: string;
}

export interface SetlistExport {
  name: string;
  songs: PdfSong[];
  plan?: SetPlan;
}

/** The entry for songs[i], when it lines up. */
function entryAt<T extends EntryInput>(entries: T[] | undefined, i: number, songId: number): T | undefined {
  const e = entries?.[i];
  return e && e.song_id === songId ? e : undefined;
}

export async function loadSetlistForExport(id: number): Promise<SetlistExport> {
  // From the saved copy when offline, so printing works at the gig too.
  const list = await data.latest(data.setlist.bind(null, id));
  const songs = await Promise.all((list.songs ?? []).map((s) => data.latest(data.song.bind(null, s.id))));
  // The set's key and capo for a song come first (see setbuilder.ts).
  const entries = (list.songs ?? []).map((s, i) => entryAt(list.entries, i, s.id) ?? { song_id: s.id, transpose: null, capo: null, notes: '', set_break: null });
  return {
    name: list.name,
    plan: {
      songs: songs.map((s, i) => ({ ...(list.songs?.[i] ?? s), ...s })),
      entries,
      targetSec: list.target_sec ?? null,
      gig: [list.gig_date ? formatGig(list.gig_date, new Date()) : '', list.venue ?? ''].filter(Boolean).join(' · '),
    },
    songs: songs.map((s, i) => ({
      song: s,
      transpose: entries[i].transpose ?? s.transpose,
      capo: entries[i].capo ?? s.my_capo ?? s.capo,
      instrument: s.instrument ?? prefs.instrument,
      notes: s.notes,
      simplify: s.simplify || prefs.simplify,
      view: s.view_mode || prefs.view,
    })),
  };
}

/** Public links keep transpose/capo/instrument in this browser (see PublicView). */
export function publicSettings(
  token: string,
  songId: number,
): { transpose?: number; capo?: number; speed?: number; instrument?: Instrument; simplify?: SimplifyLevel | ''; view?: ViewMode | '' } {
  try {
    return JSON.parse(localStorage.getItem(`sg.public.${token}.${songId}`) || '{}');
  } catch {
    return {};
  }
}

export async function loadPublicSetlistForExport(token: string): Promise<SetlistExport> {
  const item = await fetchPublic<PublicItem>(encodeURIComponent(token));
  const list: { name: string; songs: PublicSong[]; entries?: EntryInput[] } = item.setlist ?? {
    name: item.song?.title ?? 'Song',
    songs: item.song ? [item.song] : [],
  };
  const songs = await Promise.all(
    list.songs.map((s) => (s.content !== undefined ? Promise.resolve(s) : fetchPublic<PublicSong>(`${encodeURIComponent(token)}/songs/${s.id}`))),
  );
  return {
    name: list.name,
    plan: item.setlist
      ? {
          songs: list.songs.map((s) => ({ ...s, transpose: publicSettings(token, s.id).transpose ?? 0, my_capo: null })),
          entries: list.songs.map((s, i) => entryAt(list.entries, i, s.id) ?? { song_id: s.id, transpose: null, capo: null, notes: '', set_break: null }),
          targetSec: null,
          gig: '',
        }
      : undefined,
    songs: songs.map((s, i) => {
      const set = publicSettings(token, s.id);
      const e = entryAt(list.entries, i, s.id);
      return {
        song: s,
        transpose: e?.transpose ?? set.transpose ?? 0,
        capo: e?.capo ?? set.capo ?? s.capo,
        instrument: isInstrument(set.instrument) ? set.instrument : prefs.instrument,
        simplify: isSimplifyLevel(set.simplify) ? set.simplify : prefs.simplify,
        view: isViewMode(set.view) ? set.view : prefs.view,
      };
    }),
  };
}
