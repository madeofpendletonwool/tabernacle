// Instruments ("parts") on one song page: the versions of a song (see
// artists.ts) sorted by who plays them. Guitar covers chords and tabs, then
// bass, ukulele and drums. Pure functions; the song page and the library
// use them.

import type { Song } from './api';

export type Part = 'guitar' | 'bass' | 'ukulele' | 'drums';
/** What kind of sheet a version is. Guitar has chords, tab and anything else (lyrics…). */
export type Kind = 'chords' | 'tab' | 'score' | 'bass' | 'ukulele' | 'drums' | 'lyrics' | 'other';

export const PARTS: { id: Part; label: string }[] = [
  { id: 'guitar', label: 'Guitar' },
  { id: 'bass', label: 'Bass' },
  { id: 'ukulele', label: 'Ukulele' },
  { id: 'drums', label: 'Drums' },
];

export const isPart = (v: unknown): v is Part => v === 'guitar' || v === 'bass' || v === 'ukulele' || v === 'drums';
export const partLabel = (p: Part) => PARTS.find((x) => x.id === p)!.label;

/**
 * A song's type as a kind. Both spellings count: UG's ("Tabs", "Bass Tabs",
 * "Ukulele Chords", "Drum Tabs") and the editor's ("Tab", "Bass", "Ukulele",
 * "Drums"), in any case.
 */
export function typeKind(type: string | null | undefined): Kind {
  const t = (type ?? '').trim().toLowerCase();
  if (!t) return 'other';
  if (/^(ukulele|uke)\b/.test(t)) return 'ukulele';
  if (/^bass\b/.test(t)) return 'bass';
  if (/^drums?\b/.test(t)) return 'drums';
  if (t === 'chords' || t === 'chord') return 'chords';
  if (t === 'tab' || t === 'tabs' || t === 'guitar tab' || t === 'guitar tabs') return 'tab';
  if (t === 'lyrics') return 'lyrics';
  // A Guitar Pro, MusicXML or alphaTex file: every instrument in one score.
  if (t === 'guitar pro' || t === 'musicxml' || t === 'alphatex') return 'score';
  return 'other';
}

/** A score file song (played and shown by alphaTab, not a text sheet). */
export const isScore = (s: Pick<Song, 'format'> | null | undefined) => s?.format === 'file';

/** The UG spelling of a type, so "Tab" and "Tabs" sort and count as one. */
export function canonicalType(type: string): string {
  switch (typeKind(type)) {
    case 'chords':
      return 'Chords';
    case 'tab':
      return 'Tabs';
    case 'bass':
      return 'Bass Tabs';
    case 'ukulele':
      return 'Ukulele Chords';
    case 'drums':
      return 'Drum Tabs';
    case 'lyrics':
      return 'Lyrics';
  }
  return type;
}

export function partOf(type: string | null | undefined): Part {
  const k = typeKind(type);
  return k === 'bass' ? 'bass' : k === 'ukulele' ? 'ukulele' : k === 'drums' ? 'drums' : 'guitar';
}

/** Short label of a kind, for the Chords / Tab toggle and chips. */
export const KIND_LABEL: Record<Kind, string> = {
  chords: 'Chords',
  tab: 'Tab',
  bass: 'Bass',
  ukulele: 'Ukulele',
  drums: 'Drums',
  score: 'Score',
  lyrics: 'Lyrics',
  other: 'Sheet',
};

/** Bayesian average, as the importer picks versions: a 5.0 from one vote doesn't beat a 4.8 from sixty. */
export function versionScore(s: Pick<Song, 'rating' | 'votes'>): number {
  const v = s.votes ?? 0;
  if (!v || s.rating == null) return 4.0 - 0.001; // unrated: just under the prior
  return (v * s.rating + 5 * 4.0) / (v + 5);
}

/** Best-rated first; ties by votes, then UG version number, then id. */
export function sortBest(songs: Song[]): Song[] {
  return songs.slice().sort(
    (a, b) =>
      versionScore(b) - versionScore(a) ||
      (b.votes ?? 0) - (a.votes ?? 0) ||
      (a.version ?? 1 << 30) - (b.version ?? 1 << 30) ||
      a.id - b.id,
  );
}

export interface PartGroup {
  part: Part;
  label: string;
  /** Best first. */
  versions: Song[];
  /** Kinds present (guitar: chords before tab before the rest). */
  kinds: Kind[];
  /** The best version's rating, when it has votes. */
  best: number | null;
}

const KIND_ORDER: Kind[] = ['chords', 'tab', 'score', 'lyrics', 'other', 'bass', 'ukulele', 'drums'];

/** A song's versions by instrument, in the order Guitar · Bass · Ukulele · Drums; only parts that exist. */
export function partGroups(versions: Song[]): PartGroup[] {
  const seen = new Set<number>();
  const uniq = versions.filter((s) => !seen.has(s.id) && seen.add(s.id));
  const out: PartGroup[] = [];
  for (const { id, label } of PARTS) {
    const list = sortBest(uniq.filter((s) => partOf(s.type) === id));
    if (!list.length) continue;
    const kinds = KIND_ORDER.filter((k) => list.some((s) => typeKind(s.type) === k));
    const top = list.find((s) => (s.votes ?? 0) > 0 && s.rating != null);
    out.push({ part: id, label, versions: list, kinds, best: top ? top.rating : null });
  }
  return out;
}

/** The versions of one kind within a part (guitar's Chords / Tab toggle), best first. */
export function versionsOfKind(g: PartGroup, kind: Kind): Song[] {
  return g.versions.filter((s) => typeKind(s.type) === kind);
}

/** Parts with no version yet. */
export function missingParts(groups: PartGroup[]): Part[] {
  return PARTS.map((p) => p.id).filter((p) => !groups.some((g) => g.part === p));
}

/** The version to open for a part: guitar prefers chords, then tab; otherwise the best. */
export function bestForPart(g: PartGroup): Song {
  if (g.part === 'guitar') {
    for (const k of ['chords', 'tab', 'score'] as Kind[]) {
      const v = versionsOfKind(g, k);
      if (v.length) return v[0];
    }
  }
  return g.versions[0];
}

/**
 * Opening a song from a generic place (the library, an artist's song): the
 * version for the person's instrument, when the song has one and the version
 * opened is for another instrument. null = stay on this one.
 */
export function preferredVersion(current: Song, versions: Song[], pref: Part | '' | null | undefined): Song | null {
  if (!pref || partOf(current.type) === pref) return null;
  const g = partGroups(versions).find((x) => x.part === pref);
  if (!g) return null;
  const v = bestForPart(g);
  return v.id === current.id ? null : v;
}

/**
 * The person's instrument for picking versions: the tab they last chose,
 * else what their default diagrams suggest (bass or ukulele players).
 */
export function preferredPart(part: Part | '' | null | undefined, instrument: string): Part | '' {
  if (part) return part;
  return instrument === 'bass' ? 'bass' : instrument === 'ukulele' ? 'ukulele' : '';
}

/** Where to look for missing versions on Ultimate Guitar: a title search for the song. */
export function ugSearchUrl(song: Pick<Song, 'title' | 'artist'>): string {
  const q = [song.artist, song.title.replace(/\s*\((?:ver|version)\s*\d+\)\s*$/i, '')].filter(Boolean).join(' ');
  return 'https://www.ultimate-guitar.com/search.php?search_type=title&value=' + encodeURIComponent(q);
}

/** A song comes from Ultimate Guitar: worth offering the missing parts there. */
export function fromUG(song: Pick<Song, 'source_url' | 'ug_song_id'>): boolean {
  return !!song.ug_song_id || /(^|\.)ultimate-guitar\.com\//.test(song.source_url.replace(/^https?:\/\//, ''));
}

/** The rating chip: "★4.8", or '' without votes. */
export const ratingLabel = (s: Pick<Song, 'rating' | 'votes'>) => (s.rating != null && (s.votes ?? 0) > 0 ? '★' + s.rating.toFixed(1) : '');

/** "v2" for UG versions (or a position when versions aren't numbered). */
export function versionTag(s: Song, i: number): string {
  return 'v' + (s.version ?? i + 1);
}
