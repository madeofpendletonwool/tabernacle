import { describe, expect, it } from 'vitest';
import {
  barCount,
  bars,
  beatStarts,
  blankPattern,
  countLabels,
  cycleBeat,
  fromPreset,
  nextPartName,
  normalizePatterns,
  parseCode,
  parseTimeSig,
  patternText,
  playBpm,
  PRESETS,
  printLines,
  regrid,
  samePatterns,
  setBarCount,
  slotAt,
  slotsBetween,
  slotSeconds,
  slotsPerBar,
  slotsPerBeat,
  strokeSound,
  toggleAccent,
  type StrumPattern,
} from './strum';
import { diffContent, enqueue, same, type Op } from './offline/queue';

const ts44 = { num: 4, den: 4 };
const pat = (code: string, subdivision: 4 | 8 | 16 = 8, extra: Partial<StrumPattern> = {}): StrumPattern => ({
  name: 'Verse',
  bpm: null,
  subdivision,
  triplet: false,
  time_sig: '',
  beats: parseCode(code),
  ...extra,
});

// What the server sends for UG's Wonderwall (testdata/ug-strummings-wonderwall.json), first bar.
const wonderwall: StrumPattern = {
  name: 'Verse',
  bpm: 88,
  subdivision: 16,
  triplet: false,
  time_sig: '',
  beats: parseCode('D - D - >D - - U D U D - >D - - U'),
};

describe('reading patterns', () => {
  it('keeps good patterns and drops junk', () => {
    const got = normalizePatterns([
      { name: 'Verse', bpm: 88, subdivision: 16, triplet: false, time_sig: '', beats: [{ stroke: 'D', accent: true }, { stroke: '-', accent: true, mute: true }] },
      { subdivision: 12, beats: [{ stroke: 'D' }] },
      { subdivision: 8, beats: [] },
      { subdivision: 8, beats: [{ stroke: 'Q' }] },
      { subdivision: 8, bpm: 9000, beats: [{ stroke: 'U', mute: true }] },
      null,
      'x',
    ]);
    expect(got).toEqual([
      { name: 'Verse', bpm: 88, subdivision: 16, triplet: false, time_sig: '', beats: [{ stroke: 'D', accent: true }, { stroke: '-' }] },
      { name: '', bpm: null, subdivision: 8, triplet: false, time_sig: '', beats: [{ stroke: 'U', mute: true }] },
    ]);
    expect(normalizePatterns(null)).toEqual([]);
    expect(normalizePatterns({ patterns: [] })).toEqual([]);
  });

  it('parses time signatures, defaulting to 4/4', () => {
    expect(parseTimeSig('6/8')).toEqual({ num: 6, den: 8 });
    expect(parseTimeSig(' 3 / 4 ')).toEqual({ num: 3, den: 4 });
    expect(parseTimeSig('')).toEqual(ts44);
    expect(parseTimeSig('banana')).toEqual(ts44);
    expect(parseTimeSig('0/4')).toEqual(ts44);
  });
});

describe('counting', () => {
  it('counts eighths, sixteenths and triplets', () => {
    expect(countLabels(pat('D D D D D D D D'), ts44)).toEqual(['1', '&', '2', '&', '3', '&', '4', '&']);
    expect(countLabels(wonderwall, ts44)).toEqual('1 e & a 2 e & a 3 e & a 4 e & a'.split(' '));
    const trip = pat('D - U D - U', 8, { triplet: true });
    expect(slotsPerBeat(trip, ts44)).toBe(3);
    expect(countLabels(trip, ts44)).toEqual(['1', '&', 'a', '2', '&', 'a']);
    expect(countLabels(pat('D D D D', 4), ts44)).toEqual(['1', '2', '3', '4']);
    const six = pat('D D U D D U', 8, { time_sig: '6/8' });
    expect(countLabels(six, parseTimeSig('6/8'))).toEqual(['1', '2', '3', '4', '5', '6']);
    expect(slotsPerBar(pat('D', 16, { triplet: true }), ts44)).toBe(24);
    expect(countLabels(pat('D - - - - - D', 16, { triplet: true }), ts44)).toEqual(['1', '', '', '&', '', '', '2']);
  });

  it('marks beat starts and splits bars', () => {
    const two = { ...wonderwall, beats: [...wonderwall.beats, ...wonderwall.beats] };
    expect(bars(two, ts44).map((b) => b.length)).toEqual([16, 16]);
    expect(bars(two, ts44)[1][0]).toBe(16);
    expect(beatStarts(wonderwall, ts44).filter(Boolean)).toHaveLength(4);
    // A ragged tail is a short last bar, not lost.
    expect(bars(pat('D D D D D D D D D D'), ts44).map((b) => b.length)).toEqual([8, 2]);
  });

  it('writes a text form', () => {
    expect(patternText(pat('>D - D U - U x U'), ts44)).toBe('>D - D U - U x U');
    expect(patternText(pat('D U D U D U D U D U D U D U D U'), ts44)).toBe('D U D U D U D U | D U D U D U D U');
  });
});

describe('playback timing', () => {
  it("prefers the song's tempo, then the pattern's, then 80", () => {
    expect(playBpm(wonderwall, 100)).toBe(100);
    expect(playBpm(wonderwall, null)).toBe(88);
    expect(playBpm(pat('D'), undefined)).toBe(80);
    expect(playBpm(pat('D'), 5)).toBe(80);
  });

  it('works out slot lengths', () => {
    expect(slotSeconds(wonderwall, ts44, 88)).toBeCloseTo(60 / 88 / 4);
    expect(slotSeconds(pat('D', 8), ts44, 120)).toBeCloseTo(0.25);
    expect(slotSeconds(pat('D', 8, { triplet: true }), ts44, 120)).toBeCloseTo(0.5 / 3);
    // 6/8 counts eighths: an eighth is one beat.
    expect(slotSeconds(pat('D', 8), parseTimeSig('6/8'), 120)).toBeCloseTo(0.5);
  });

  it('schedules each slot exactly once across windows', () => {
    const start = 10;
    const slot = 0.25;
    const seen: number[] = [];
    let from = start;
    for (let now = 10; now < 12; now += 0.025) {
      const until = now + 0.15;
      for (const s of slotsBetween(start, slot, from, until)) seen.push(s.k);
      from = until;
    }
    expect(seen).toEqual(Array.from({ length: seen.length }, (_, i) => i));
    expect(seen.length).toBe(9); // 10.00 … 12.00 (the window reaches 12.125)
    expect(slotsBetween(start, slot, 10.1, 10.6)).toEqual([
      { k: 1, t: 10.25 },
      { k: 2, t: 10.5 },
    ]);
    expect(slotsBetween(start, 0, 0, 1)).toEqual([]);
  });

  it('follows the stroke being heard, looping', () => {
    expect(slotAt(9.9, 10, 0.25, 8)).toBe(-1);
    expect(slotAt(10, 10, 0.25, 8)).toBe(0);
    expect(slotAt(10.6, 10, 0.25, 8)).toBe(2);
    expect(slotAt(12.1, 10, 0.25, 8)).toBe(0);
  });

  it('sounds strokes: downs low-high, ups lighter and reversed, chucks muted', () => {
    const d = strokeSound({ stroke: 'D' });
    const u = strokeSound({ stroke: 'U' });
    expect(d.reverse).toBe(false);
    expect(u.reverse).toBe(true);
    expect(u.level).toBeLessThan(d.level);
    expect(strokeSound({ stroke: 'D', accent: true }).level).toBeGreaterThan(d.level);
    expect(strokeSound({ stroke: 'U', mute: true }).muted).toBe(true);
    expect(strokeSound({ stroke: '-' }).silent).toBe(true);
    expect(strokeSound({ stroke: 'rest' })).toMatchObject({ silent: true, stop: true });
    expect(strokeSound({ stroke: 'pm' }).palm).toBe(true);
  });
});

describe('editing', () => {
  it('cycles a cell: none, down, up, muted, none', () => {
    let b = parseCode('-')[0];
    const seq = [];
    for (let n = 0; n < 4; n++) {
      b = cycleBeat(b, 0);
      seq.push(b);
    }
    expect(seq).toEqual([{ stroke: 'D', accent: undefined }, { stroke: 'U', accent: undefined }, { stroke: 'D', mute: true, accent: undefined }, { stroke: '-' }]);
    expect(cycleBeat({ stroke: 'U' }, 3)).toMatchObject({ stroke: 'U', mute: true });
    expect(cycleBeat({ stroke: 'rest' }, 0)).toEqual({ stroke: '-' });
  });

  it('toggles accents on strokes only', () => {
    expect(toggleAccent({ stroke: 'D' })).toEqual({ stroke: 'D', accent: true });
    expect(toggleAccent({ stroke: 'D', accent: true })).toEqual({ stroke: 'D' });
    expect(toggleAccent({ stroke: '-' })).toEqual({ stroke: '-' });
  });

  it('regrids keeping strokes in time', () => {
    const p = pat('>D - D U - U D U');
    const sixteen = regrid(p, { subdivision: 16 });
    expect(sixteen.beats).toHaveLength(16);
    expect(patternText(sixteen, ts44)).toBe('>D - - - D - U - - - U - D - U -');
    expect(regrid(sixteen, { subdivision: 8 }).beats).toEqual(p.beats);
    const waltz = regrid(p, { time_sig: '3/4' });
    expect(waltz.beats).toHaveLength(6);
    expect(waltz.time_sig).toBe('3/4');
  });

  it('adds and removes bars', () => {
    const p = pat('>D - D U - U D U');
    const two = setBarCount(p, 2);
    expect(two.beats).toHaveLength(16);
    expect(two.beats.slice(8)).toEqual(p.beats);
    expect(barCount(two)).toBe(2);
    expect(setBarCount(two, 1).beats).toEqual(p.beats);
  });

  it('names new parts', () => {
    expect(nextPartName([])).toBe('Verse');
    expect(nextPartName(['verse', 'Chorus'])).toBe('Bridge');
    expect(nextPartName(['Verse', 'Chorus', 'Bridge', 'Intro', 'Outro', 'Pre-chorus', 'Solo'])).toBe('Part 2');
  });

  it('makes blank patterns one bar long', () => {
    expect(blankPattern('Verse').beats).toHaveLength(8);
    expect(blankPattern('Verse', 16, '3/4').beats).toHaveLength(12);
  });

  it('has presets that fill whole bars and survive tidying', () => {
    expect(new Set(PRESETS.map((p) => p.id)).size).toBe(PRESETS.length);
    for (const pr of PRESETS) {
      const p = fromPreset(pr, 'Verse');
      const n = slotsPerBar(p, parseTimeSig(p.time_sig));
      expect(p.beats.length % n, pr.id).toBe(0);
      expect(normalizePatterns([p]), pr.id).toEqual([p]);
      expect(p.beats.some((b) => b.stroke !== '-'), pr.id).toBe(true);
    }
    expect(patternText(fromPreset(PRESETS.find((p) => p.id === 'chuck')!, ''), ts44)).toBe('>D - >x U - U >x U');
  });

  it('compares patterns by content', () => {
    expect(samePatterns([pat('D U')], [pat('D U')])).toBe(true);
    expect(samePatterns([pat('D U')], [pat('U D')])).toBe(false);
    expect(samePatterns(null, [])).toBe(true);
  });
});

describe('print layout', () => {
  it('wraps whole bars to the width', () => {
    const two = { ...wonderwall, beats: [...wonderwall.beats, ...wonderwall.beats] };
    const wide = printLines([two, pat('D D D D', 4, { name: '' })], '', 600, 60);
    expect(wide.map((l) => [l.name, l.cells.length])).toEqual([
      ['Verse', 32],
      ['Pattern 2', 4],
    ]);
    const narrow = printLines([two], '', 250, 60);
    expect(narrow.map((l) => [l.name, l.cells.length])).toEqual([
      ['Verse', 16],
      ['', 16],
    ]);
    // Cells move right; beats and bars get a little extra room.
    const xs = wide[0].cells.map((c) => c.x);
    expect(xs.every((x, i) => i === 0 || x > xs[i - 1])).toBe(true);
    expect(xs[4] - xs[3]).toBeGreaterThan(xs[3] - xs[2]);
    expect(printLines([], '', 500, 60)).toEqual([]);
  });
});

describe('offline edits of patterns', () => {
  it('compares patterns by value, not identity', () => {
    expect(same([pat('D U')], [pat('D U')])).toBe(true);
    expect(same([pat('D U')], [pat('U D')])).toBe(false);
    expect(same(null, [])).toBe(false);
    expect(diffContent({ patterns: [pat('D U')] }, { patterns: [pat('D U')], title: 'x' })).toEqual({ title: 'x' });
  });

  it('drops a queued pattern edit that goes back to what the server has', () => {
    const base = [pat('D U')];
    let q: Op[] = enqueue([], { kind: 'edit', songId: 1, patch: { patterns: [pat('D D')] }, base: { patterns: base }, at: 1 });
    expect(q).toHaveLength(1);
    q = enqueue(q, { kind: 'edit', songId: 1, patch: { patterns: [pat('D U')] }, base: {}, at: 2 });
    expect(q).toHaveLength(0);
  });
});
