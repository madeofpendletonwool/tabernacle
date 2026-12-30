// The home screen's logic: relative times, gig countdowns, which gigs are
// still to come, one card per song, and the offline stand-in built from the
// saved library. Pure functions, tested in home.test.ts.

import type { Group, HomeBand, HomeData, HomeSetlist, HomeSong, Setlist, Song } from './api';
import { normArtist, versionKey } from './artists';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export const HOME_LIMITS = { continue: 6, favorites: 12, recent: 8, rediscover: 4, setlists: 6 };
/** Rediscover: not opened for this long; Recently added: at most this old. */
export const REDISCOVER_MS = 60 * DAY;

const ms = (iso: string | null | undefined) => (iso ? Date.parse(iso) || 0 : 0);

/** "just now", "5 min ago", "2 h ago", "yesterday", "3 days ago", "2 weeks ago", "4 months ago", "2 years ago". */
export function relTime(iso: string | null | undefined, now: Date): string {
  const t = ms(iso);
  if (!t) return '';
  const d = now.getTime() - t;
  if (d < MIN) return 'just now';
  if (d < HOUR) return `${Math.floor(d / MIN)} min ago`;
  if (d < DAY && sameDay(new Date(t), now)) return `${Math.floor(d / HOUR)} h ago`;
  const days = dayDiff(new Date(t), now);
  if (days <= 1) return 'yesterday';
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.floor(days / 7)} weeks ago`;
  if (days < 365) return `${Math.floor(days / 30)} months ago`;
  const y = Math.floor(days / 365);
  return y === 1 ? 'a year ago' : `${y} years ago`;
}

const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
/** Whole calendar days from a to b (local time). */
export const dayDiff = (a: Date, b: Date) => Math.round((midnight(b).getTime() - midnight(a).getTime()) / DAY);

/** A gig date ("2026-12-18" or "2026-12-18T20:30", wall clock) as a local Date; null if it isn't one. */
export function parseGig(s: string | null | undefined): Date | null {
  const m = s?.match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/);
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3], m[4] ? +m[4] : 0, m[5] ? +m[5] : 0);
  return isNaN(d.getTime()) || d.getMonth() !== +m[2] - 1 ? null : d;
}

export const gigHasTime = (s: string | null | undefined) => !!s && /T\d{2}:\d{2}/.test(s);

/** "Today", "Tonight", "Tomorrow", "In 3 days", "In 2 weeks", "In 3 months"; past ones "Yesterday", "3 days ago". */
export function countdown(gig: string, now: Date): string {
  const d = parseGig(gig);
  if (!d) return '';
  const days = dayDiff(now, d);
  if (days === 0) return gigHasTime(gig) && d.getHours() >= 17 ? 'Tonight' : 'Today';
  if (days === 1) return 'Tomorrow';
  if (days === -1) return 'Yesterday';
  if (days < 0) return `${-days} days ago`;
  if (days < 14) return `In ${days} days`;
  if (days < 60) return `In ${Math.round(days / 7)} weeks`;
  return `In ${Math.round(days / 30)} months`;
}

/** "Fri 18 Dec · 8:30 pm" (the year when it isn't this year's). */
export function formatGig(gig: string, now: Date, locale?: string): string {
  const d = parseGig(gig);
  if (!d) return '';
  const date = d.toLocaleDateString(locale, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
  });
  return gigHasTime(gig) ? `${date} · ${d.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })}` : date;
}

/** The weekday and time of a gig: "Fri · 20:30", or "Fri". */
export function gigWhen(gig: string, locale?: string): string {
  const d = parseGig(gig);
  if (!d) return '';
  const day = d.toLocaleDateString(locale, { weekday: 'short' });
  return gigHasTime(gig) ? `${day} · ${d.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })}` : day;
}

/** Gigs still to come (today counts), soonest first; past ones, latest first; and setlists with no date. */
export function splitGigs<T extends Pick<Setlist, 'gig_date'>>(lists: T[], now: Date): { upcoming: T[]; past: T[]; undated: T[] } {
  const upcoming: T[] = [];
  const past: T[] = [];
  const undated: T[] = [];
  for (const l of lists) {
    const d = parseGig(l.gig_date);
    if (!d) undated.push(l);
    else if (dayDiff(now, d) >= 0) upcoming.push(l);
    else past.push(l);
  }
  const at = (l: T) => parseGig(l.gig_date)!.getTime();
  upcoming.sort((a, b) => at(a) - at(b));
  past.sort((a, b) => at(b) - at(a));
  return { upcoming, past, undated };
}

/** "Good morning", "Good afternoon", "Good evening", or "Up late" after midnight. */
export function greeting(now: Date): string {
  const h = now.getHours();
  if (h < 5) return 'Up late';
  if (h < 12) return 'Good morning';
  if (h < 18) return 'Good afternoon';
  return 'Good evening';
}

/** The keys that make two entries versions of one song (as groupVersions and the server group them). */
function songKeys(s: Pick<Song, 'title' | 'artist' | 'artist_id' | 'ug_song_id'>): string[] {
  const artist = s.artist_id != null ? 'a' + s.artist_id : 'n' + normArtist(s.artist);
  const keys = [artist + '|' + versionKey(s.title)];
  if (s.ug_song_id) keys.push('u' + s.ug_song_id);
  return keys;
}

/** One entry per song (the first version of each), at most n, skipping songs in `skip`. */
export function onePerSong<T extends Song>(songs: T[], n = Infinity, skip: Song[] = []): T[] {
  const seen = new Set<string>();
  for (const s of skip) for (const k of songKeys(s)) seen.add(k);
  const out: T[] = [];
  for (const s of songs) {
    if (out.length >= n) break;
    const keys = songKeys(s);
    if (keys.some((k) => seen.has(k))) continue;
    keys.forEach((k) => seen.add(k));
    out.push(s);
  }
  return out;
}

/** The person's own settings worth a badge on a card: "+2", "Capo 3". */
export function prefBadges(s: Pick<Song, 'transpose' | 'my_capo' | 'capo'>): string[] {
  const out: string[] = [];
  if (s.transpose) out.push(`${s.transpose > 0 ? '+' : '−'}${Math.abs(s.transpose)}`);
  const capo = s.my_capo ?? s.capo;
  if (capo) out.push(`Capo ${capo}`);
  return out;
}

/** A stable hue for a name, for the gradient behind a card without a picture. */
export function hueOf(name: string): number {
  return [...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 17);
}

/** A number that changes once a day, to pick Rediscover's songs. */
const daySeed = (now: Date) => Math.floor(now.getTime() / DAY);
const shuffleKey = (id: number, seed: number) => (Math.abs(id) * 2654435761 + seed * 40503) % 1000003;

const asHome = (s: Song): HomeSong => ({ ...s, cover: '', image: '' });

/**
 * The home screen from what's saved on the device, when the server can't be
 * reached and no copy of its answer is saved: Continue, Favorites, Recently
 * added and Rediscover from the saved songs, setlists from the saved list
 * (with their first songs where saved), bands without news.
 */
export function homeFromSaved(
  songs: Song[],
  setlists: Setlist[],
  groups: Group[],
  now: Date,
  me: number,
  firstSongs: Map<number, number> = new Map(),
  images: Map<number, string> = new Map(),
): HomeData {
  const pic = (s: Song): HomeSong => ({ ...asHome(s), image: (s.artist_id != null && images.get(s.artist_id)) || '' });
  const opened = songs.filter((s) => s.last_opened_at).sort((a, b) => ms(b.last_opened_at) - ms(a.last_opened_at));
  const cont = onePerSong(opened, HOME_LIMITS.continue);
  const favs = onePerSong(
    songs.filter((s) => s.favorite).sort((a, b) => ms(b.last_opened_at) - ms(a.last_opened_at) || a.title.localeCompare(b.title)),
  );
  // Score files never opened (a bulk import of thousands, as like as not;
  // the server knows which, this copy doesn't) stay out of the lists.
  const unopenedScore = (s: Song) => s.format === 'file' && !s.last_opened_at && !s.favorite;
  const recent = onePerSong(
    songs.filter((s) => !unopenedScore(s) && ms(s.created_at) >= now.getTime() - REDISCOVER_MS).sort((a, b) => ms(b.created_at) - ms(a.created_at)),
    HOME_LIMITS.recent,
    cont,
  );
  const cutoff = now.getTime() - REDISCOVER_MS;
  const seed = daySeed(now);
  const old = songs
    .filter((s) => !unopenedScore(s))
    .filter((s) => (s.last_opened_at ? ms(s.last_opened_at) < cutoff : (s.favorite || s.owner_id === me) && ms(s.created_at) < cutoff))
    .sort((a, b) => Number(!a.last_opened_at && !a.favorite) - Number(!b.last_opened_at && !b.favorite) || shuffleKey(a.id, seed) - shuffleKey(b.id, seed));
  const rediscover = onePerSong(old, HOME_LIMITS.rediscover, cont);

  const { upcoming, undated } = splitGigs(setlists, now);
  const lists: HomeSetlist[] = [
    ...upcoming.slice(0, HOME_LIMITS.setlists),
    ...undated.sort((a, b) => ms(b.updated_at) - ms(a.updated_at)).slice(0, HOME_LIMITS.setlists),
  ].map((l) => ({ ...l, first_song_id: firstSongs.get(l.id) ?? null }));

  const bands: HomeBand[] = groups.map((g) => ({
    id: g.id,
    name: g.name,
    emoji: g.emoji,
    color: g.color,
    member_count: g.member_count,
    members: g.members.filter((m) => m.user.id !== me).slice(0, 4).map((m) => m.user),
    seen_at: '',
    new_songs: 0,
    new_setlists: 0,
    latest: [],
  }));

  return {
    now: now.toISOString(),
    live: [],
    continue: cont.map(pic),
    setlists: lists,
    favorites: favs.slice(0, HOME_LIMITS.favorites).map(pic),
    recent: recent.map(pic),
    rediscover: rediscover.map(pic),
    bands,
    counts: {
      songs: songs.filter((s) => s.owner_id === me).length,
      favorites: favs.length,
      setlists: setlists.length,
      bands: groups.length,
    },
  };
}

/**
 * A saved answer from the server, brought up to date with the saved library:
 * songs since deleted or unshared drop out, and the person's own settings
 * (favourite, transpose, capo) are the saved ones. Past gigs drop off.
 */
export function refreshSaved(h: HomeData, songs: Song[] | null, now: Date): HomeData {
  const out: HomeData = { ...h, live: [] };
  if (songs) {
    const byId = new Map(songs.map((s) => [s.id, s]));
    const fresh = (l: HomeSong[]) => l.filter((s) => byId.has(s.id)).map((s) => ({ ...s, ...byId.get(s.id)!, cover: s.cover, image: s.image, added_at: s.added_at }));
    out.continue = fresh(h.continue);
    out.favorites = fresh(h.favorites).filter((s) => s.favorite);
    out.recent = fresh(h.recent);
    out.rediscover = fresh(h.rediscover);
  }
  out.setlists = h.setlists.filter((l) => !l.gig_date || splitGigs([l], now).upcoming.length > 0);
  return out;
}

/** Whether there's anything at all to show (otherwise: the welcome card). */
export function isEmptyHome(h: HomeData): boolean {
  return (
    !h.live.length &&
    !h.album &&
    !h.continue.length &&
    !h.setlists.length &&
    !h.favorites.length &&
    !h.recent.length &&
    !h.rediscover.length &&
    !h.bands.length
  );
}

/** A band's news in a few words: "3 new songs · 1 setlist". */
export function newsLine(b: Pick<HomeBand, 'new_songs' | 'new_setlists'>): string {
  const parts: string[] = [];
  const cap = (n: number) => (n > 99 ? '99+' : String(n));
  if (b.new_songs) parts.push(`${cap(b.new_songs)} new ${b.new_songs === 1 ? 'song' : 'songs'}`);
  if (b.new_setlists) parts.push(`${cap(b.new_setlists)} new ${b.new_setlists === 1 ? 'setlist' : 'setlists'}`);
  return parts.join(' · ');
}
