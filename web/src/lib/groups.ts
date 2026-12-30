// Bands (called groups in code, to keep them apart from band mode, the live
// session): pure helpers shared by the pages and tests.

import type { GroupRef, GroupRole, Song } from './api';

/** The avatar colours a band can pick, by name (stored as the name). */
export const GROUP_COLORS: Record<string, number> = {
  orange: 24,
  amber: 40,
  green: 140,
  teal: 175,
  blue: 212,
  violet: 262,
  rose: 340,
  slate: 215,
};

/** A hue for the band's avatar: its colour, else one picked from its id. */
export function groupHue(g: Pick<GroupRef, 'id' | 'color'>): number {
  if (g.color && g.color in GROUP_COLORS) return GROUP_COLORS[g.color];
  const m = /^#([0-9a-f]{6})$/i.exec(g.color ?? '');
  if (m) return hexHue(m[1]);
  return (g.id * 47) % 360;
}

function hexHue(hex: string): number {
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (!d) return 0;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return Math.round(h * 60 + 360) % 360;
}

/** What the avatar shows: the band's emoji, else its initials. */
export function groupAvatar(g: Pick<GroupRef, 'name' | 'emoji'>): string {
  if (g.emoji) return g.emoji;
  const words = g.name
    .replace(/^the\s+/i, '')
    .split(/\s+/)
    .filter(Boolean);
  const letters = words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? '?').slice(0, 2);
  return letters.toUpperCase();
}

/** "via The Hounds", "via The Hounds +1"; '' when not through a band. */
export function viaLabel(refs: GroupRef[] | undefined): string {
  if (!refs?.length) return '';
  return `via ${refs[0].name}${refs.length > 1 ? ` +${refs.length - 1}` : ''}`;
}

export const canManage = (role: GroupRole | undefined) => role === 'owner' || role === 'admin';

export const roleLabel: Record<GroupRole, string> = { owner: 'Owner', admin: 'Admin', member: 'Member' };

export function inviteURL(token: string, origin = location.origin): string {
  return `${origin}/bands/join/${token}`;
}

/** "Never expires", "Expires in 3 days", "Expires in 5 hours", "Expired". */
export function expiryLabel(expiresAt: string | null, now = Date.now()): string {
  if (!expiresAt) return 'Never expires';
  const ms = Date.parse(expiresAt) - now;
  if (!(ms > 0)) return 'Expired';
  const h = ms / 3_600_000;
  if (h < 1) return 'Expires in under an hour';
  if (h < 48) return `Expires in ${Math.round(h)} ${Math.round(h) === 1 ? 'hour' : 'hours'}`;
  const d = Math.round(h / 24);
  return `Expires in ${d} days`;
}

export interface BandLibraryQuery {
  q?: string;
  /** Owner's user id; 0 = anyone. */
  member?: number;
  artist?: string;
  /** shared = shared with the band one by one; libraries = from members' libraries. */
  source?: 'all' | 'shared' | 'libraries';
}

const fold = (s: string) => s.toLocaleLowerCase();
const cmp = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' });

/** Filters and sorts (artist, then title) a band's library. */
export function filterBandLibrary(songs: Song[], q: BandLibraryQuery, shared: Set<number>): Song[] {
  const terms = fold(q.q ?? '').split(/\s+/).filter(Boolean);
  const artist = q.artist ? fold(q.artist.trim()) : '';
  return songs
    .filter((s) => {
      if (q.member && s.owner.id !== q.member) return false;
      if (artist && fold(s.artist.trim()) !== artist) return false;
      if (q.source === 'shared' && !shared.has(s.id)) return false;
      if (q.source === 'libraries' && shared.has(s.id)) return false;
      return terms.every((t) => fold(s.title).includes(t) || fold(s.artist).includes(t));
    })
    .sort((a, b) => cmp(a.artist.trim(), b.artist.trim()) || cmp(a.title, b.title));
}

/** The artists in a band's library, each once (case-insensitive), sorted. */
export function bandArtists(songs: Song[]): string[] {
  const seen = new Map<string, string>();
  for (const s of songs) {
    const a = s.artist.trim();
    if (a && !seen.has(fold(a))) seen.set(fold(a), a);
  }
  return [...seen.values()].sort(cmp);
}

/** How many songs each member brings to the band's library, by user id. */
export function songsPerMember(songs: Song[]): Map<number, number> {
  const m = new Map<number, number>();
  for (const s of songs) m.set(s.owner.id, (m.get(s.owner.id) ?? 0) + 1);
  return m;
}
