import { describe, expect, it } from 'vitest';
import type { Group, HomeData, Setlist, Song } from './api';
import {
  countdown,
  formatGig,
  greeting,
  homeFromSaved,
  isEmptyHome,
  newsLine,
  onePerSong,
  parseGig,
  prefBadges,
  refreshSaved,
  relTime,
  splitGigs,
} from './home';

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
    favorite: false,
    transpose: 0,
    my_capo: null,
    capo: 0,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    last_opened_at: null,
    ...over,
  }) as Song;

const setlist = (over: Partial<Setlist>): Setlist =>
  ({ id: next++, name: 'L', created_at: '', updated_at: '2026-01-01T00:00:00Z', song_count: 0, access: 'owner', share_count: 0, gig_date: null, ...over }) as Setlist;

// Local time throughout: Tuesday 15 December 2026, 10:00.
const now = new Date(2026, 11, 15, 10, 0);
const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();

describe('relTime', () => {
  it('says how long ago in words', () => {
    expect(relTime(ago(0.5), now)).toBe('just now');
    expect(relTime(ago(5), now)).toBe('5 min ago');
    expect(relTime(ago(120), now)).toBe('2 h ago');
    // 11 hours ago was yesterday evening.
    expect(relTime(ago(11 * 60), now)).toBe('yesterday');
    expect(relTime(ago(3 * 24 * 60), now)).toBe('3 days ago');
    expect(relTime(ago(20 * 24 * 60), now)).toBe('2 weeks ago');
    expect(relTime(ago(100 * 24 * 60), now)).toBe('3 months ago');
    expect(relTime(ago(400 * 24 * 60), now)).toBe('a year ago');
    expect(relTime(ago(800 * 24 * 60), now)).toBe('2 years ago');
    expect(relTime(null, now)).toBe('');
    expect(relTime('garbage', now)).toBe('');
  });
});

describe('gigs', () => {
  it('parses wall-clock dates in local time', () => {
    expect(parseGig('2026-12-18')).toEqual(new Date(2026, 11, 18));
    expect(parseGig('2026-12-18T20:30')).toEqual(new Date(2026, 11, 18, 20, 30));
    expect(parseGig('2026-02-30')).toBeNull();
    expect(parseGig('')).toBeNull();
    expect(parseGig(null)).toBeNull();
  });

  it('counts down in days, weeks and months', () => {
    expect(countdown('2026-12-15', now)).toBe('Today');
    expect(countdown('2026-12-15T20:00', now)).toBe('Tonight');
    expect(countdown('2026-12-15T13:00', now)).toBe('Today');
    expect(countdown('2026-12-16T09:00', now)).toBe('Tomorrow');
    expect(countdown('2026-12-18', now)).toBe('In 3 days');
    expect(countdown('2027-01-05', now)).toBe('In 3 weeks');
    expect(countdown('2027-04-15', now)).toBe('In 4 months');
    expect(countdown('2026-12-14', now)).toBe('Yesterday');
    expect(countdown('2026-12-10', now)).toBe('5 days ago');
  });

  it('formats the date, with the year only when it differs', () => {
    expect(formatGig('2026-12-18', now, 'en-GB')).toBe('Fri 18 Dec');
    expect(formatGig('2026-12-18T20:30', now, 'en-GB')).toBe('Fri 18 Dec · 20:30');
    expect(formatGig('2027-01-02', now, 'en-GB')).toContain('2027');
  });

  it('splits upcoming (today included, soonest first), past and undated', () => {
    const a = setlist({ name: 'next week', gig_date: '2026-12-22' });
    const b = setlist({ name: 'tonight', gig_date: '2026-12-15T21:00' });
    const c = setlist({ name: 'this morning', gig_date: '2026-12-15T08:00' });
    const d = setlist({ name: 'last week', gig_date: '2026-12-08' });
    const e = setlist({ name: 'yesterday', gig_date: '2026-12-14T23:30' });
    const f = setlist({ name: 'no date' });
    const r = splitGigs([a, b, c, d, e, f], now);
    expect(r.upcoming.map((l) => l.name)).toEqual(['this morning', 'tonight', 'next week']);
    expect(r.past.map((l) => l.name)).toEqual(['yesterday', 'last week']);
    expect(r.undated.map((l) => l.name)).toEqual(['no date']);
  });
});

describe('greeting', () => {
  it('follows the time of day', () => {
    expect(greeting(new Date(2026, 0, 1, 2))).toBe('Up late');
    expect(greeting(new Date(2026, 0, 1, 7))).toBe('Good morning');
    expect(greeting(new Date(2026, 0, 1, 13))).toBe('Good afternoon');
    expect(greeting(new Date(2026, 0, 1, 21))).toBe('Good evening');
  });
});

describe('onePerSong', () => {
  it('keeps the first version of each song', () => {
    const chords = song({ title: 'Wonderwall', type: 'Chords', ug_song_id: 9 });
    const tab = song({ title: 'Wonderwall (ver 2)', type: 'Tabs', ug_song_id: 9 });
    const bass = song({ title: "Wonderwall", type: 'Bass Tabs' });
    const other = song({ title: 'Wonderwall', artist: 'Ryan Adams', artist_id: 2 });
    const creep = song({ title: 'Creep' });
    expect(onePerSong([tab, chords, bass, other, creep]).map((s) => s.id)).toEqual([tab.id, other.id, creep.id]);
    expect(onePerSong([tab, chords, creep], 1)).toEqual([tab]);
    expect(onePerSong([chords, creep], 5, [bass]).map((s) => s.id)).toEqual([creep.id]);
  });
});

describe('prefBadges', () => {
  it('shows transpose and capo', () => {
    expect(prefBadges({ transpose: 2, my_capo: 3, capo: 0 })).toEqual(['+2', 'Capo 3']);
    expect(prefBadges({ transpose: -1, my_capo: null, capo: 2 })).toEqual(['−1', 'Capo 2']);
    expect(prefBadges({ transpose: 0, my_capo: 0, capo: 4 })).toEqual([]);
  });
});

describe('newsLine', () => {
  it('counts new things', () => {
    expect(newsLine({ new_songs: 3, new_setlists: 1 })).toBe('3 new songs · 1 new setlist');
    expect(newsLine({ new_songs: 1, new_setlists: 0 })).toBe('1 new song');
    expect(newsLine({ new_songs: 150, new_setlists: 0 })).toBe('99+ new songs');
    expect(newsLine({ new_songs: 0, new_setlists: 0 })).toBe('');
  });
});

describe('offline home', () => {
  const mine = 1;
  const old = new Date(now.getTime() - 90 * 86400_000).toISOString();
  const s1 = song({ title: 'Opened Today', last_opened_at: ago(30), transpose: 2, created_at: old });
  const s1tab = song({ title: 'Opened Today', type: 'Tabs', last_opened_at: ago(60), created_at: old });
  const s2 = song({ title: 'Fav', favorite: true, last_opened_at: ago(600), created_at: old });
  const s3 = song({ title: 'Long Ago', last_opened_at: old, created_at: old });
  const s4 = song({ title: 'New Import', created_at: ago(10) });
  const band = song({ title: 'Band Song', owner_id: 7, created_at: ago(20), via_groups: [{ id: 3, name: 'Hounds', emoji: '', color: '' }] });
  const songs = [s1, s1tab, s2, s3, s4, band];
  const lists = [
    setlist({ name: 'Practice', updated_at: '2026-12-01T00:00:00Z' }),
    setlist({ id: 500, name: 'Pub', gig_date: '2026-12-18' }),
    setlist({ name: 'Old gig', gig_date: '2026-11-01' }),
  ];
  const groups = [
    { id: 3, name: 'Hounds', emoji: '', color: '', member_count: 2, members: [{ user: { id: 1 } }, { user: { id: 7, username: 'bob', display_name: '' } }] },
  ] as unknown as Group[];

  it('builds every section from the saved library', () => {
    const h = homeFromSaved(songs, lists, groups, now, mine, new Map([[500, s4.id]]), new Map([[1, '/img']]));
    expect(h.continue.map((s) => s.title)).toEqual(['Opened Today', 'Fav', 'Long Ago']);
    expect(h.continue[0].transpose).toBe(2);
    expect(h.continue[0].image).toBe('/img');
    expect(h.favorites.map((s) => s.title)).toEqual(['Fav']);
    expect(h.recent.map((s) => s.title)).toEqual(['New Import', 'Band Song']);
    expect(h.rediscover).toEqual([]); // Long Ago is in Continue
    expect(h.setlists.map((l) => l.name)).toEqual(['Pub', 'Practice']);
    expect(h.setlists[0].first_song_id).toBe(s4.id);
    expect(h.bands[0].members.map((p) => p.username)).toEqual(['bob']);
    expect(h.live).toEqual([]);
    expect(h.counts.songs).toBe(5);
    expect(isEmptyHome(h)).toBe(false);
  });

  it("keeps unopened score files (a bulk import) out of Recently added", () => {
    const gp = Array.from({ length: 30 }, (_, i) => song({ title: 'GP ' + i, type: 'Guitar Pro', format: 'file', created_at: ago(1), artist: 'A' + i }));
    const opened = song({ title: 'GP opened', type: 'Guitar Pro', format: 'file', created_at: ago(1), last_opened_at: ago(1), artist: 'Z' });
    const h = homeFromSaved([...songs, ...gp, opened], lists, groups, now, mine);
    expect(h.recent.map((s) => s.title)).not.toContain('GP 0');
    expect(h.rediscover.map((s) => s.title)).not.toContain('GP 0');
    expect(h.continue.map((s) => s.title)).toContain('GP opened');
  });

  it('is empty for an empty library', () => {
    expect(isEmptyHome(homeFromSaved([], [], [], now, mine))).toBe(true);
  });

  it('brings a saved answer up to date with the saved library', () => {
    const saved = {
      ...homeFromSaved(songs, lists, groups, now, mine),
      live: [{ session_id: 'x' }],
      setlists: lists.map((l) => ({ ...l, first_song_id: null })),
    } as unknown as HomeData;
    saved.continue[0].cover = '/cover';
    const now2 = new Date(2026, 11, 20, 9);
    // s1 was deleted; s2 isn't a favourite any more.
    const r = refreshSaved(saved, [s1tab, { ...s2, favorite: false }, s3, s4, band], now2);
    expect(r.continue.map((s) => s.title)).toEqual(['Fav', 'Long Ago']);
    expect(r.favorites).toEqual([]);
    expect(r.live).toEqual([]);
    // The Pub gig (18th) has passed by the 20th.
    expect(r.setlists.map((l) => l.name)).toEqual(['Practice']);
    // Without a saved library, the songs stay as they were.
    expect(refreshSaved(saved, null, now).continue[0].cover).toBe('/cover');
  });
});
