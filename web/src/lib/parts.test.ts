import { describe, expect, it } from 'vitest';
import type { Song } from './api';
import { versionInfo } from './artists';
import {
  bestForPart,
  canonicalType,
  fromUG,
  missingParts,
  partGroups,
  partOf,
  preferredPart,
  preferredVersion,
  sortBest,
  typeKind,
  ugSearchUrl,
  versionsOfKind,
} from './parts';

let next = 1;
const song = (over: Partial<Song>): Song =>
  ({
    id: next++,
    title: 'Come Together',
    artist: 'The Beatles',
    type: 'Chords',
    artist_id: 1,
    ug_song_id: 500,
    version: null,
    rating: null,
    votes: null,
    source_url: '',
    ...over,
  }) as Song;

describe('type normalisation', () => {
  it('reads both spellings, UG and the editor', () => {
    expect(['Chords', 'Tabs', 'Tab', 'Bass Tabs', 'Bass', 'Ukulele Chords', 'Ukulele', 'Drum Tabs', 'Drums', 'Lyrics', '', 'Pro'].map(typeKind)).toEqual([
      'chords',
      'tab',
      'tab',
      'bass',
      'bass',
      'ukulele',
      'ukulele',
      'drums',
      'drums',
      'lyrics',
      'other',
      'other',
    ]);
    expect(canonicalType('Tab')).toBe('Tabs');
    expect(canonicalType('bass')).toBe('Bass Tabs');
    expect(canonicalType('Drums')).toBe('Drum Tabs');
    expect(canonicalType('Pro')).toBe('Pro');
  });
  it('puts chords, tabs and lyrics under guitar', () => {
    expect(['Chords', 'Tab', 'Lyrics', 'Bass', 'Ukulele Chords', 'Drum Tabs'].map(partOf)).toEqual([
      'guitar',
      'guitar',
      'guitar',
      'bass',
      'ukulele',
      'drums',
    ]);
  });
});

describe('instrument grouping', () => {
  const c1 = song({ type: 'Chords', version: 1, rating: 4.2, votes: 40 });
  const c2 = song({ type: 'Chords', version: 2, rating: 4.9, votes: 120 });
  const t1 = song({ type: 'Tabs', version: 1, rating: 4.6, votes: 10 });
  const b1 = song({ type: 'Bass Tabs', version: 1, rating: 4.5, votes: 8 });
  const b2 = song({ type: 'Bass', version: null });
  const u1 = song({ type: 'Ukulele Chords', version: 1, rating: 5, votes: 1 });
  const all = [b2, c1, t1, u1, b1, c2];

  it('orders Guitar · Bass · Ukulele, best rated first, with counts and best rating', () => {
    const g = partGroups(all);
    expect(g.map((x) => x.part)).toEqual(['guitar', 'bass', 'ukulele']);
    expect(g[0].versions.map((s) => s.id)).toEqual([c2.id, t1.id, c1.id]);
    expect(g[0].kinds).toEqual(['chords', 'tab']);
    expect(g[0].best).toBe(4.9);
    expect(g[1].versions.map((s) => s.id)).toEqual([b1.id, b2.id]);
    expect(g[2].best).toBe(5);
    expect(missingParts(g)).toEqual(['drums']);
  });

  it('a 5.0 from one vote does not beat a 4.8 from sixty', () => {
    const a = song({ rating: 5, votes: 1 });
    const b = song({ rating: 4.8, votes: 60 });
    expect(sortBest([a, b]).map((s) => s.id)).toEqual([b.id, a.id]);
  });

  it('chords / tab within guitar; guitar opens on chords', () => {
    const g = partGroups(all)[0];
    expect(versionsOfKind(g, 'tab').map((s) => s.id)).toEqual([t1.id]);
    expect(bestForPart(g).id).toBe(c2.id);
    expect(bestForPart(partGroups([t1])[0]).id).toBe(t1.id);
  });

  it('ignores duplicates of the same song', () => {
    expect(partGroups([c1, c1, t1])[0].versions.length).toBe(2);
  });
});

describe('preferred instrument', () => {
  const chords = song({ type: 'Chords', rating: 4.8, votes: 50 });
  const bass = song({ type: 'Bass Tabs', rating: 4.1, votes: 5 });
  const bass2 = song({ type: 'Bass Tabs', rating: 4.7, votes: 30 });
  const versions = [chords, bass, bass2];

  it("lands a bassist on the song's best bass version", () => {
    expect(preferredVersion(chords, versions, 'bass')?.id).toBe(bass2.id);
  });
  it('stays when the song is already for that instrument, has none, or nothing is preferred', () => {
    expect(preferredVersion(bass, versions, 'bass')).toBeNull();
    expect(preferredVersion(chords, versions, 'ukulele')).toBeNull();
    expect(preferredVersion(chords, versions, '')).toBeNull();
    expect(preferredVersion(chords, [chords], 'bass')).toBeNull();
  });
  it('a guitarist opening the bass version gets chords', () => {
    expect(preferredVersion(bass, versions, 'guitar')?.id).toBe(chords.id);
  });
  it('falls back to the default diagrams instrument', () => {
    expect(preferredPart('', 'bass')).toBe('bass');
    expect(preferredPart('', 'ukulele')).toBe('ukulele');
    expect(preferredPart('', 'guitar')).toBe('');
    expect(preferredPart('', 'piano')).toBe('');
    expect(preferredPart('drums', 'bass')).toBe('drums');
  });
});

describe('finding missing versions', () => {
  it('searches UG for artist and title, without "(ver 2)"', () => {
    expect(ugSearchUrl({ title: 'Come Together (ver 2)', artist: 'The Beatles' })).toBe(
      'https://www.ultimate-guitar.com/search.php?search_type=title&value=The%20Beatles%20Come%20Together',
    );
  });
  it('knows a UG song', () => {
    expect(fromUG({ source_url: 'https://tabs.ultimate-guitar.com/tab/the-beatles/come-together-chords-17366', ug_song_id: null })).toBe(true);
    expect(fromUG({ source_url: '', ug_song_id: 5 })).toBe(true);
    expect(fromUG({ source_url: 'https://example.com/ultimate-guitar.com/x', ug_song_id: null })).toBe(false);
  });
});

describe('library instrument icons', () => {
  it('lists the instruments of each song group with more than one version', () => {
    const a = song({ type: 'Chords' });
    const b = song({ type: 'Bass Tabs' });
    const d = song({ type: 'Drum Tabs' });
    const lone = song({ title: 'Something', ug_song_id: 501 });
    const info = versionInfo([a, b, d, lone]);
    expect(info.get(a.id)).toEqual({ count: 3, parts: ['guitar', 'bass', 'drums'] });
    expect(info.get(d.id)?.count).toBe(3);
    expect(info.has(lone.id)).toBe(false);
  });
});
