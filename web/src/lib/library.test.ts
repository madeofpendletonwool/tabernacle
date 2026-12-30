import { describe, expect, it } from 'vitest';
import type { Song } from './api';
import { groupLibrary, libraryRows, queryRows, typeLabel } from './library';

let next = 1;
const song = (over: Partial<Song>): Song =>
  ({
    id: next++,
    owner_id: 1,
    ug_id: null,
    title: 'Song',
    artist: 'Radiohead',
    type: 'Chords',
    artist_id: 1,
    ug_song_id: null,
    version: null,
    rating: null,
    votes: null,
    favorite: false,
    created_at: '2026-01-01T00:00:00Z',
    last_opened_at: null,
    ...over,
  }) as Song;

const me = 1;
const none = new Set<number>();

// The reported case: an imported artist with chords and tab versions.
const army = [
  song({ title: 'You And Whose Army', type: 'Chords', ug_song_id: 77, version: 1, rating: 4.2, votes: 10 }),
  song({ title: 'You And Whose Army', type: 'Chords', ug_song_id: 77, version: 2, rating: 4.9, votes: 40 }),
  song({ title: 'You And Whose Army', type: 'Tabs', ug_song_id: 77, version: 1, created_at: '2026-03-01T00:00:00Z' }),
  song({ title: 'You And Whose Army', type: 'Tabs', ug_song_id: 77, version: 2 }),
  song({ title: 'You and Whose Army?', type: 'Bass Tabs', ug_song_id: null }),
];
const creep = song({ title: 'Creep', type: 'Chords', created_at: '2026-02-01T00:00:00Z' });
const other = song({ title: 'Creep', artist: 'Stone Temple Pilots', artist_id: 2, type: 'Chords', created_at: '2025-01-01T00:00:00Z' });
const lib = [...army, creep, other];

describe('groupLibrary', () => {
  it('puts every version of a song in one group, the same title by another artist apart', () => {
    const groups = groupLibrary(lib);
    expect(groups).toHaveLength(3);
    expect(groups.find((g) => g[0].title.startsWith('You'))!.map((s) => s.id).sort()).toEqual(army.map((s) => s.id).sort());
  });
});

describe('libraryRows', () => {
  const rows = libraryRows(lib, 'mine', me, none, '');
  const armyRow = rows.find((r) => r.versions.length === 5)!;

  it('is one row per song', () => {
    expect(rows).toHaveLength(3);
  });

  it('has a chip per kind, with counts', () => {
    expect(armyRow.chips.map((c) => [c.label, c.count])).toEqual([
      ['Chords', 2],
      ['Tab', 2],
      ['Bass', 1],
    ]);
  });

  it('opens the best chords by default, and the instrument the person plays', () => {
    expect(armyRow.open.id).toBe(army[1].id); // ★4.9 beats ★4.2
    const bass = libraryRows(lib, 'mine', me, none, 'bass').find((r) => r.versions.length === 5)!;
    expect(bass.open.id).toBe(army[4].id);
    // No ukulele version: stays on guitar.
    expect(libraryRows(lib, 'mine', me, none, 'ukulele').find((r) => r.versions.length === 5)!.open.id).toBe(army[1].id);
  });

  it('dates a row by its newest version', () => {
    expect(armyRow.added).toBe(Date.parse('2026-03-01T00:00:00Z'));
  });

  it('keeps to the scope: other people’s versions stay out of my library', () => {
    const theirs = song({ title: 'You And Whose Army', type: 'Drum Tabs', ug_song_id: 77, owner_id: 2 });
    const r = libraryRows([...lib, theirs], 'mine', me, none, '').find((x) => x.versions.length === 5)!;
    expect(r.chips.map((c) => c.label)).not.toContain('Drums');
    const all = libraryRows([...lib, theirs], 'all', me, none, '').find((x) => x.versions.length === 6)!;
    expect(all.chips.map((c) => c.label)).toContain('Drums');
  });
});

describe('queryRows', () => {
  const rows = libraryRows(lib, 'mine', me, none, '');

  it('sorts by the newest version, title or artist', () => {
    expect(queryRows(rows, { sort: 'recent' }).map((r) => r.open.title)).toEqual(['You And Whose Army', 'Creep', 'Creep']);
    expect(queryRows(rows, { sort: 'artist' }).map((r) => r.open.artist)).toEqual(['Radiohead', 'Radiohead', 'Stone Temple Pilots']);
  });

  it('filters by type, opening that type’s best version', () => {
    const tabs = queryRows(rows, { type: 'Tab' });
    expect(tabs).toHaveLength(1);
    expect(tabs[0].open.type).toBe('Tabs');
    // Either spelling.
    expect(queryRows(rows, { type: 'Bass' })[0].open.id).toBe(army[4].id);
    // The unfiltered rows are untouched.
    expect(rows.find((r) => r.versions.length === 5)!.open.type).toBe('Chords');
  });

  it('shows a song when any version is a favourite', () => {
    const fav = libraryRows([...army.map((s, i) => (i === 3 ? { ...s, favorite: true } : s)), creep], 'mine', me, none, '');
    const favs = queryRows(fav, { favorite: true });
    expect(favs).toHaveLength(1);
    expect(favs[0].favorite).toBe(true);
  });

  it('searches every version’s title and artist', () => {
    expect(queryRows(rows, { q: 'whose army?' })).toHaveLength(1);
    expect(queryRows(rows, { q: 'stone creep' })).toHaveLength(1);
    expect(queryRows(rows, { q: 'nothing' })).toHaveLength(0);
  });

  it('copes with a big library quickly', () => {
    const big: Song[] = [];
    for (let i = 0; i < 2000; i++) big.push(song({ title: `Song ${i % 700}`, artist: `Artist ${i % 90}`, artist_id: i % 90, type: i % 3 ? 'Chords' : 'Tabs' }));
    const t0 = performance.now();
    const r = libraryRows(big, 'mine', me, none, '');
    queryRows(r, { q: 'song 1', sort: 'title' });
    expect(performance.now() - t0).toBeLessThan(500);
    expect(r.reduce((n, x) => n + x.versions.length, 0)).toBe(2000);
  });
});

describe('typeLabel', () => {
  it('uses the short names', () => {
    expect(['Chords', 'Tabs', 'Bass Tabs', 'Ukulele Chords', 'Drum Tabs', 'Video'].map(typeLabel)).toEqual(['Chords', 'Tab', 'Bass', 'Ukulele', 'Drums', 'Video']);
  });
});
