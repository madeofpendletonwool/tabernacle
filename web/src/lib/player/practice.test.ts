import { describe, expect, it } from 'vitest';
import { parseTab } from '../tabparse';
import {
  clampRate,
  computePeaks,
  countInBeats,
  countInSchedule,
  fmtTime,
  lyricIndexAt,
  markAt,
  marksFromLyrics,
  matchLyrics,
  nudgeEnd,
  resolveMarks,
  rowAt,
  sectionSpan,
  setA,
  setB,
  sheetRows,
  shouldWrap,
  yForRow,
  type Loop,
} from './practice';

describe('waveform peaks', () => {
  it('takes the loudest sample per bucket, across channels, scaled to 1', () => {
    const l = new Float32Array([0, 0.1, -0.5, 0.2, 0, 0, 0.05, 0]);
    const r = new Float32Array([0, 0, 0, 0, 0.25, -0.1, 0, 0]);
    const p = computePeaks([l, r], 4);
    expect(p.length).toBe(4);
    expect(p[1]).toBeCloseTo(1); // -0.5 is the loudest
    expect(p[2]).toBeCloseTo(Math.pow(0.5, 0.8)); // 0.25 from the right channel
    expect(p[3]).toBeCloseTo(Math.pow(0.1, 0.8));
    expect(p[0]).toBeCloseTo(Math.pow(0.2, 0.8));
  });
  it('copes with silence, more buckets than samples, and nothing', () => {
    expect([...computePeaks([new Float32Array(10)], 5)]).toEqual([0, 0, 0, 0, 0]);
    expect(computePeaks([new Float32Array([1, 0.5])], 4).length).toBe(4);
    expect(computePeaks([], 4).length).toBe(4);
    expect(computePeaks([new Float32Array(4)], 0).length).toBe(0);
  });
});

describe('speed', () => {
  it('stays within 50–125%', () => {
    expect(clampRate(0.2)).toBe(0.5);
    expect(clampRate(2)).toBe(1.25);
    expect(clampRate(0.756)).toBe(0.76);
    expect(clampRate(NaN)).toBe(1);
  });
});

describe('A–B loop', () => {
  const none: Loop = { a: null, b: null, on: false };
  it('sets A then B, swapping when B comes first, with a minimum length', () => {
    let l = setA(none, 10, 200);
    expect(l).toEqual({ a: 10, b: null, on: false });
    l = setB(l, 20, 200);
    expect(l).toEqual({ a: 10, b: 20, on: true });
    expect(setB({ a: 30, b: null, on: false }, 12, 200)).toEqual({ a: 12, b: 30, on: true });
    expect(setB({ a: 30, b: null, on: false }, 30.1, 200)).toEqual({ a: 30, b: 30.5, on: true });
    // B without A loops from the start.
    expect(setB(none, 8, 200)).toEqual({ a: 0, b: 8, on: true });
    // Moving A past B drops B.
    expect(setA({ a: 10, b: 20, on: true }, 25, 200)).toEqual({ a: 25, b: null, on: false });
  });
  it('nudges ends by 0.1 s without crossing', () => {
    const l: Loop = { a: 10, b: 11, on: true };
    expect(nudgeEnd(l, 'a', 0.1, 200).a).toBeCloseTo(10.1);
    expect(nudgeEnd(l, 'a', 5, 200).a).toBeCloseTo(10.5);
    expect(nudgeEnd(l, 'b', -5, 200).b).toBeCloseTo(10.5);
    expect(nudgeEnd(l, 'b', 500, 200).b).toBe(200);
    expect(nudgeEnd({ a: 0.05, b: 5, on: true }, 'a', -0.1, 200).a).toBe(0);
  });
  it('wraps at B only when on', () => {
    expect(shouldWrap({ a: 10, b: 20, on: true }, 20.01)).toBe(true);
    expect(shouldWrap({ a: 10, b: 20, on: true }, 19.9)).toBe(false);
    expect(shouldWrap({ a: 10, b: 20, on: false }, 25)).toBe(false);
    expect(shouldWrap({ a: 10, b: null, on: true }, 25)).toBe(false);
  });
  it('counts in at the tempo you hear', () => {
    const c = countInSchedule(120, 4, 1, 10);
    expect(c.clicks).toEqual([10, 10.5, 11, 11.5]);
    expect(c.resume).toBe(12);
    const slow = countInSchedule(120, 4, 0.5, 0);
    expect(slow.clicks[1]).toBe(1);
    expect(slow.resume).toBe(4);
    expect(countInSchedule(100, 0, 1, 3)).toEqual({ clicks: [], resume: 3 });
    expect(countInBeats('3/4')).toBe(3);
    expect(countInBeats('6/8')).toBe(2);
    expect(countInBeats('')).toBe(4);
    expect(countInBeats('7/8')).toBe(7);
  });
});

const SONG = `[Intro]
[ch]G[/ch] [ch]D[/ch]

[Verse 1]
[ch]G[/ch]
Sunday is gonna be the one
[ch]D[/ch]
That they're gonna bring it home to you

[Chorus]
[ch]C[/ch]
And all the boats we had to row are sinking
[ch]D[/ch]
And all the birds that wake us up are singing

[Verse 2]
[ch]G[/ch]Downtown the rain is on the glass
[ch]D[/ch]And the letter on the step is wet`;

describe('sections and the recording', () => {
  const rows = sheetRows(parseTab(SONG, 'ug'));
  it('lists rows with sections and lyrics', () => {
    expect(rows.map((r) => (r.section ? `[${r.label}]` : r.lyric ? 'L' : '-'))).toEqual([
      '[Intro]',
      '-',
      '[Verse 1]',
      'L',
      'L',
      '[Chorus]',
      'L',
      'L',
      '[Verse 2]',
      'L',
      'L',
    ]);
  });
  it('resolves marks by line, or by label after an edit, dropping out-of-order ones', () => {
    const marks = resolveMarks(rows, [
      { line: rows[5].line, label: 'Chorus', t: 50 },
      { line: rows[2].line + 1, label: 'Verse 1', t: 10 }, // the line moved
      { line: rows[8].line, label: 'Verse 2', t: 45 }, // before the chorus: out of order
      { line: 9999, label: 'Bridge', t: 90 },
    ]);
    expect(marks.map((m) => [m.row, m.t])).toEqual([
      [2, 10],
      [8, 45],
    ]);
  });
  it('interpolates the sheet position between marks', () => {
    const marks = [
      { row: 0, t: 0 },
      { row: 2, t: 10 },
      { row: 5, t: 40 },
      { row: 8, t: 70 },
    ];
    expect(rowAt(5, marks, rows.length, 100)).toBeCloseTo(1);
    expect(rowAt(10, marks, rows.length, 100)).toBe(2);
    expect(rowAt(25, marks, rows.length, 100)).toBeCloseTo(3.5);
    expect(rowAt(70, marks, rows.length, 100)).toBe(8);
    // After the last mark: evenly to the end of the recording.
    expect(rowAt(85, marks, rows.length, 100)).toBeCloseTo(8 + 3 * 0.5);
    expect(rowAt(150, marks, rows.length, 100)).toBe(rows.length);
    expect(rowAt(-1, marks, rows.length, 100)).toBe(0);
    // An intro before the first mark holds at the top.
    expect(rowAt(5, [{ row: 0, t: 12 }], 10, 100)).toBe(0);
    // No marks: the whole sheet over the recording.
    expect(rowAt(50, [], 10, 100)).toBe(5);
  });
  it('turns a fractional row into a page position', () => {
    const ys = [100, 140, 200];
    expect(yForRow(0, ys, 300)).toBe(100);
    expect(yForRow(0.5, ys, 300)).toBe(120);
    expect(yForRow(2.5, ys, 300)).toBe(250);
    expect(yForRow(3, ys, 300)).toBe(300);
    expect(yForRow(-2, ys, 300)).toBe(100);
  });
  it('finds the section playing and its loop span', () => {
    const marks = [
      { t: 10, line: 3 },
      { t: 40, line: 7 },
    ];
    expect(markAt(marks, 5)).toBe(-1);
    expect(markAt(marks, 10)).toBe(0);
    expect(markAt(marks, 45)).toBe(1);
    expect(sectionSpan(marks, 3, 100)).toEqual({ a: 10, b: 40 });
    expect(sectionSpan(marks, 7, 100)).toEqual({ a: 40, b: 100 });
    expect(sectionSpan(marks, 99, 100)).toBeNull();
  });
});

describe('synced lyrics', () => {
  const rows = sheetRows(parseTab(SONG, 'ug'));
  const lyrics = [
    { t: 1000, text: '(Intro)' },
    { t: 12000, text: "Sunday is gonna be the one" },
    { t: 16000, text: 'That theyre gonna bring it home to you!' },
    { t: 40000, text: 'And all the boats we had to row are sinking' },
    { t: 44000, text: 'And all the birds that wake us up are singing' },
    { t: 60000, text: 'Down town, the rain is on the glass' },
    { t: 64000, text: "And the letter on the step is wet" },
    { t: 80000, text: 'And all the boats we had to row are sinking' },
  ];
  it('finds the line being sung', () => {
    expect(lyricIndexAt(lyrics, 0)).toBe(-1);
    expect(lyricIndexAt(lyrics, 12000)).toBe(1);
    expect(lyricIndexAt(lyrics, 50000)).toBe(4);
    expect(lyricIndexAt([], 5)).toBe(-1);
  });
  it('matches lyric lines to sheet rows in order, fuzzily, and finds repeats', () => {
    const m = matchLyrics(lyrics, rows);
    expect(m).toEqual([-1, 3, 4, 6, 7, 9, 10, 6]);
  });
  it('suggests section starts from the first sung line', () => {
    const m = matchLyrics(lyrics, rows);
    const marks = marksFromLyrics(lyrics, rows, m);
    expect(marks.map((x) => [x.label, x.t])).toEqual([
      ['Verse 1', 11.6],
      ['Chorus', 39.6],
      ['Verse 2', 59.6],
    ]);
  });
});

describe('time', () => {
  it('formats', () => {
    expect(fmtTime(83.46)).toBe('1:23');
    expect(fmtTime(83.46, true)).toBe('1:23.4');
    expect(fmtTime(5.05, true)).toBe('0:05.0');
    expect(fmtTime(NaN)).toBe('0:00');
  });
});
