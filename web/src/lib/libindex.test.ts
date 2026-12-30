import { describe, expect, it } from 'vitest';
import type { Song } from './api';
import { groupLibrary } from './library';
import { canonicalType, type Part } from './parts';
import {
  decodeIds,
  F_DIRECT,
  F_FAV,
  F_FRIEND,
  fromWire,
  keepOrder,
  libFold,
  offlineFacets,
  offlineLibrary,
  pickOpen,
  rowSong,
  sortCompare,
  type Row,
} from './libindex';
import fixture from './testdata/library-parity.json';

// The server's answers on a random corpus (TestLibraryParityFixture writes it).
interface FSong {
  id: number;
  title: string;
  artist: string;
  artist_id: number | null;
  ug_song_id: number | null;
  type: string;
  version: number | null;
  rating: number | null;
  votes: number | null;
  group_key: string;
}
const songs = fixture.songs as FSong[];

const partition = (groups: number[][]) => groups.map((g) => [...g].sort((a, b) => a - b)).sort((a, b) => a[0] - b[0]);

const gidOf = new Map<string, number>();
const rowOf = (s: FSong): Row => {
  if (!gidOf.has(s.group_key)) gidOf.set(s.group_key, gidOf.size + 1);
  return [s.id, gidOf.get(s.group_key), s.title, s.artist, s.type, 1, s.id, 0, 0, s.artist_id ?? 0, 0, '', 0, s.version ?? 0,
    s.votes ? (s.rating ?? -1) : 0, s.votes ?? 0];
};
const rows = songs.map(rowOf);
const ctx = { me: 1, people: {}, groups: new Map(), pref: '' as Part | '' };

describe('parity with the server (testdata/library-parity.json)', () => {
  it('groups versions as the server does (groupLibrary on all the songs)', () => {
    const client = groupLibrary(songs.map((s) => ({ ...s, owner_id: 1 }) as unknown as Song)).map((g) => g.map((s) => s.id));
    expect(partition(client)).toEqual(partition(fixture.groups));
  });

  it('the offline library has a row per server group', () => {
    const lib = offlineLibrary(rows, { scope: 'mine' }, ctx);
    expect(lib.rows).toHaveLength(fixture.groups.length);
    expect(lib.versions).toBe(songs.length);
  });

  it('opens the version the server opens, for each instrument and type filter', () => {
    const byId = new Map(rows.map((r) => [r[0] as number, r]));
    let checked = 0;
    for (const o of fixture.opens) {
      const vs = o.group.map((id) => byId.get(id)!);
      const open = pickOpen(vs, o.part as Part | '', o.type);
      expect([o.group, o.part, o.type, open ? open[0] : 0]).toEqual([o.group, o.part, o.type, o.open]);
      checked++;
    }
    expect(checked).toBeGreaterThan(1000);
  });

  it('folds and sorts titles as the server does', () => {
    for (const [w, f] of fixture.folds) expect(libFold(w)).toBe(f);
    const order = [...fixture.order].sort(() => 0.5 - Math.random());
    order.sort((a, b) => sortCompare(libFold(a), libFold(b)));
    expect(order).toEqual(fixture.order);
  });

  it('spells types as the server does', () => {
    for (const [t, c] of fixture.kinds) expect(canonicalType(t as string)).toBe(c);
  });
});

describe('offlineLibrary', () => {
  // [id, gid, title, artist, type, rev, created, flags, owner, artist_id, opened, key, capo, version, rating, votes, band ids]
  const lib: Row[] = [
    [1, 10, 'Wonderwall', 'Oasis', 'Chords', 1, 100, F_FAV, 0, 7, 50],
    [2, 10, 'Wonderwall', 'Oasis', 'Bass Tabs', 1, 300, 0, 0, 7],
    [3, 11, 'Creep', 'Radiohead', 'Tabs', 1, 200, 0, 0, 8, 90],
    [4, 12, 'Ænima', 'Tool', 'Chords', 1, 150, F_DIRECT, 9, 0],
    [5, 13, '1979', 'Smashing Pumpkins', 'Chords', 1, 160, F_FRIEND, 9, 0, 0, '', 0, 0, 0, 0, [3]],
  ];
  const c = { me: 1, people: { '9': { id: 9, username: 'sam', display_name: 'Sam' } }, groups: new Map([[3, { id: 3, name: 'Hounds', emoji: '', color: '' }]]), pref: '' as Part | '' };

  it('is my songs by default, newest first, a row per song', () => {
    const l = offlineLibrary(lib, {}, c);
    expect(l.rows.map((r) => r.id)).toEqual([1, 3]);
    expect(l.rows[0].types).toEqual(['Chords', 'Bass Tabs']);
    expect(l.rows[0].favorite).toBe(true);
    expect(l.rows[0].fav_ids).toEqual([1]);
    expect(l.versions).toBe(3);
  });

  it('opens a bass player on the bass version', () => {
    expect(offlineLibrary(lib, {}, { ...c, pref: 'bass' }).rows[0].id).toBe(2);
  });

  it('sorts by title with sections, letters before the rest', () => {
    const l = offlineLibrary(lib, { scope: 'all', sort: 'title' }, c);
    expect(l.rows.map((r) => r.title)).toEqual(['Ænima', 'Creep', 'Wonderwall', '1979']);
    expect(l.sections).toEqual([
      { label: 'A', index: 0 },
      { label: 'C', index: 1 },
      { label: 'W', index: 2 },
      { label: '#', index: 3 },
    ]);
  });

  it('has the scopes, favourites, search and the via labels', () => {
    expect(offlineLibrary(lib, { scope: 'shared' }, c).rows.map((r) => r.id)).toEqual([4]);
    const band = offlineLibrary(lib, { scope: 'groups' }, c).rows;
    expect(band.map((r) => r.id)).toEqual([5]);
    expect(band[0].via_groups?.[0].name).toBe('Hounds');
    expect(band[0].owner?.display_name).toBe('Sam');
    expect(offlineLibrary(lib, { scope: 'friends' }, c).rows.map((r) => r.id)).toEqual([5]);
    expect(offlineLibrary(lib, { scope: 'all', favorite: true }, c).rows.map((r) => r.id)).toEqual([1]);
    expect(offlineLibrary(lib, { scope: 'all', q: 'aenima' }, c).rows.map((r) => r.id)).toEqual([4]);
    expect(offlineLibrary(lib, { scope: 'all', sort: 'opened' }, c).rows.map((r) => r.id)).toEqual([3, 1, 5, 4]);
    expect(offlineLibrary(lib, { type: 'Bass' }, c).rows.map((r) => r.id)).toEqual([2]);
  });

  it('counts chips', () => {
    const f = offlineFacets(lib);
    expect(f.scopes).toEqual({ mine: 2, shared: 1, groups: 1, friends: 1, all: 4, fav: 1 });
    expect(f.types.map((t) => [t.id, t.count])).toEqual([
      ['Bass Tabs', 1],
      ['Chords', 1],
      ['Tabs', 1],
    ]);
  });

  it('makes songs for search and artist pages', () => {
    const s = rowSong(lib[3], c);
    expect(s.owner.display_name).toBe('Sam');
    expect(s.access).toBe('view');
    expect(s.created_at).toBe('1970-01-01T00:02:30Z');
  });
});

describe('sync pages', () => {
  it('reads rows off the wire', () => {
    expect(fromWire([1, 2, 'T', 1, 0, 5], ['A', 'B'], ['Chords'])).toEqual([1, 2, 'T', 'B', 'Chords', 5]);
    expect(fromWire([1, 2, 'T'], ['A'], ['Tabs'])).toEqual([1, 2, 'T', 'A', 'Tabs']);
  });

  it('decodes base-36 id deltas', () => {
    expect([...decodeIds('a,1,z')]).toEqual([10, 11, 46]);
    expect(decodeIds('').size).toBe(0);
  });

  it('keeps setlist songs, then mine, then the rest; unopened score files last', () => {
    const r: Row[] = [
      [1, 1, 'a', '', '', 1, 10, 16, 0], // unopened score file
      [2, 2, 'b', '', '', 1, 5, 0, 9, 0, 0, '', 0, 0, 0, 0, [1]], // through a band
      [3, 3, 'c', '', '', 1, 1, 0, 0, 0, 99], // opened
      [4, 4, 'd', '', '', 1, 20, 0, 0], // mine, newest
      [5, 5, 'e', '', '', 1, 0, 0, 9], // in a setlist
    ];
    expect(keepOrder(r, new Set([5]), 4).map((x) => x[0])).toEqual([5, 3, 4, 2]);
  });
});
