// The library as songs, not versions: every version of a song (the same UG
// song, or the same title by the same artist: the rule in artists.ts) is one
// row, with chips for the instruments it has. Searching, filtering and
// sorting work on those rows. Pure functions, so they're tested and work
// offline on the saved song list.

import type { Song } from './api';
import { groupVersions, normArtist } from './artists';
import { filterSongs, type SongQuery } from './offline/filter';
import { bestForPart, canonicalType, KIND_LABEL, partGroups, sortBest, typeKind, type Kind, type Part } from './parts';

export interface KindChip {
  kind: Kind;
  label: string;
  /** Versions of this kind (shown when more than one). */
  count: number;
}

export interface LibraryRow {
  key: string;
  /** The version the row stands for (its title, artist and badges), and what opens on a tap. */
  open: Song;
  /** Every version in the row, in the artist page's order. */
  versions: Song[];
  chips: KindChip[];
  favorite: boolean;
  /** Newest version added / last opened (ms), for sorting. */
  added: number;
  opened: number;
}

const time = (s: string | null | undefined) => (s ? Date.parse(s) || 0 : 0);
const fold = (s: string) => s.toLocaleLowerCase();
const cmp = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' });

const CHIP_ORDER: Kind[] = ['chords', 'tab', 'score', 'bass', 'ukulele', 'drums', 'lyrics', 'other'];

/** A type's short name for chips: Chords, Tab, Bass, Ukulele, Drums (anything else as written). */
export function typeLabel(type: string): string {
  const k = typeKind(type);
  // Score files by their own name: Guitar Pro, MusicXML, alphaTex.
  return k === 'other' || k === 'score' ? type || KIND_LABEL.other : KIND_LABEL[k];
}

/** A chip per instrument/type among the versions, in the library's order. */
export function kindChips(versions: Pick<Song, 'type'>[]): KindChip[] {
  const counts = new Map<Kind, number>();
  for (const v of versions) counts.set(typeKind(v.type), (counts.get(typeKind(v.type)) ?? 0) + 1);
  const chips: KindChip[] = [];
  for (const k of CHIP_ORDER) {
    if (!counts.has(k)) continue;
    // Odd types ("Video", "Pro") keep their own names.
    const label = k === 'other' || k === 'score' ? typeLabel(versions.find((v) => typeKind(v.type) === k)!.type) : KIND_LABEL[k];
    chips.push({ kind: k, label, count: counts.get(k)! });
  }
  return chips;
}

/** Versions together, artist by artist, then as artists.ts groups them. One list per song, singles included. */
export function groupLibrary(songs: Song[]): Song[][] {
  const byArtist = new Map<string, Song[]>();
  for (const s of songs) {
    const k = s.artist_id != null ? 'a' + s.artist_id : 'n' + normArtist(s.artist);
    const list = byArtist.get(k);
    if (list) list.push(s);
    else byArtist.set(k, [s]);
  }
  const out: Song[][] = [];
  for (const list of byArtist.values()) {
    if (list.length === 1) out.push(list);
    else for (const g of groupVersions(list)) out.push(g.versions);
  }
  return out;
}

/**
 * Rows for a scope (the "mine / shared / bands / all" part of a query): the
 * expensive step, worth keeping while the search and filters change.
 * `pref` is the person's instrument: a row opens that instrument's best
 * version when the song has one.
 */
export function libraryRows(all: Song[], scope: SongQuery['scope'], me: number, sharedIds: Set<number>, pref: Part | ''): LibraryRow[] {
  const scoped = filterSongs(all, { scope }, me, sharedIds);
  return groupLibrary(scoped).map((versions) => {
    const parts = partGroups(versions);
    const mine = (pref && parts.find((g) => g.part === pref)) || parts[0];
    const chips = kindChips(versions);
    let added = 0;
    let opened = 0;
    for (const v of versions) {
      added = Math.max(added, time(v.created_at));
      opened = Math.max(opened, time(v.last_opened_at));
    }
    const open = bestForPart(mine);
    return { key: 'g' + versions[0].id, open, versions, chips, favorite: versions.some((v) => v.favorite), added, opened };
  });
}

export interface RowQuery {
  q?: string;
  /** A type (either spelling): rows that have one, opening its best version. */
  type?: string;
  favorite?: boolean;
  sort?: string;
}

/** Search, filter and sort rows. A type filter makes each row open that type's best version. */
export function queryRows(rows: LibraryRow[], q: RowQuery): LibraryRow[] {
  const terms = fold(q.q ?? '').split(/\s+/).filter(Boolean);
  const type = q.type ? canonicalType(q.type) : '';
  const out: LibraryRow[] = [];
  for (const r of rows) {
    if (q.favorite && !r.favorite) continue;
    if (terms.length && !r.versions.some((v) => terms.every((t) => fold(v.title).includes(t) || fold(v.artist).includes(t)))) continue;
    if (type) {
      const ofType = r.versions.filter((v) => canonicalType(v.type) === type);
      if (!ofType.length) continue;
      out.push(ofType.includes(r.open) ? r : { ...r, open: sortBest(ofType)[0] });
    } else out.push(r);
  }
  switch (q.sort) {
    case 'title':
      return out.sort((a, b) => cmp(a.open.title, b.open.title) || cmp(a.open.artist, b.open.artist));
    case 'artist':
      return out.sort((a, b) => cmp(a.open.artist, b.open.artist) || cmp(a.open.title, b.open.title));
    case 'opened':
      return out.sort((a, b) => b.opened - a.opened);
    default:
      return out.sort((a, b) => b.added - a.added);
  }
}
