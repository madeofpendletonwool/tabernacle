import { describe, expect, it } from 'vitest';
import type { Song } from './api';
import { artistFacts, artistLinks, groupVersions, normTitle, otherVersions, versionKey, versionCounts, versionLabel, type Artist } from './artists';

let next = 1;
const song = (over: Partial<Song>): Song =>
  ({
    id: next++,
    owner_id: 1,
    ug_id: null,
    title: 'Song',
    artist: 'Ben Folds',
    type: 'Chords',
    artist_id: 1,
    ug_song_id: null,
    version: null,
    rating: null,
    votes: null,
    ...over,
  }) as Song;

describe('normTitle', () => {
  it('ignores case, punctuation and brackets, like the server', () => {
    expect(normTitle("Don't Stop (ver 2)")).toBe('don t stop');
    expect(normTitle('Annie  waits!')).toBe('annie waits');
    expect(normTitle('Café [live]')).toBe('café');
  });
});

describe('groupVersions', () => {
  it('groups by UG song id, then title, and orders versions like the server', () => {
    const songs = [
      song({ id: 1, title: 'Brick', type: 'Tabs', ug_song_id: 10, version: 1 }),
      song({ id: 2, title: 'Brick', type: 'Chords', ug_song_id: 10, version: 2 }),
      song({ id: 3, title: 'Brick', type: 'Chords', ug_song_id: 10, version: 1 }),
      song({ id: 4, title: 'brick (live)', type: 'Chords' }),
      song({ id: 5, title: 'Landed', type: 'Ukulele Chords', ug_song_id: 11 }),
      song({ id: 6, title: 'Annie Waits', type: '' }),
      song({ id: 7, title: 'Annie  waits!', type: 'Tabs' }),
    ];
    const g = groupVersions(songs);
    expect(g.map((x) => x.title)).toEqual(['Annie Waits', 'Brick', 'Landed']);
    expect(g[1].versions.map((v) => v.id)).toEqual([3, 2, 4, 1]);
    expect(g[0].versions).toHaveLength(2);
  });
});

describe('versionKey and cross-id grouping', () => {
  it('folds typos UG files under another song id', () => {
    expect(versionKey('One Angry Dwarf An 200 Solemn Faces')).toBe(versionKey('One Angry Dwarf And 200 Solemn Faces'));
    expect(versionKey("There's Always Someone Cooler Than You")).toBe(versionKey('Theres Always Someone Cooler Than You'));
    expect(versionKey('Weird Fishes/Arpeggi')).toBe(versionKey('Weird Fishes Arpeggi'));
    expect(versionKey('The Bends')).toBe(versionKey('Bends'));
    expect(versionKey('You')).not.toBe(versionKey('Yes I Am'));
    expect(versionKey('The')).toBe('the');
  });
  it('merges different UG ids whose titles match, transitively', () => {
    const songs = [
      song({ id: 21, title: 'One Angry Dwarf An 200 Solemn Faces', type: 'Bass Tabs', ug_song_id: 30 }),
      song({ id: 22, title: 'One Angry Dwarf And 200 Solemn Faces', type: 'Chords', ug_song_id: 31 }),
      song({ id: 23, title: 'One Angry Dwarf (live)', type: 'Tabs', ug_song_id: 31 }),
      song({ id: 24, title: 'Kate', type: 'Chords', ug_song_id: 32 }),
    ];
    const g = groupVersions(songs);
    expect(g).toHaveLength(2);
    const dwarf = g.find((x) => x.versions.length === 3)!;
    expect(dwarf.versions.map((v) => v.id)).toEqual([22, 23, 21]);
    expect(otherVersions(songs[0], songs).map((s) => s.id).sort()).toEqual([22, 23]);
  });
});

describe('otherVersions', () => {
  it('finds the same UG song, or the same title by the same artist', () => {
    const a = song({ id: 1, title: 'Brick', ug_song_id: 10 });
    const all = [
      a,
      song({ id: 2, title: 'Brick', type: 'Tabs', ug_song_id: 10 }),
      song({ id: 3, title: 'Brick!', type: 'Chords', artist_id: null, artist: 'ben folds' }),
      song({ id: 4, title: 'Brick', artist: 'Someone Else', artist_id: 2 }),
      song({ id: 5, title: 'Landed', ug_song_id: 11 }),
    ];
    expect(otherVersions(a, all).map((s) => s.id)).toEqual([3, 2]);
    expect(otherVersions(all[4], all)).toEqual([]);
  });

  it('counts versions per song for the library', () => {
    const all = [song({ id: 1, title: 'X', ug_song_id: 5 }), song({ id: 2, title: 'X', ug_song_id: 5, type: 'Tabs' }), song({ id: 3, title: 'Y' })];
    const c = versionCounts(all);
    expect(c.get(1)).toBe(2);
    expect(c.get(2)).toBe(2);
    expect(c.has(3)).toBe(false);
  });
});

describe('versionLabel', () => {
  it('shows the version only when it helps, and the rating when voted', () => {
    const a = song({ type: 'Chords', version: 2, rating: 4.82, votes: 30 });
    const b = song({ type: 'Chords', version: 1 });
    const t = song({ type: 'Tabs', version: 1 });
    expect(versionLabel(a, [a, b, t])).toEqual({ type: 'Chords', version: 'v2', rating: '★4.8' });
    expect(versionLabel(t, [a, b, t])).toEqual({ type: 'Tab', version: '', rating: '' });
    expect(versionLabel(song({ type: 'Ukulele Chords', rating: 5, votes: 0 }), [])).toEqual({ type: 'Ukulele', version: '', rating: '' });
  });
});

describe('artist links and facts', () => {
  const base = {
    links: ['http://www.benfolds.com/', 'http://en.wikipedia.org/wiki/Ben_Folds', 'https://www.facebook.com/BenFolds'],
    wikipedia_url: 'https://en.wikipedia.org/wiki/Ben_Folds',
    musicbrainz_id: 'abc',
    ug_url: 'https://www.ultimate-guitar.com/artist/ben_folds_33314',
    area: 'United States',
    country: 'US',
    kind: 'Person',
    life_begin: '1966-09-12',
    life_end: '',
  } as unknown as Artist;
  it('orders links and keeps one Wikipedia link', () => {
    expect(artistLinks(base).map((l) => l.label)).toEqual(['benfolds.com', 'Wikipedia', 'MusicBrainz', 'Ultimate Guitar', 'Facebook']);
    expect(artistLinks(base)[1].url).toBe('https://en.wikipedia.org/wiki/Ben_Folds');
  });
  it('says where and when', () => {
    expect(artistFacts(base)).toBe('United States · Born 1966');
    expect(artistFacts({ ...base, area: '', kind: 'Group', life_begin: '1993', life_end: '2000' })).toBe('United States · 1993–2000');
  });
});
