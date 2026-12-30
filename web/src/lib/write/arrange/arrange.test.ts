import { describe, expect, it } from 'vitest';
import { parseTimeSig } from '../../strum';
import { draftContent, played } from '../content';
import { JamClock } from '../jam/clock';
import { barEvents, drumOptions, energyPattern, resolvePattern, tempoMapOf, timeline, TPC } from '../jam/plan';
import { migrateStructure, type DraftStructure, type Section } from '../types';
import { duplicateItems, insertItem, itemsOf, materialize, moveItem, removeItems, sectionAdded, sectionRemoved, shapeEnergy, splitItem, suggestedEnergy } from './arrangement';
import { cellFactor, clockLabel, TempoMap } from './tempo';

const ts = parseTimeSig;
const sec = (p: Partial<Section>): Section => ({ id: 'a', name: '', kind: 'verse', repeat: 1, chords: [], lyrics: [], ...p });
const bars = (n: number, c = 'G') => Array.from({ length: n }, () => [c, '', '', '']);

describe('tempo map', () => {
  it('steady 4/4 at 120: half a second a beat, two seconds a bar', () => {
    const m = new TempoMap(Array.from({ length: 4 }, () => ({ cells: 4, ts: ts('4/4'), bpm0: 120, bpm1: 120 })));
    expect(m.total).toBeCloseTo(8, 12);
    expect(m.secondsAt(1)).toBeCloseTo(2, 12);
    expect(m.secondsAt(2, 6)).toBeCloseTo(4.25, 12);
    expect(m.positionAt(4.25)).toEqual({ bar: 2, tick: expect.closeTo(6, 9) });
    expect(m.cellDur(0, 0)).toBeCloseTo(0.5, 12);
  });

  it('counts dotted quarters in 6/8 and eighths in 7/8', () => {
    expect(cellFactor(ts('6/8'))).toBe(20);
    expect(cellFactor(ts('7/8'))).toBe(60);
    // 6/8 at 60 (dotted quarters): a bar is two beats, two seconds.
    expect(new TempoMap([{ cells: 6, ts: ts('6/8'), bpm0: 60, bpm1: 60 }]).total).toBeCloseTo(2, 12);
    // 7/8 at 120 eighths: 3.5 seconds.
    expect(new TempoMap([{ cells: 7, ts: ts('7/8'), bpm0: 120, bpm1: 120 }]).total).toBeCloseTo(3.5, 12);
  });

  it('a ritardando takes the logarithmic time, and positions invert it', () => {
    // One 4/4 bar slowing evenly 120 → 60 over its 48 ticks.
    const m = new TempoMap([{ cells: 4, ts: ts('4/4'), bpm0: 120, bpm1: 60 }]);
    const k = 60 / TPC;
    const s = (60 - 120) / 48;
    const exact = (k / s) * Math.log((120 + s * 48) / 120); // = 4 ln 2 · …
    expect(m.total).toBeCloseTo(exact, 12);
    expect(m.total).toBeCloseTo(4 * Math.LN2 * 1, 9); // 2 s at 120, 4 s at 60: in between, 4 ln 2
    expect(m.total).toBeGreaterThan(2);
    expect(m.total).toBeLessThan(4);
    for (const t of [0, 7, 24, 33, 47]) {
      const sec = m.secondsAt(0, t);
      expect(m.positionAt(sec).tick).toBeCloseTo(t, 9);
    }
    expect(m.bpmAt(0, 24)).toBe(90);
    // Cells get longer as it slows.
    expect(m.cellDur(0, 3)).toBeGreaterThan(m.cellDur(0, 0));
  });

  it('a held bar lasts twice as long; past the end runs on at the last tempo', () => {
    const m = new TempoMap([
      { cells: 4, ts: ts('4/4'), bpm0: 60, bpm1: 60 },
      { cells: 4, ts: ts('4/4'), bpm0: 60, bpm1: 60, stretch: 2 },
    ]);
    expect(m.seconds(1, 2)).toBeCloseTo(8, 12);
    expect(m.secondsAt(3)).toBeCloseTo(16, 12);
    expect(clockLabel(187.4)).toBe('3:07');
  });
});

describe('arrangement', () => {
  const st = (): DraftStructure => ({
    v: 2,
    sections: [sec({ id: 'v', kind: 'verse', chords: bars(2) }), sec({ id: 'c', kind: 'chorus', chords: bars(2, 'C') }), sec({ id: 'b', kind: 'bridge', chords: bars(1, 'Em') })],
  });

  it('absent means the sections in order; materialize writes that down', () => {
    const s = st();
    expect(itemsOf(s).map((i) => i.section)).toEqual(['v', 'c', 'b']);
    expect(s.arrangement).toBeUndefined();
    materialize(s);
    expect(s.arrangement!.map((i) => i.id)).toEqual(['v', 'c', 'b']);
    // Written down with the energy each kind suggests.
    expect(s.arrangement!.map((i) => i.energy)).toEqual([2, 4, 3]);
  });

  it('expands repeats, transposes, carries tempo and time signature on', () => {
    const s = st();
    s.arrangement = [
      { id: 'i1', section: 'v' },
      { id: 'i2', section: 'c', repeat: 2, tempo: 100 },
      { id: 'i3', section: 'v', transpose: 2, ts: '3/4' },
      { id: 'i4', section: 'c', label: 'last', hold: true },
    ];
    const tl = timeline(s, '4/4', 80);
    expect(tl.length).toBe(2 + 4 + 2 + 2);
    expect(tl.map((b) => b.bpm0)).toEqual([80, 80, 100, 100, 100, 100, 100, 100, 100, 100]);
    expect(tl[6].ts).toEqual(ts('3/4'));
    expect(tl[6].cells).toBe(3);
    expect(tl[6].chords[0]).toBe('A');
    expect(tl[8].ts).toEqual(ts('3/4')); // carried on
    expect(tl[9].hold).toBe(true);
    expect(tl[9].stretch).toBe(2);
    expect(tl.filter((b) => b.first).map((b) => b.instId)).toEqual(['i1', 'i2', 'i3', 'i4']);
    const map = tempoMapOf(tl);
    // 2 bars at 80 (3 s each), 4 at 100 (2.4 s), 2 of 3/4 at 100 (1.8 s), 1 of 3/4, 1 held (3.6 s).
    expect(map.total).toBeCloseTo(6 + 9.6 + 3.6 + 1.8 + 3.6, 9);
  });

  it('a gradual change slows evenly over its last bars, then holds', () => {
    const s = st();
    s.arrangement = [
      { id: 'i1', section: 'v', ramp: { to: 60, bars: 1 } },
      { id: 'i2', section: 'c' },
    ];
    const tl = timeline(s, '4/4', 120);
    expect(tl.map((b) => [b.bpm0, b.bpm1])).toEqual([
      [120, 120],
      [120, 60],
      [60, 60],
      [60, 60],
    ]);
  });

  it('edits: insert, duplicate, move, remove, split, and follows the Write view', () => {
    const s = st();
    insertItem(s, 3, 'c', { label: 'last' });
    expect(s.arrangement!.map((i) => i.section)).toEqual(['v', 'c', 'b', 'c']);
    const [copy] = duplicateItems(s, [0]);
    expect(copy).toBe(1);
    expect(new Set(s.arrangement!.map((i) => i.id)).size).toBe(5);
    moveItem(s, 1, 4);
    expect(s.arrangement!.map((i) => i.section)).toEqual(['v', 'c', 'b', 'c', 'v']);
    removeItems(s, [4]);
    sectionAdded(s, 'o', 'c');
    expect(s.arrangement!.map((i) => i.section)).toEqual(['v', 'c', 'b', 'c', 'o']);
    sectionRemoved(s, 'o');
    expect(s.arrangement!.length).toBe(4);
    // A repeat splits between repeats; the ending goes with the second half.
    s.arrangement![1] = { ...s.arrangement![1], repeat: 4, stop: true, tempo: 90 };
    expect(splitItem(s, 1, 4)).toBe(true);
    expect(s.arrangement!.slice(1, 3).map((i) => [i.repeat, !!i.stop, i.tempo])).toEqual([
      [2, false, 90],
      [2, true, undefined],
    ]);
    // A single pass splits its section in two.
    const before = played(s).reduce((n, p) => n + p.repeat * Math.max(1, p.src.chords.length), 0);
    expect(splitItem(s, 0, 1)).toBe(true);
    const after = played(s).reduce((n, p) => n + p.repeat * Math.max(1, p.src.chords.length), 0);
    expect(after).toBe(before);
    expect(s.sections.length).toBe(4);
  });

  it('suggests energy from the kind of section, the last chorus highest', () => {
    const s = st();
    s.arrangement = [
      { id: 'a', section: 'v' },
      { id: 'b', section: 'c' },
      { id: 'c', section: 'b' },
      { id: 'd', section: 'c' },
    ];
    expect([...suggestedEnergy(s).values()]).toEqual([2, 4, 3, 5]);
    s.arrangement[0].energy = 1;
    shapeEnergy(s);
    expect(s.arrangement.map((i) => i.energy)).toEqual([1, 4, 3, 5]);
  });

  it('migrates v1: a riff becomes the first of the riffs; the text is unchanged', () => {
    const v1 = {
      v: 1,
      sections: [sec({ id: 'v', chords: bars(1), riff: { inst: 'guitar', tuning: [40, 45, 50, 55, 59, 64], capo: 0, cells: 4, den: 4, bars: 1, notes: [{ start: 0, dur: 12, midi: 40, vel: 100, string: 6, fret: 0 }] } } as never)],
    } as unknown as DraftStructure;
    const v2 = migrateStructure(v1);
    expect(v2.v).toBe(2);
    expect(v2.sections[0].riffs?.length).toBe(1);
    expect((v2.sections[0] as { riff?: unknown }).riff).toBeUndefined();
    expect(draftContent(v1)).toBe(draftContent(v2));
  });
});

describe('the jam over the arrangement', () => {
  const s: DraftStructure = {
    v: 2,
    sections: [sec({ id: 'v', kind: 'verse', chords: bars(2) }), sec({ id: 'c', kind: 'chorus', chords: bars(2, 'C') })],
    arrangement: [
      { id: 'v1', section: 'v' },
      { id: 'c1', section: 'c' },
      { id: 'c2', section: 'c', energy: 5, jam: { drums: 'half', mute: ['keys'] } },
    ],
  };

  it('energy picks patterns; the instance overrides the section, the section the song', () => {
    expect(energyPattern('bass', 1, 'eighths', ts('4/4'))).toBe('root');
    expect(energyPattern('bass', 5, 'root', ts('4/4'))).toBe('octave');
    const tl = timeline(s, '4/4', 100);
    expect(resolvePattern('drums', tl[4], undefined, ts('4/4'), 'straight')).toBe('half');
    // Unset energy plays as written (density 3); arranged, each time gets its kind's.
    expect(drumOptions(tl[0], undefined).density).toBe(3);
    expect(drumOptions(tl[4], undefined).density).toBe(5);
    const shaped = structuredClone(s);
    shapeEnergy(shaped);
    const tl2 = timeline(shaped, '4/4', 100);
    expect([0, 2, 4].map((i) => drumOptions(tl2[i], undefined).density)).toEqual([2, 4, 5]);
    // A crash on the downbeat after the first section, and at energy 5.
    expect(drumOptions(tl[0], undefined).crash).toBe(false);
    expect(drumOptions(tl[2], undefined).crash).toBe(true);
    const ctx = { ts: ts('4/4'), feel: 'straight' as const, jam: undefined, click: false };
    expect(barEvents(tl[4], ctx).some((e) => e.part === 'keys')).toBe(false);
    // Energy 4 brings the piano in (keys are off as written); this time's mute takes it out.
    expect(barEvents(tl[2], ctx).some((e) => e.part === 'keys')).toBe(false);
    expect(barEvents(tl2[2], ctx).some((e) => e.part === 'keys')).toBe(true);
  });

  it('a stop plays the downbeat only; a hold rings it', () => {
    const st2: DraftStructure = { ...s, arrangement: [{ id: 'x', section: 'v', stop: true }] };
    const tl = timeline(st2, '4/4', 100);
    const ctx = { ts: ts('4/4'), feel: 'straight' as const, jam: undefined, click: false };
    const ev = barEvents(tl[1], ctx).filter((e) => e.part !== 'click' && !(e.part === 'guitar' && !e.chord));
    expect(ev.length).toBeGreaterThan(0);
    expect(ev.every((e) => e.tick === 0)).toBe(true);
  });

  it('the clock stays on the tempo map over 240 bars of tempo and meter changes', () => {
    const many: DraftStructure = {
      v: 2,
      sections: [sec({ id: 'v', chords: bars(4) }), sec({ id: 'w', chords: [['D', '', ''], ['A', '', '']] })],
      arrangement: Array.from({ length: 80 }, (_, i) =>
        i % 2 ? { id: 'w' + i, section: 'w', ts: '3/4', tempo: 70 + (i % 9) * 10 } : { id: 'v' + i, section: 'v', ts: '4/4', ramp: { to: 60 + (i % 7) * 15, bars: 2 } },
      ),
    };
    const tl = timeline(many, '4/4', 100);
    expect(tl.length).toBe(240);
    const map = tempoMapOf(tl);
    const clock = new JamClock({ cells: (b) => tl[b].cells, next: (b) => (b + 1 < tl.length ? b + 1 : null), cellSeconds: (b, c) => map.cellDur(b, c) }, 0, 0);
    const cells = [];
    for (let got = clock.take(1e9); got.length; got = clock.take(1e9)) cells.push(...got);
    expect(cells.length).toBe(tl.reduce((n, b) => n + b.cells, 0));
    const sr = 48000;
    let worst = 0;
    for (const c of cells) worst = Math.max(worst, Math.abs(c.time - map.secondsAt(c.bar, c.cell * TPC)) * sr);
    expect(worst).toBeLessThan(0.01); // well under a sample
  });
});
