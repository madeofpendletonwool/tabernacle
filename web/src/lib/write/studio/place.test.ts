import { describe, expect, it } from 'vitest';
import { removeItems, splitItem } from '../arrange/arrangement';
import { tempoMapOf, timeline } from '../jam/plan';
import type { DraftStructure, Region, Section, Track } from '../types';
import * as P from './place';

const section = (id: string, bars: number): Section => ({ id, kind: 'verse', name: id, repeat: 1, chords: Array.from({ length: bars }, () => ['C']), lyrics: [], notes: '' }) as unknown as Section;
const song = (extra: Partial<DraftStructure> = {}): DraftStructure =>
  ({ v: 2, sections: [section('a', 4), section('b', 4)], tracks: [{ id: 't1', name: '', kind: 'vocal', vol: 1, pan: 0, regions: [] }], ...extra }) as DraftStructure;
const place = (st: DraftStructure, bpm = 120, ts = '4/4') => {
  const tl = timeline(st, ts, bpm);
  return P.placeOf(tl, tempoMapOf(tl));
};
const T = (st: DraftStructure): Track => st.tracks![0];
const region = (o: Partial<Region>): Region => ({ id: 'r1', item: 'a', bar: 0, tick: 0, dur: 4, takes: [{ take: 'k1', at: 0 }], pick: 0, ...o });
const spans = (st: DraftStructure, p: P.Place) => P.spansOf(T(st), p).map((s) => [+s.a.toFixed(4), +s.b.toFixed(4), s.r.takes[s.r.pick].take, +s.r.takes[s.r.pick].at.toFixed(4)]);

describe('placing audio against the tempo map', () => {
  it('round trips any time to the microsecond, also past the end', () => {
    for (const [bpm, ts] of [[120, '4/4'], [97.3, '4/4'], [73, '6/8'], [141, '7/8']] as const) {
      const p = place(song(), bpm, ts);
      for (const s of [0, 0.0004, 0.37, 3.99999, 4, 7.7123, p.map.total - 1e-5, p.map.total, p.map.total + 3.21]) {
        const pos = P.positionOf(p, s)!;
        expect(P.secondsOf(p, pos)!).toBeCloseTo(s, 5);
        expect(pos.tick).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('through tempo changes: a ramp and a slower section', () => {
    const st = song({ arrangement: [{ id: 'i1', section: 'a', tempo: 100, ramp: { to: 140, bars: 2 } }, { id: 'i2', section: 'b', tempo: 80 }] } as unknown as Partial<DraftStructure>);
    const p = place(st);
    for (let s = 0; s < p.map.total + 2; s += 0.317) expect(P.secondsOf(p, P.positionOf(p, s)!)!).toBeCloseTo(s, 5);
  });

  it('a new tempo moves the start with its bar and leaves the length alone', () => {
    const st = song();
    T(st).regions = [region({ item: 'b', bar: 1, tick: 12, ms: 5, dur: 1.5 })];
    expect(P.spansOf(T(st), place(st, 120))[0]).toMatchObject({ a: 10.505, b: 12.005 });
    expect(P.spansOf(T(st), place(st, 60))[0].a).toBeCloseTo(21.005);
    expect(P.spansOf(T(st), place(st, 60))[0].b).toBeCloseTo(22.505);
  });

  it('moves with its section; a split keeps it in place; a section gone takes it along', () => {
    const st = song({ arrangement: [{ id: 'i1', section: 'a' }, { id: 'i2', section: 'b' }] } as unknown as Partial<DraftStructure>);
    T(st).regions = [region({ item: 'i1', bar: 3 }), region({ id: 'r2', item: 'i2', bar: 2 })];
    st.arrangement!.reverse();
    expect(spans(st, place(st)).map((x) => x[0])).toEqual([4, 14]);
    const before = spans(st, place(st));
    splitItem(st, 0, 1);
    expect(spans(st, place(st))).toEqual(before);
    removeItems(st, [0]);
    expect(st.tracks![0].regions.length).toBe(2);
    removeItems(st, [0]);
    expect(st.tracks![0].regions.map((r) => r.item)).toEqual(['i1']);
  });

  it('snaps to bars, beats (dotted ones in 6/8) or nothing', () => {
    const p = place(song());
    expect(P.snapSec(p, 1.2, 'bar')).toBe(2);
    expect(P.snapSec(p, 0.9, 'bar')).toBe(0);
    expect(P.snapSec(p, 1.2, 'beat')).toBe(1);
    expect(P.snapSec(p, 1.23, 'off')).toBe(1.23);
    expect(P.snapSec(p, 17.1, 'beat')).toBeCloseTo(17);
    const six = place(song(), 60, '6/8');
    const bar = six.map.secondsAt(1);
    expect(P.snapSec(six, bar * 0.4, 'beat')).toBeCloseTo(bar / 2);
  });
});

describe('slicing a recording', () => {
  const base = { take: 'k', fileStart: 9, latency: 0.05, a: 4, b: 8, loop: false };
  it('takes the round trip off: what was played at the start of the range is what starts the region', () => {
    // Bar at song second 4 sounded at clock 10; the note played with it was captured at 10.05: 1.05 s into the file.
    const r = P.slicePasses({ ...base, stop: 14.3, passes: [{ t: 10, sec: 4 }] });
    expect(r).toEqual({ lanes: [{ take: 'k', at: 1.05 }], pick: 0, b: 8 });
  });
  it('punching in after a run-up from an earlier bar', () => {
    expect(P.slicePasses({ ...base, stop: 20, passes: [{ t: 10, sec: 2 }] }).lanes[0].at).toBeCloseTo(3.05);
  });
  it('stopped early: as long as was captured', () => {
    expect(P.slicePasses({ ...base, stop: 11.55, passes: [{ t: 10, sec: 4 }] }).b).toBeCloseTo(5.5);
    expect(P.slicePasses({ ...base, stop: 10.01, passes: [{ t: 10, sec: 4 }] }).lanes).toEqual([]);
  });
  it('a loop: a take a pass, the last whole one picked, a false start at the end left out', () => {
    const passes = [0, 1, 2, 3].map((k) => ({ t: 10 + 4 * k, sec: 4 }));
    const r = P.slicePasses({ ...base, loop: true, stop: 22.05 + 0.4, passes });
    expect(r.lanes.map((l) => l.at)).toEqual([1.05, 5.05, 9.05]);
    expect(r.pick).toBe(2);
    const half = P.slicePasses({ ...base, loop: true, stop: 22.05 + 2, passes });
    expect(half.lanes).toHaveLength(4);
    expect(half.pick).toBe(2);
  });
});

describe('laying takes and comping', () => {
  const lay = (st: DraftStructure, a: number, b: number, take: string, at = 0) => P.layTakes(st, place(st), 't1', a, b, [{ take, at }], 0);

  it('an empty stretch gets a region; recording over it adds a take and loses nothing', () => {
    const st = song();
    lay(st, 2, 6, 'k1', 0.5);
    lay(st, 2, 6, 'k2', 0.25);
    expect(T(st).regions).toHaveLength(1);
    expect(T(st).regions[0]).toMatchObject({ item: 'a', bar: 1, dur: 4, pick: 1, takes: [{ take: 'k1', at: 0.5 }, { take: 'k2', at: 0.25 }] });
  });

  it('a punch cuts what is under it, and only the middle plays the new take', () => {
    const st = song();
    lay(st, 0, 8, 'k1');
    lay(st, 3, 5, 'k2', 1);
    expect(spans(st, place(st))).toEqual([[0, 3, 'k1', 0], [3, 5, 'k2', 1], [5, 8, 'k1', 5]]);
    expect(new Set(T(st).regions.map((r) => r.group)).size).toBe(1);
    // The old take is still there under the punch, in step.
    expect(T(st).regions.find((r) => r.takes.length === 2)!.takes[0]).toEqual({ take: 'k1', at: 3 });
  });

  it('over the end of a region: the rest is new', () => {
    const st = song();
    lay(st, 0, 4, 'k1');
    lay(st, 2, 7, 'k2', 0.1);
    expect(spans(st, place(st))).toEqual([[0, 2, 'k1', 0], [2, 4, 'k2', 0.1], [4, 7, 'k2', 2.1]]);
    const pieces = P.playPieces(T(st), place(st));
    expect(pieces.map((x) => x.take)).toEqual(['k1', 'k2']); // the join in k2 isn't one to the ear
  });

  it('comps bar by bar and joins up what agrees again', () => {
    const st = song();
    P.layTakes(st, place(st), 't1', 0, 8, [{ take: 'k', at: 1 }, { take: 'k', at: 9 }, { take: 'k', at: 17 }], 2);
    const p = place(st);
    const id = T(st).regions[0].id;
    const rows = P.takeRows(P.groupSpans(T(st), p, T(st).regions[0]));
    expect(rows.map((r) => [r.key, r.pass, r.passes])).toEqual([['k#0', 0, 3], ['k#1', 1, 3], ['k#2', 2, 3]]);
    P.compRange(st, p, id, 2, 4, 'k#0');
    expect(spans(st, p)).toEqual([[0, 2, 'k', 17], [2, 4, 'k', 3], [4, 8, 'k', 21]]);
    P.compRange(st, p, id, 0, 2, 'k#0');
    expect(spans(st, p)).toEqual([[0, 4, 'k', 1], [4, 8, 'k', 21]]);
    P.compRange(st, p, id, 0, 8, 'k#1');
    expect(spans(st, p)).toEqual([[0, 8, 'k', 9]]);
  });

  it('never more takes than the server allows, the picked one kept', () => {
    const st = song();
    for (let i = 0; i < 40; i++) lay(st, 0, 4, 'k' + i);
    expect(T(st).regions[0].takes).toHaveLength(P.MAX_REGION_TAKES);
    expect(T(st).regions[0].takes[T(st).regions[0].pick].take).toBe('k39');
  });

  it('dropping a recording leaves the others, still picked right', () => {
    const st = song();
    for (const k of ['k1', 'k2', 'k3']) lay(st, 0, 4, k);
    lay(st, 4, 6, 'k1');
    P.dropTake(st, 'k1');
    expect(T(st).regions).toHaveLength(1);
    expect(T(st).regions[0]).toMatchObject({ pick: 1, takes: [{ take: 'k2' }, { take: 'k3' }] });
  });
});

describe('what plays', () => {
  it('different takes crossfade over the cut at equal power; every moment is covered', () => {
    const st = song();
    T(st).regions = [region({ dur: 2, takes: [{ take: 'x', at: 0 }] }), region({ id: 'r2', bar: 1, dur: 2, takes: [{ take: 'y', at: 5 }] })];
    const [x, y] = P.playPieces(T(st), place(st));
    expect(x.t1 - y.t0).toBeCloseTo(P.CROSSFADE);
    expect(y.at).toBeCloseTo(5 - P.CROSSFADE / 2);
    for (let t = y.t0 + 1e-6; t < x.t1; t += 0.001) expect(P.pieceGain(x, t) ** 2 + P.pieceGain(y, t) ** 2).toBeCloseTo(1, 6);
  });
  it('the region on top is heard, the rest around it', () => {
    const st = song();
    T(st).regions = [region({ dur: 8 }), region({ id: 'r2', bar: 1, dur: 2, takes: [{ take: 'y', at: 0 }] })];
    const x = P.playPieces(T(st), place(st));
    expect(x.map((k) => k.take)).toEqual(['k1', 'y', 'k1']);
    expect(x[2].at).toBeCloseTo(4 - P.CROSSFADE / 2);
  });
  it('fades by hand are kept, gain in dB applied, muted regions left out, silence declicked', () => {
    const st = song();
    T(st).regions = [region({ dur: 4, fade_in: 1, gain: 6 }), region({ id: 'r2', item: 'b', mute: true })];
    const [x, ...rest] = P.playPieces(T(st), place(st));
    expect(rest).toEqual([]);
    expect(x.gain).toBeCloseTo(1.995, 2);
    expect(P.pieceGain(x, 0.5) / x.gain).toBeCloseTo(Math.SQRT1_2);
    expect(x.out).toEqual({ len: P.DECLICK, shape: 'lin' });
  });
});

describe('editing regions', () => {
  const one = () => {
    const st = song();
    T(st).regions = [region({ dur: 4, takes: [{ take: 'k', at: 1 }] })];
    return st;
  };
  it('trims both ends, not past the audio', () => {
    const st = one();
    const p = place(st);
    P.trimRegion(st, p, 'r1', 'start', 1.5);
    expect(spans(st, p)).toEqual([[1.5, 4, 'k', 2.5]]);
    P.moveRegion(st, p, 'r1', 5);
    P.trimRegion(st, p, 'r1', 'start', 0);
    expect(spans(st, p)).toEqual([[2.5, 7.5, 'k', 0]]);
    P.trimRegion(st, p, 'r1', 'end', 99, () => 6);
    expect(spans(st, p)).toEqual([[2.5, 8.5, 'k', 0]]);
  });
  it('splits, duplicates, cuts at sections, moves to another track, fades', () => {
    const st = one();
    const p = place(st);
    const id = P.splitRegion(st, p, 'r1', 2.3)!;
    expect(spans(st, p)).toEqual([[0, 2.3, 'k', 1], [2.3, 4, 'k', 3.3]]);
    expect(P.playPieces(T(st), p)).toHaveLength(1);
    expect(P.splitRegion(st, p, id, 9)).toBeNull();
    P.duplicateRegion(st, p, id);
    expect(spans(st, p)[2].slice(0, 2)).toEqual([4, 5.7]);
    P.addTrack(st, 'bass');
    P.moveRegion(st, p, id, 7, st.tracks![1].id);
    expect(P.cutAtSections(st, p, [id])).toBe(1);
    expect(st.tracks![1].regions.map((r) => [r.item, r.bar])).toEqual([['a', 3], ['b', 0]]);
    P.setFade(st, 'r1', 'in', 2);
    P.setFade(st, 'r1', 'out', 2);
    expect(T(st).regions[0].fade_out).toBeCloseTo(0.3);
  });
  it('undoing is the structure as it was: edits never touch what they were given a copy of', () => {
    const st = one();
    const before = JSON.stringify(st);
    const next = JSON.parse(before) as DraftStructure;
    const p = place(next);
    P.layTakes(next, p, 't1', 1, 2, [{ take: 'n', at: 0 }], 0);
    P.nudgeRegion(next, p, 'r1', 0.01);
    P.deleteRegions(next, ['r1']);
    expect(JSON.stringify(st)).toBe(before);
    expect(P.takesUsed(next)).toEqual(new Set(['k', 'n']));
  });
  it('eight tracks at most', () => {
    const st = song();
    for (let i = 0; i < 12; i++) P.addTrack(st, 'other');
    expect(st.tracks).toHaveLength(8);
  });
});

describe('audio recorded at another tempo', () => {
  it('is pointed out; at the same tempo, a moved region and a later loop pass are not', () => {
    const st = song();
    const p = place(st, 120);
    const rec = { tempo: P.tempoTrace(p.map, 0, 8, 1), at: 1, loop: 4 };
    const r = region({ dur: 4, takes: [{ take: 'k', at: 1 }] });
    expect(P.tempoNote(r, p, rec)).toBeNull();
    expect(P.tempoNote({ ...r, takes: [{ take: 'k', at: 13 }] }, p, rec)).toBeNull();
    expect(P.tempoNote(r, place(st, 100), rec)).toEqual({ was: 120, now: 100 });
    expect(P.tempoNote(r, p, undefined)).toBeNull();
  });
  it('follows a ramp', () => {
    const st = song({ arrangement: [{ id: 'a', section: 'a', tempo: 90, ramp: { to: 120, bars: 4 } }, { id: 'b', section: 'b' }] } as unknown as Partial<DraftStructure>);
    const p = place(st);
    const rec = { tempo: P.tempoTrace(p.map, 0, p.map.total, 0) };
    expect(P.tempoNote(region({ dur: 7 }), p, rec)).toBeNull();
    expect(P.tempoNote(region({ dur: 7 }), place(song()), rec)).not.toBeNull();
  });
});
