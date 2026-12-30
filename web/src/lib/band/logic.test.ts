import { describe, expect, it } from 'vitest';
import * as L from './logic';
import { visibleInvites, type LiveInvite } from './logic';
import {
  atLeaderSong,
  backoff,
  followHref,
  freshCue,
  hue,
  initials,
  mapPage,
  parseCode,
  prettyCode,
  scrollFraction,
  scrollTarget,
  wentBrowsing,
  type BandState,
} from './logic';

const st = (p: Partial<BandState> = {}): BandState => ({ pos: 2, song_id: 30, page: 0, pages: 1, scroll: 0, stage: false, transpose: 0, seq: 1, ...p });

describe('mapPage', () => {
  it('same page count: same page', () => {
    expect(mapPage(2, 4, 4)).toBe(2);
    expect(mapPage(9, 4, 4)).toBe(3);
  });
  it('different counts: same fraction, ends stay ends', () => {
    expect(mapPage(0, 4, 2)).toBe(0);
    expect(mapPage(3, 4, 2)).toBe(1); // last is last
    expect(mapPage(1, 3, 5)).toBe(2); // halfway is halfway
    expect(mapPage(2, 3, 6)).toBe(5);
    expect(mapPage(1, 5, 3)).toBe(1); // 0.25 of 2 → 0.5 → 1
  });
  it('single-page screens', () => {
    expect(mapPage(3, 4, 1)).toBe(0);
    expect(mapPage(0, 1, 3)).toBe(0);
  });
});

describe('backoff', () => {
  it('grows exponentially to a cap, with jitter', () => {
    const mid = () => 0.5;
    expect(backoff(0, mid)).toBe(1000);
    expect(backoff(1, mid)).toBe(2000);
    expect(backoff(3, mid)).toBe(8000);
    expect(backoff(10, mid)).toBe(30000);
    expect(backoff(2, () => 0)).toBe(3000);
    expect(backoff(2, () => 1)).toBe(5000);
  });
});

describe('following', () => {
  const user = { kind: 'user' as const, setlistId: 7 };
  const guest = { kind: 'guest' as const, token: 'tok' };

  it('knows when this device is on the leader song', () => {
    expect(atLeaderSong(st(), { pos: 2, songId: 30 })).toBe(true);
    expect(atLeaderSong(st(), { pos: 2, songId: 31 })).toBe(false); // setlist reordered
    expect(atLeaderSong(st(), { pos: 1, songId: 30 })).toBe(false);
    expect(atLeaderSong(st({ pos: -1 }), { pos: -1, songId: 0 })).toBe(false);
    expect(atLeaderSong(st(), null)).toBe(false);
  });

  it('goes to the leader song, in stage mode if already there', () => {
    expect(followHref(st(), null, user, false)).toBe('/song/30?setlist=7&i=2');
    expect(followHref(st(), { pos: 0, songId: 10 }, user, true)).toBe('/song/30?setlist=7&i=2&stage=1');
    expect(followHref(st(), null, guest, false)).toBe('/s/tok?i=2');
  });

  it('stays put when already there or the leader is not on a song', () => {
    expect(followHref(st(), { pos: 2, songId: 30 }, user, false)).toBeNull();
    expect(followHref(st({ pos: -1 }), null, user, false)).toBeNull();
  });

  it('tells browsing apart from being sent', () => {
    expect(wentBrowsing(st(), { pos: 0, songId: 10 }, null)).toBe(true);
    expect(wentBrowsing(st(), { pos: 2, songId: 30 }, null)).toBe(false);
    // Sent to song 2, but the leader moved on before it opened: not browsing.
    expect(wentBrowsing(st({ pos: 3, song_id: 40 }), { pos: 2, songId: 30 }, { pos: 2, songId: 30 })).toBe(false);
    // Leader not on a song yet: looking around is fine.
    expect(wentBrowsing(st({ pos: -1 }), { pos: 0, songId: 10 }, null)).toBe(false);
    expect(wentBrowsing(null, { pos: 0, songId: 10 }, null)).toBe(false);
  });
});

describe('cues', () => {
  it('shows each cue once, and never one replayed in a snapshot', () => {
    const cue = { id: 3, kind: 'countin' as const, at: 0 };
    expect(freshCue(cue, 2, true)).toBe(true);
    expect(freshCue(cue, 3, true)).toBe(false);
    expect(freshCue(cue, 0, false)).toBe(false);
    expect(freshCue(null, 0, true)).toBe(false);
  });
});

describe('scroll', () => {
  it('round-trips as a fraction', () => {
    expect(scrollFraction(500, 2000, 1000)).toBe(0.5);
    expect(scrollFraction(0, 800, 1000)).toBe(0);
    expect(scrollFraction(5000, 2000, 1000)).toBe(1);
    expect(scrollTarget(0.5, 3000, 1000)).toBe(1000);
    expect(scrollTarget(2, 3000, 1000)).toBe(2000);
    expect(scrollTarget(0.5, 500, 1000)).toBe(0);
  });
});

describe('codes and names', () => {
  it('parses typed codes and links', () => {
    expect(parseCode('abc234')).toBe('ABC234');
    expect(parseCode(' ABC 234 ')).toBe('ABC234');
    expect(parseCode('abc-234')).toBe('ABC234');
    expect(parseCode('https://band.example/join/QWE789')).toBe('QWE789');
    expect(parseCode('ABO234')).toBeNull(); // no O, 0, I or 1 in codes
    expect(parseCode('ABC23')).toBeNull();
    expect(prettyCode('ABC234')).toBe('ABC 234');
  });
  it('makes initials and stable colors', () => {
    expect(initials('Alex Smith')).toBe('AS');
    expect(initials('bob')).toBe('B');
    expect(initials('Sam (guest)')).toBe('S');
    expect(initials('  ')).toBe('?');
    expect(hue('u1')).toBe(hue('u1'));
    expect(hue('u1')).not.toBe(hue('u2'));
  });
});

describe('count-in tempo', () => {
  it("uses the song's BPM, else 80", () => {
    expect(L.countInBeatMs({ bpm: 120 })).toBe(500);
    expect(L.countInBeatMs({})).toBe(750);
    expect(L.countInBeatMs({ bpm: 5 })).toBe(750);
    expect(L.countInBeatMs(null)).toBe(750);
    expect(L.cueShowMs({ id: 1, kind: 'countin', at: 0, bpm: 120 })).toBe(2400);
    expect(L.cueShowMs({ id: 1, kind: 'next', at: 0 })).toBe(4500);
  });
});

describe('live band invites', () => {
  const inv = (sid: string): LiveInvite => ({
    session_id: sid,
    setlist_id: 1,
    setlist_name: 'Gig',
    leader_name: 'Ann',
    group: { id: 1, name: 'H', emoji: '', color: '' },
    connected: 1,
  });
  it('hides dismissed ones and the session I am in', () => {
    const live = [inv('a'), inv('b'), inv('c')];
    expect(visibleInvites(live, new Set(['b']), 'c').map((l) => l.session_id)).toEqual(['a']);
    expect(visibleInvites(live, new Set(), null)).toHaveLength(3);
  });
});
