import { describe, expect, it } from 'vitest';
import type { FeedCard, FeedSong, Person, Rec } from './api';
import {
  appendPage,
  badge,
  byDay,
  cardLine,
  cardSentence,
  cardSongs,
  dayHeading,
  friendAction,
  names,
  reactable,
  reasonText,
  recReasons,
  suggestionWhy,
  toggleReaction,
} from './social';
import { relTime } from './home';

const p = (id: number, name: string): Person => ({ id, username: name.toLowerCase(), display_name: name });
const me = p(1, 'Me');
const sam = p(2, 'Sam');
const ana = p(3, 'Ana');
const ben = p(4, 'Ben');

const song = (id: number, title: string, artist = 'Radiohead'): FeedSong => ({
  activity_id: id,
  id,
  title,
  artist,
  type: 'Chords',
  artist_id: 7,
  image: '',
  have: false,
});

const card = (o: Partial<FeedCard>): FeedCard => ({
  id: 1,
  ids: [1],
  kind: 'song_added',
  actor: sam,
  at: '2026-12-19T10:00:00Z',
  count: 1,
  reactions: {},
  mine: [],
  unread: false,
  ...o,
});

describe('cardLine', () => {
  it('names one song, counts many, with the artist when they share one', () => {
    expect(cardLine(card({ via: 'import', songs: [song(1, 'Creep')] }), 1)).toBe('imported Creep');
    const many = card({ via: 'import', count: 40, songs: [song(1, 'Creep'), song(2, 'Airbag')], artist: { id: 7, name: 'Radiohead', image: '' } });
    expect(cardLine(many, 1)).toBe('imported 40 songs by Radiohead');
    expect(cardLine(card({ via: 'mixed', count: 2, songs: [song(1, 'A'), song(2, 'B', 'Oasis')] }), 1)).toBe('added 2 songs');
    expect(cardLine(card({ via: 'copy', songs: [song(1, 'Creep')] }), 1)).toBe('saved Creep');
  });
  it('favorites, practice, setlists, gigs, bands', () => {
    expect(cardLine(card({ kind: 'favorite', count: 3, songs: [] }), 1)).toBe('favorited 3 songs');
    expect(cardLine(card({ kind: 'practice', songs: [song(1, 'Wonderwall', 'Oasis')] }), 1)).toBe('practiced Wonderwall');
    expect(cardLine(card({ kind: 'setlist_created', setlist: { id: 1, name: 'Pub night', gig_date: null, venue: '', song_count: 9 } }), 1)).toBe(
      'made a setlist: Pub night',
    );
    const gig = cardLine(card({ kind: 'gig_scheduled', setlist: { id: 1, name: 'Pub night', gig_date: '2026-12-24', venue: 'The Crown', song_count: 9 } }), 1, new Date('2026-12-19T12:00:00'));
    expect(gig).toBe('scheduled a gig: Pub night');
    expect(cardLine(card({ kind: 'band_joined', group: { id: 1, name: 'Benchers', emoji: '', color: '' } }), 1)).toBe('joined Benchers');
  });
  it('one card for a bulk import of score files', () => {
    expect(cardLine(card({ kind: 'files_imported', count: 4812, songs: [song(1, 'One')] }), 1)).toBe('imported 4,812 scores (Guitar Pro and friends)');
    expect(cardLine(card({ kind: 'idea_shared', count: 1, songs: [song(1, 'Night drive')] }), 1)).toBe('shared a new song idea: Night drive');
  });
  it('friendships read from where I stand', () => {
    expect(cardSentence(card({ kind: 'friends', actor: me, other: sam }), 1)).toBe('You and Sam are now friends');
    expect(cardSentence(card({ kind: 'friends', actor: sam, other: me }), 1)).toBe('Sam and you are now friends');
    expect(cardSentence(card({ kind: 'friends', actor: sam, other: ana }), 1)).toBe('Sam and Ana are now friends');
  });
});

describe('cardSongs', () => {
  const c = card({ count: 6, songs: [1, 2, 3, 4, 5, 6].map((i) => song(i, 'S' + i)) });
  it('shows a few, then "show all"', () => {
    expect(cardSongs(c, false)).toMatchObject({ more: 3 });
    expect(cardSongs(c, false).shown).toHaveLength(3);
    expect(cardSongs(c, true)).toMatchObject({ more: 0 });
    expect(cardSongs(c, true).shown).toHaveLength(6);
  });
  it('never hides just one ("show 1 more" is silly)', () => {
    const four = card({ count: 4, songs: [1, 2, 3, 4].map((i) => song(i, 'S' + i)) });
    expect(cardSongs(four, false)).toMatchObject({ more: 0 });
  });
});

describe('days and pages', () => {
  const now = new Date('2026-12-19T15:00:00');
  it('heads runs of cards by day', () => {
    expect(dayHeading('2026-12-19T09:00:00', now)).toBe('Today');
    expect(dayHeading('2026-12-18T23:00:00', now)).toBe('Yesterday');
    expect(dayHeading('2026-12-15T10:00:00', now)).toBe('Earlier this week');
    expect(dayHeading('2026-12-09T10:00:00', now)).toBe('Last week');
    expect(dayHeading('2026-11-02T10:00:00', now)).toBe('November');
    expect(dayHeading('2025-11-02T10:00:00', now)).toBe('November 2025');
    const runs = byDay(
      [card({ id: 3, at: '2026-12-19T09:00:00' }), card({ id: 2, at: '2026-12-19T08:00:00' }), card({ id: 1, at: '2026-12-18T08:00:00' })],
      now,
    );
    expect(runs.map((r) => [r.heading, r.cards.length])).toEqual([
      ['Today', 2],
      ['Yesterday', 1],
    ]);
  });
  it('relative times', () => {
    expect(relTime('2026-12-19T14:59:30', now)).toBe('just now');
    expect(relTime('2026-12-19T14:20:00', now)).toBe('40 min ago');
    expect(relTime('2026-12-17T10:00:00', now)).toBe('2 days ago');
  });
  it("doesn't repeat a card on the next page", () => {
    const a = [card({ id: 5, ids: [5, 4] })];
    const out = appendPage(a, { cards: [card({ id: 4, ids: [4] }), card({ id: 3, ids: [3] })] });
    expect(out.map((c) => c.id)).toEqual([5, 3]);
  });
});

describe('reactions and badges', () => {
  it('toggles mine, counting', () => {
    const c = card({ reactions: { fire: 2 }, mine: [] });
    const on = toggleReaction(c, 'fire');
    expect(on.reactions.fire).toBe(3);
    expect(on.mine).toEqual(['fire']);
    const off = toggleReaction(toggleReaction(c, 'heart'), 'heart');
    expect(off.reactions.heart).toBeUndefined();
    expect(off.mine).toEqual([]);
  });
  it('not on my own cards or friendships', () => {
    expect(reactable(card({ actor: me }), 1)).toBe(false);
    expect(reactable(card({ kind: 'friends', other: me }), 1)).toBe(false);
    expect(reactable(card({}), 1)).toBe(true);
  });
  it('caps the badge', () => {
    expect(badge(0)).toBe('');
    expect(badge(4)).toBe('4');
    expect(badge(12)).toBe('9+');
  });
});

describe('reasons', () => {
  it('in words', () => {
    expect(reasonText({ kind: 'friend_favs', people: [sam], count: 1 })).toBe('Sam loves it');
    expect(reasonText({ kind: 'friend_favs', people: [sam, ana, ben], count: 5 })).toBe('Sam, Ana and 3 others love it');
    expect(reasonText({ kind: 'friend_practice', people: [sam, ana], count: 2 })).toBe('Sam and Ana are practicing it');
    expect(reasonText({ kind: 'top_artist', artist: 'Oasis', count: 4 })).toBe('You play 4 songs by Oasis');
    expect(reasonText({ kind: 'fav_artist', artist: 'Oasis' })).toBe('You love Oasis');
    expect(reasonText({ kind: 'chords_known', count: 4 })).toBe('Uses only chords you know');
    expect(reasonText({ kind: 'one_new_chord', chord: 'F#m' })).toBe('Just one new chord: F#m');
    expect(reasonText({ kind: 'source', people: [sam] })).toBe("From Sam's library");
    expect(reasonText({ kind: 'source', group: { id: 1, name: 'Benchers', emoji: '', color: '' } })).toBe("In Benchers' library");
    const gig = reasonText(
      { kind: 'gig', setlist: { id: 1, name: 'Xmas', gig_date: '2026-12-24', venue: '', song_count: 3 }, group: { id: 1, name: 'Benchers', emoji: '', color: '' } },
      new Date('2026-12-19T12:00:00'),
    );
    expect(gig).toMatch(/^On Benchers' setlist Xmas for /);
  });
  it('leads with the strongest, source last', () => {
    const r = { reasons: [{ kind: 'friend_favs', people: [sam], count: 1 }, { kind: 'chords_known' }, { kind: 'source', people: [sam] }] } as Rec;
    expect(recReasons(r)).toEqual({ lead: 'Sam loves it', more: ['Uses only chords you know'], source: "From Sam's library" });
    const only = { reasons: [{ kind: 'source', people: [ana] }] } as Rec;
    expect(recReasons(only)).toEqual({ lead: "From Ana's library", more: [], source: '' });
  });
});

describe('people', () => {
  it('names', () => {
    expect(names([])).toBe('');
    expect(names([sam])).toBe('Sam');
    expect(names([sam, ana])).toBe('Sam and Ana');
    expect(names([sam, ana, ben])).toBe('Sam, Ana and 1 other');
  });
  it('friend buttons and suggestion reasons', () => {
    expect(friendAction('none').act).toBe('request');
    expect(friendAction('incoming').label).toBe('Accept');
    expect(friendAction('outgoing').act).toBe('cancel');
    expect(friendAction('self').act).toBeNull();
    expect(suggestionWhy('band', [{ name: 'Benchers' }])).toBe('In Benchers with you');
    expect(suggestionWhy('invited', [])).toBe('You invited them');
  });
});
