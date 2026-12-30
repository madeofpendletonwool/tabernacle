// Artists and the versions of their songs. groupVersions mirrors the
// server's (artists.go), so the offline copy groups songs the same way.

import type { Song } from './api';
import { canonicalType, partOf, PARTS, type Part } from './parts';

export interface Artist {
  id: number;
  ug_artist_id: number | null;
  name: string;
  slug: string;
  ug_url: string;
  /** Our cached picture, or '' when there is none. */
  image_url: string;
  image_source: '' | 'wikipedia' | 'ug';
  links: string[];
  discogs_id: number | null;
  country: string;
  followers: number | null;
  musicbrainz_id: string;
  wikipedia_url: string;
  bio: string;
  genres: string[];
  /** MusicBrainz type: Person, Group, Orchestra… */
  kind: string;
  area: string;
  life_begin: string;
  life_end: string;
  enriched_at: string | null;
  created_at: string;
  updated_at: string;
  song_count: number;
  version_count: number;
}

export interface SongGroup {
  key: string;
  title: string;
  ug_song_id: number | null;
  versions: Song[];
}

export interface ImportFailure {
  ug_id: number;
  url: string;
  song: string;
  type: string;
  error: string;
  created_at: string;
}

export interface ArtistDetail extends Artist {
  groups: SongGroup[];
  failures: ImportFailure[];
  /** Songs matching the page's query (all without one); groups may be a page of them. */
  groups_total?: number;
}

/** A song title folded for matching versions: case, punctuation and anything in brackets don't count. */
export function normTitle(t: string): string {
  const s = t.toLowerCase().replace(/\([^)]*\)|\[[^\]]*\]/g, ' ');
  const words = s.match(/[\p{L}\p{N}]+/gu);
  return words ? words.join(' ') : s.trim();
}

const FILLER = new Set(['a', 'an', 'and', 'n', 'the', 'of']);
/**
 * A looser fold, only for telling whether two entries are versions of the same
 * song: apostrophes vanish ("There's" = "Theres"), filler words don't count
 * ("An" = "And", a leading "The") and spacing is ignored. Mirrors versionKey
 * in artists.go.
 */
export function versionKey(t: string): string {
  const n = normTitle(t.replace(/['\u2019`]/g, ''));
  const k = n.split(' ').filter((w) => w && !FILLER.has(w)).join('');
  return k || n.replace(/ /g, '');
}

/** Folded artist name, for matching songs that aren't linked to the same artist row. */
export const normArtist = (a: string) => a.trim().toLowerCase();

// The song page's instrument order: guitar (chords, tab), bass, ukulele, drums.
const TYPE_RANK: Record<string, number> = { Chords: 0, Tabs: 1, 'Bass Tabs': 2, 'Ukulele Chords': 3, 'Drum Tabs': 4 };
/** Either spelling ("Tab" or "Tabs", "Bass" or "Bass Tabs"…) ranks the same. */
const rank = (t: string) => TYPE_RANK[canonicalType(t)] ?? 5;

/**
 * Versions of the same song together: those sharing a UG song id or a
 * versionKey (UG sometimes files one song under two ids, often with a typo in
 * one title), merged transitively. Pass one artist's songs.
 */
export function groupVersions(songs: Song[]): SongGroup[] {
  const parent = songs.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  const first = new Map<string, number>();
  const link = (key: string, i: number) => {
    const j = first.get(key);
    if (j === undefined) first.set(key, i);
    else {
      const a = find(i), b = find(j);
      if (a !== b) parent[a] = b;
    }
  };
  songs.forEach((s, i) => {
    if (s.ug_song_id) link('u' + s.ug_song_id, i);
    link('k' + versionKey(s.title), i);
  });
  const groups: SongGroup[] = [];
  const byRoot = new Map<number, SongGroup>();
  songs.forEach((s, i) => {
    const r = find(i);
    let g = byRoot.get(r);
    if (!g) {
      g = { key: '', title: s.title, ug_song_id: null, versions: [] };
      byRoot.set(r, g);
      groups.push(g);
    }
    g.versions.push(s);
    if (g.ug_song_id == null && s.ug_song_id) g.ug_song_id = s.ug_song_id;
  });
  for (const g of groups) g.key = g.ug_song_id ? 'u' + g.ug_song_id : 't' + normTitle(g.title);
  const NONE = 1 << 30;
  for (const g of groups) {
    g.versions.sort(
      (a, b) =>
        rank(a.type) - rank(b.type) ||
        (canonicalType(a.type) < canonicalType(b.type) ? -1 : canonicalType(a.type) > canonicalType(b.type) ? 1 : 0) ||
        (a.version ?? NONE) - (b.version ?? NONE),
    );
  }
  return groups.sort((a, b) => (a.title.toLowerCase() < b.title.toLowerCase() ? -1 : a.title.toLowerCase() > b.title.toLowerCase() ? 1 : 0));
}

/** Other versions of a song among those given: grouped as groupVersions does, among the same artist's songs. */
export function otherVersions(song: Song, all: Song[]): Song[] {
  const a = normArtist(song.artist);
  const sameArtist = (s: Song) =>
    (song.artist_id != null && s.artist_id === song.artist_id) ||
    (a !== '' && normArtist(s.artist) === a) ||
    (song.ug_song_id != null && s.ug_song_id === song.ug_song_id);
  const mine = groupVersions([song, ...all.filter((s) => s.id !== song.id && sameArtist(s))]).find((g) =>
    g.versions.some((v) => v.id === song.id),
  );
  return mine ? mine.versions.filter((s) => s.id !== song.id) : [];
}

export interface VersionInfo {
  /** Versions of the song in the list. */
  count: number;
  /** Instruments they're for, in the order Guitar · Bass · Ukulele · Drums. */
  parts: Part[];
}

/** Version counts and instruments per song in a list, keyed by song id (only songs with more than one version). */
export function versionInfo(all: Song[]): Map<number, VersionInfo> {
  const out = new Map<number, VersionInfo>();
  for (const g of versionGroups(all)) {
    const has = new Set(g.map((v) => partOf(v.type)));
    const info = { count: g.length, parts: PARTS.map((p) => p.id).filter((p) => has.has(p)) };
    for (const v of g) out.set(v.id, info);
  }
  return out;
}

/** Groups of more than one version, artist by artist. */
function versionGroups(all: Song[]): Song[][] {
  const byArtist = new Map<string, Song[]>();
  for (const s of all) {
    const k = s.artist_id != null ? 'a' + s.artist_id : 'n' + normArtist(s.artist);
    const list = byArtist.get(k);
    if (list) list.push(s);
    else byArtist.set(k, [s]);
  }
  const out: Song[][] = [];
  for (const list of byArtist.values()) {
    if (list.length < 2) continue;
    for (const g of groupVersions(list)) if (g.versions.length > 1) out.push(g.versions);
  }
  return out;
}

/** Version counts per song in a list, keyed by song id (only songs with more than one version). */
export function versionCounts(all: Song[]): Map<number, number> {
  const out = new Map<number, number>();
  for (const g of versionGroups(all)) for (const v of g) out.set(v.id, g.length);
  return out;
}

const SHORT: Record<string, string> = { Chords: 'Chords', Tabs: 'Tab', 'Ukulele Chords': 'Ukulele', 'Bass Tabs': 'Bass', 'Drum Tabs': 'Drums' };

/** A version's chip: "Chords v2 ★4.8", "Tab", "Ukulele". */
export function versionLabel(s: Song, siblings: Song[]): { type: string; version: string; rating: string } {
  const type = SHORT[canonicalType(s.type)] ?? (s.type || 'Sheet');
  const sameType = siblings.filter((x) => canonicalType(x.type) === canonicalType(s.type)).length;
  const version = s.version != null && (sameType > 1 || s.version > 1) ? 'v' + s.version : '';
  const rating = s.rating != null && (s.votes ?? 0) > 0 ? '★' + s.rating.toFixed(1) : '';
  return { type, version, rating };
}

/** A link's kind and a short label for it. */
export function linkInfo(url: string): { kind: 'wikipedia' | 'musicbrainz' | 'ug' | 'discogs' | 'social' | 'homepage'; label: string } {
  let host = '';
  try {
    host = new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return { kind: 'homepage', label: url };
  }
  if (host.endsWith('wikipedia.org')) return { kind: 'wikipedia', label: 'Wikipedia' };
  if (host.endsWith('musicbrainz.org')) return { kind: 'musicbrainz', label: 'MusicBrainz' };
  if (host.endsWith('ultimate-guitar.com')) return { kind: 'ug', label: 'Ultimate Guitar' };
  if (host.endsWith('discogs.com')) return { kind: 'discogs', label: 'Discogs' };
  const social: Record<string, string> = {
    'facebook.com': 'Facebook',
    'twitter.com': 'X',
    'x.com': 'X',
    'instagram.com': 'Instagram',
    'youtube.com': 'YouTube',
    'myspace.com': 'Myspace',
    'soundcloud.com': 'SoundCloud',
    'bandcamp.com': 'Bandcamp',
  };
  for (const [h, label] of Object.entries(social)) if (host === h || host.endsWith('.' + h)) return { kind: 'social', label };
  return { kind: 'homepage', label: host };
}

/** The artist's links in a sensible order, without duplicates: homepage, Wikipedia, MusicBrainz, UG, the rest. */
export function artistLinks(a: Artist): { url: string; label: string; kind: string }[] {
  const out: { url: string; label: string; kind: string }[] = [];
  const seen = new Set<string>();
  const push = (url: string) => {
    if (!url) return;
    const key = url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '').toLowerCase();
    // The artist's own UG link is always UG, whatever host it's on.
    const info = url === a.ug_url ? { kind: 'ug' as const, label: 'Ultimate Guitar' } : linkInfo(url);
    // One Wikipedia link: UG's are often old http:// ones.
    if (seen.has(key) || (info.kind === 'wikipedia' && out.some((x) => x.kind === 'wikipedia'))) return;
    seen.add(key);
    out.push({ url, ...info });
  };
  const homepages = a.links.filter((l) => linkInfo(l).kind === 'homepage');
  homepages.forEach(push);
  push(a.wikipedia_url || a.links.find((l) => linkInfo(l).kind === 'wikipedia') || '');
  if (a.musicbrainz_id) push('https://musicbrainz.org/artist/' + a.musicbrainz_id);
  push(a.ug_url);
  a.links.forEach(push);
  return out;
}

const year = (d: string) => (d.match(/^\d{4}/) ?? [''])[0];

/** "United States · 1966–" style facts line. */
export function artistFacts(a: Artist): string {
  const parts: string[] = [];
  let place = a.area;
  if (!place && a.country) {
    try {
      place = new Intl.DisplayNames(['en'], { type: 'region' }).of(a.country) ?? a.country;
    } catch {
      place = a.country;
    }
  }
  if (place) parts.push(place);
  const b = year(a.life_begin);
  const e = year(a.life_end);
  if (b) {
    const born = a.kind === 'Person' ? 'Born ' + b : 'Since ' + b;
    parts.push(e ? `${b}–${e}` : born);
  }
  return parts.join(' · ');
}

export const initials = (name: string) =>
  name
    .replace(/^the\s+/i, '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? '')
    .join('');
