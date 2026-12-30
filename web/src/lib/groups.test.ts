import { describe, expect, it } from 'vitest';
import type { Song } from './api';
import { bandArtists, canManage, expiryLabel, filterBandLibrary, groupAvatar, groupHue, inviteURL, songsPerMember, viaLabel } from './groups';
import { filterSongs } from './offline/filter';

const song = (id: number, title: string, artist: string, owner: number, extra: Partial<Song> = {}): Song =>
  ({
    id,
    title,
    artist,
    owner_id: owner,
    owner: { id: owner, username: 'u' + owner, display_name: '' },
    access: owner === 1 ? 'owner' : 'view',
    type: 'Chords',
    created_at: `2026-01-0${id}T00:00:00Z`,
    last_opened_at: null,
    favorite: false,
    ...extra,
  }) as Song;

describe('band avatars', () => {
  it('uses the emoji, else initials without a leading "The"', () => {
    expect(groupAvatar({ name: 'The Hounds', emoji: '🐺' })).toBe('🐺');
    expect(groupAvatar({ name: 'The Hounds', emoji: '' })).toBe('HO');
    expect(groupAvatar({ name: 'Rolling stones', emoji: '' })).toBe('RS');
    expect(groupAvatar({ name: ' ', emoji: '' })).toBe('?');
  });
  it('picks a hue from the colour name, a hex colour, or the id', () => {
    expect(groupHue({ id: 3, color: 'blue' })).toBe(212);
    expect(groupHue({ id: 3, color: '#ff0000' })).toBe(0);
    expect(groupHue({ id: 3, color: '#00ff00' })).toBe(120);
    expect(groupHue({ id: 3, color: '' })).toBe(141);
    expect(groupHue({ id: 3, color: 'nonsense' })).toBe(141);
  });
});

describe('labels', () => {
  it('says which band a song comes through', () => {
    expect(viaLabel(undefined)).toBe('');
    expect(viaLabel([])).toBe('');
    const g = { id: 1, name: 'The Hounds', emoji: '', color: '' };
    expect(viaLabel([g])).toBe('via The Hounds');
    expect(viaLabel([g, { ...g, id: 2, name: 'B' }])).toBe('via The Hounds +1');
  });
  it('describes invite expiry', () => {
    const now = Date.parse('2026-01-01T00:00:00Z');
    expect(expiryLabel(null, now)).toBe('Never expires');
    expect(expiryLabel('2025-12-31T00:00:00Z', now)).toBe('Expired');
    expect(expiryLabel('2026-01-01T00:30:00Z', now)).toBe('Expires in under an hour');
    expect(expiryLabel('2026-01-01T01:00:00Z', now)).toBe('Expires in 1 hour');
    expect(expiryLabel('2026-01-02T00:00:00Z', now)).toBe('Expires in 24 hours');
    expect(expiryLabel('2026-01-08T00:00:00Z', now)).toBe('Expires in 7 days');
  });
  it('builds invite links and knows who manages', () => {
    expect(inviteURL('abc', 'https://tab.example')).toBe('https://tab.example/bands/join/abc');
    expect(canManage('owner')).toBe(true);
    expect(canManage('admin')).toBe(true);
    expect(canManage('member')).toBe(false);
    expect(canManage(undefined)).toBe(false);
  });
});

describe('band library', () => {
  const songs = [
    song(1, 'Wonderwall', 'Oasis', 2),
    song(2, 'Creep', 'Radiohead', 3),
    song(3, 'Champagne Supernova', 'oasis ', 3),
    song(4, 'Karma Police', 'Radiohead', 2),
  ];
  const shared = new Set([2]);

  it('sorts by artist then title', () => {
    expect(filterBandLibrary(songs, {}, shared).map((s) => s.id)).toEqual([3, 1, 2, 4]);
  });
  it('filters by member, artist (case/space-insensitive), source and search', () => {
    expect(filterBandLibrary(songs, { member: 3 }, shared).map((s) => s.id)).toEqual([3, 2]);
    expect(filterBandLibrary(songs, { artist: 'Oasis' }, shared).map((s) => s.id)).toEqual([3, 1]);
    expect(filterBandLibrary(songs, { source: 'shared' }, shared).map((s) => s.id)).toEqual([2]);
    expect(filterBandLibrary(songs, { source: 'libraries' }, shared).map((s) => s.id)).toEqual([3, 1, 4]);
    expect(filterBandLibrary(songs, { q: 'radio pol' }, shared).map((s) => s.id)).toEqual([4]);
    expect(filterBandLibrary(songs, { q: 'oasis', member: 2 }, shared).map((s) => s.id)).toEqual([1]);
  });
  it('lists artists once and counts songs per member', () => {
    expect(bandArtists(songs)).toEqual(['Oasis', 'Radiohead']);
    expect(songsPerMember(songs)).toEqual(
      new Map([
        [2, 2],
        [3, 2],
      ]),
    );
  });
});

describe('library "Bands" filter', () => {
  it('shows songs seen through a band, not my own', () => {
    const g = [{ id: 9, name: 'H', emoji: '', color: '' }];
    const all = [song(1, 'Mine', 'A', 1), song(2, 'Band', 'B', 2, { via_groups: g }), song(3, 'Direct', 'C', 3)];
    expect(filterSongs(all, { scope: 'groups' }, 1, new Set([3])).map((s) => s.id)).toEqual([2]);
    expect(filterSongs(all, { scope: 'shared' }, 1, new Set([3])).map((s) => s.id)).toEqual([3]);
    expect(filterSongs(all, { scope: 'mine' }, 1, new Set([3])).map((s) => s.id)).toEqual([1]);
  });
});
