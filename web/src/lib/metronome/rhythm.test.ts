import { describe, expect, it } from 'vitest';
import {
  clicksUntil,
  cycleAccent,
  dragBpm,
  fitAccents,
  meterFor,
  meterLayout,
  startCursor,
  tempoName,
  trainerBpm,
  type Click,
  type Cursor,
  type Rhythm,
} from './rhythm';
import { TapTempo } from '../tempo';

const r44: Rhythm = { bpm: 120, beats: 4, subdivision: 1, accents: ['accent', 'normal', 'normal', 'normal'] };

/** Run a fake audio clock: ask for clicks every `tick` s with `lookahead`, as the player does. */
function run(rhythmFor: (bar: number) => Rhythm, seconds: number, opts: { start?: number; countIn?: number; tick?: number; lookahead?: number } = {}) {
  const start = opts.start ?? 0.1;
  let cursor: Cursor = startCursor(start, opts.countIn ?? 0);
  const all: Click[] = [];
  const tick = opts.tick ?? 0.025;
  for (let now = 0; now < seconds; now += tick + (Math.sin(now * 37) + 1) * 0.01 /* a late timer */) {
    const out = clicksUntil(cursor, rhythmFor, now + (opts.lookahead ?? 0.15));
    all.push(...out.clicks);
    cursor = out.cursor;
  }
  return all;
}

describe('metronome scheduling', () => {
  it('puts beats exactly 60/bpm apart, however unevenly the timer fires', () => {
    const clicks = run(() => r44, 10);
    expect(clicks.length).toBeGreaterThan(19);
    clicks.forEach((c, i) => {
      expect(c.time).toBeCloseTo(0.1 + i * 0.5, 9);
      expect(c.beat).toBe(i % 4);
      expect(c.bar).toBe(Math.floor(i / 4));
    });
    // No click twice, none missed.
    expect(new Set(clicks.map((c) => c.time.toFixed(6))).size).toBe(clicks.length);
  });

  it('accents the first beat and silences muted beats', () => {
    const r: Rhythm = { ...r44, accents: ['accent', 'normal', 'mute', 'accent'] };
    const clicks = run(() => r, 4.05);
    expect(clicks.slice(0, 8).map((c) => c.sound)).toEqual(['down', 'beat', null, 'accent', 'down', 'beat', null, 'accent']);
  });

  it('subdivides each beat: eighths, triplets, sixteenths', () => {
    for (const subdivision of [2, 3, 4]) {
      const clicks = run(() => ({ ...r44, bpm: 90, subdivision }), 3);
      const step = 60 / 90 / subdivision;
      clicks.forEach((c, i) => {
        expect(c.time).toBeCloseTo(0.1 + i * step, 9);
        expect(c.sub).toBe(i % subdivision);
        expect(c.beat).toBe(Math.floor(i / subdivision) % 4);
      });
      expect(clicks.slice(0, subdivision + 1).map((c) => c.sound)).toEqual(['down', ...Array(subdivision - 1).fill('sub'), 'beat']);
    }
  });

  it('keeps a muted beat silent, subdivisions included', () => {
    const r: Rhythm = { ...r44, subdivision: 2, accents: ['accent', 'mute', 'normal', 'normal'] };
    expect(run(() => r, 1.2).slice(0, 4).map((c) => c.sound)).toEqual(['down', 'sub', null, null]);
  });

  it('counts in for whole bars first, every beat sounding, then starts at bar 0', () => {
    const r: Rhythm = { ...r44, subdivision: 2, accents: ['accent', 'mute', 'normal', 'normal'] };
    const clicks = run(() => r, 6, { countIn: 1 });
    const countIn = clicks.filter((c) => c.countIn);
    expect(countIn.map((c) => c.sound)).toEqual(['down', 'beat', 'beat', 'beat']);
    expect(countIn.map((c) => c.bar)).toEqual([-1, -1, -1, -1]);
    expect(countIn[3].time).toBeCloseTo(0.1 + 1.5, 9);
    const first = clicks[4];
    expect(first).toMatchObject({ bar: 0, beat: 0, sub: 0, sound: 'down', countIn: false });
    expect(first.time).toBeCloseTo(0.1 + 2, 9);
    expect(clicks[5].time).toBeCloseTo(0.1 + 2.25, 9); // subdivisions start after the count-in
  });

  it('applies a tempo change from the next click', () => {
    let bpm = 60;
    let cursor = startCursor(0);
    const a = clicksUntil(cursor, () => ({ ...r44, bpm }), 2.5); // 0, 1, 2
    expect(a.clicks.map((c) => c.time)).toEqual([0, 1, 2]);
    bpm = 120;
    cursor = a.cursor;
    const b = clicksUntil(cursor, () => ({ ...r44, bpm }), 4.1);
    expect(b.clicks.map((c) => c.time)).toEqual([3, 3.5, 4]);
  });

  it('copes with the meter changing mid-bar', () => {
    let beats = 4;
    const a = clicksUntil(startCursor(0), () => ({ ...r44, beats, accents: [] }), 1.9); // beats 0..3
    beats = 3;
    const b = clicksUntil(a.cursor, () => ({ ...r44, beats, accents: [] }), 3.4);
    expect([...a.clicks, ...b.clicks].map((c) => `${c.bar}.${c.beat}`)).toEqual(['0.0', '0.1', '0.2', '0.3', '1.0', '1.1', '1.2']);
  });

  it('stays exact over a long run', () => {
    const out = clicksUntil(startCursor(0), () => ({ ...r44, bpm: 300, subdivision: 4 }), 3600);
    const last = out.clicks[out.clicks.length - 1];
    expect(out.clicks.length).toBeLessThanOrEqual(2048); // never runs away
    expect(last.time).toBeCloseTo((out.clicks.length - 1) * 0.05, 6);
  });
});

describe('speed trainer', () => {
  const t = { on: true, step: 5, every: 2, max: 110 };
  it('adds BPM every N bars up to the target', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 7, 8, 20].map((b) => trainerBpm(100, t, b))).toEqual([100, 100, 105, 105, 110, 110, 110, 110, 110, 110]);
    expect(trainerBpm(100, { ...t, on: false }, 10)).toBe(100);
    expect(trainerBpm(100, t, -1)).toBe(100); // count-in
  });
  it('speeds the clicks up at bar lines', () => {
    const clicks = run((bar) => ({ ...r44, bpm: trainerBpm(60, { on: true, step: 60, every: 1, max: 120 }, bar) }), 8);
    const gaps = clicks.slice(1, 10).map((c, i) => +(c.time - clicks[i].time).toFixed(6));
    expect(gaps).toEqual([1, 1, 1, 1, 0.5, 0.5, 0.5, 0.5, 0.5]);
  });
});

describe('meters and accents', () => {
  it('lays out simple, compound and odd meters', () => {
    expect(meterLayout('4/4')).toEqual({ beats: 4, unit: '♩', subdivision: 1, accents: ['accent', 'normal', 'normal', 'normal'] });
    expect(meterLayout('3/4').beats).toBe(3);
    expect(meterLayout('6/8')).toMatchObject({ beats: 2, unit: '♩.', subdivision: 3 });
    expect(meterLayout('12/8').beats).toBe(4);
    expect(meterLayout('6/8', 'eighth').accents).toEqual(['accent', 'normal', 'normal', 'accent', 'normal', 'normal']);
    expect(meterLayout('7/8').accents.map((a) => a[0]).join('')).toBe('ananann');
  });
  it('maps song time signatures to a meter', () => {
    expect(meterFor('')).toBe('4/4');
    expect(meterFor('6/8')).toBe('6/8');
    expect(meterFor('3/4')).toBe('3/4');
    expect(meterFor('12 / 8')).toBe('12/8');
    expect(meterFor('5/8')).toBe('7/8');
    expect(meterFor('7/4')).toBe('4/4');
  });
  it('cycles accents and keeps saved ones only when they fit', () => {
    expect(cycleAccent('accent')).toBe('normal');
    expect(cycleAccent('normal')).toBe('mute');
    expect(cycleAccent('mute')).toBe('accent');
    const def = meterLayout('3/4').accents;
    expect(fitAccents(['mute', 'accent', 'normal'], def)).toEqual(['mute', 'accent', 'normal']);
    expect(fitAccents(['mute'], def)).toEqual(def);
    expect(fitAccents('junk', def)).toEqual(def);
  });
  it('names tempos and turns drags into BPM', () => {
    expect(tempoName(50)).toBe('Largo');
    expect(tempoName(100)).toBe('Andante');
    expect(tempoName(130)).toBe('Allegro');
    expect(dragBpm(100, -60)).toBe(110);
    expect(dragBpm(100, 60)).toBe(90);
    expect(dragBpm(100, -300)).toBeGreaterThan(150);
  });
  it('shares tap tempo with the song tempo pad', () => {
    const t = new TapTempo();
    [0, 500, 1000, 1500].forEach((ms) => t.tap(ms));
    expect(t.bpm()).toBe(120);
  });
});
