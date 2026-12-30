import { describe, expect, it } from 'vitest';
import {
  groupTuning,
  locate,
  notePc,
  planNotes,
  planTab,
  readGroup,
  ringSteps,
  splitGroups,
  staffRow,
  stepAt,
  stepSeconds,
  tuningPcs,
  type BlockLine,
  type StaffRow,
} from './tabplay';

const staff = (...texts: string[]): BlockLine[] => texts.map((text) => ({ kind: 'staff', text }));
const rows = (...texts: string[]): StaffRow[] => texts.map((t, i) => staffRow(t, i)!);
const guitar = { instrument: 'guitar' as const };

describe('staffRow', () => {
  it('reads the name and the notation after the first bar line', () => {
    expect(staffRow('e|---0---|', 0)).toMatchObject({ name: 'e', start: 2, body: '---0---|' });
    expect(staffRow('Eb |--3--|', 0)).toMatchObject({ name: 'Eb', start: 4, body: '--3--|' });
    expect(staffRow('|--3--|', 0)).toMatchObject({ name: null, start: 1 });
    expect(staffRow('no bar line here', 0)).toBeNull();
  });
  it('drops text after the last bar line', () => {
    expect(staffRow('e|--0--|  x4', 0)!.body).toBe('--0--|');
    expect(staffRow('e|--0--| repeat 2 times', 0)!.body).toBe('--0--|');
    expect(staffRow('e|--0-----   (let ring)', 0)!.body).toBe('--0-----');
  });
});

describe('tunings', () => {
  it('reads note names and UG tuning strings', () => {
    expect(notePc('e')).toBe(4);
    expect(notePc('Eb')).toBe(3);
    expect(notePc('F♯')).toBe(6);
    expect(notePc('HH')).toBeNull();
    expect(tuningPcs('D A D G B E')).toEqual([2, 9, 2, 7, 11, 4]);
    expect(tuningPcs('Eb Ab Db Gb Bb Eb')).toEqual([3, 8, 1, 6, 10, 3]);
    expect(tuningPcs('')).toBeNull();
  });

  it('6 strings: standard guitar, top line first, plus the capo', () => {
    const r = rows('e|-0-|', 'B|-0-|', 'G|-0-|', 'D|-0-|', 'A|-0-|', 'E|-0-|');
    expect(groupTuning(r, guitar)).toEqual({ instrument: 'guitar', strings: [64, 59, 55, 50, 45, 40] });
    expect(groupTuning(r, { ...guitar, capo: 2 }).strings).toEqual([66, 61, 57, 52, 47, 42]);
  });

  it('a "D" bottom line is drop D; the song tuning is used when lines are unnamed', () => {
    const drop = rows('e|-0-|', 'B|-0-|', 'G|-0-|', 'D|-0-|', 'A|-0-|', 'D|-0-|');
    expect(groupTuning(drop, guitar).strings[5]).toBe(38);
    const plain = rows('|-0-|', '|-0-|', '|-0-|', '|-0-|', '|-0-|', '|-0-|');
    expect(groupTuning(plain, { ...guitar, tuning: 'Eb Ab Db Gb Bb Eb' }).strings).toEqual([63, 58, 54, 49, 44, 39]);
  });

  it('4 strings: G D A E is bass, A E C G is ukulele, unnamed follows the song', () => {
    expect(groupTuning(rows('G|-|', 'D|-|', 'A|-|', 'E|-|'), guitar)).toEqual({ instrument: 'bass', strings: [43, 38, 33, 28] });
    expect(groupTuning(rows('A|-|', 'E|-|', 'C|-|', 'G|-|'), guitar)).toEqual({ instrument: 'ukulele', strings: [69, 64, 60, 67] });
    const unnamed = rows('|-|', '|-|', '|-|', '|-|');
    expect(groupTuning(unnamed, { instrument: 'ukulele' }).instrument).toBe('ukulele');
    expect(groupTuning(unnamed, { instrument: 'bass' }).instrument).toBe('bass');
  });

  it('5-string bass, and a partial guitar staff matched by name', () => {
    expect(groupTuning(rows('G|-|', 'D|-|', 'A|-|', 'E|-|', 'B|-|'), { instrument: 'bass' }).strings).toEqual([43, 38, 33, 28, 23]);
    expect(groupTuning(rows('B|-|', 'G|-|', 'D|-|'), guitar).strings).toEqual([59, 55, 50]);
  });
});

describe('readGroup', () => {
  it('one subdivision per column; bar lines take no time', () => {
    const g = readGroup(rows('e|-0-|-3-|', 'B|---|---|', 'G|---|---|', 'D|---|---|', 'A|---|---|', 'E|---|---|'), guitar);
    expect(g.cols.length).toBe(6);
    expect(g.notes.map((n) => [n.step, n.string, n.fret, n.midi])).toEqual([
      [1, 0, 0, 64],
      [4, 0, 3, 67],
    ]);
    // The cursor columns skip the bar line at text column 5.
    expect(g.cols).toEqual([2, 3, 4, 6, 7, 8]);
  });

  it('two-digit frets are one note; the second column still takes time', () => {
    const g = readGroup(rows('e|-12-15-|', 'B|--------|'), guitar);
    expect(g.notes.map((n) => [n.step, n.fret])).toEqual([
      [1, 12],
      [4, 15],
    ]);
    expect(g.cols.length).toBe(8);
    // "57" can't be a fret: two notes.
    expect(readGroup(rows('e|-57-|'), guitar).notes.map((n) => n.fret)).toEqual([5, 7]);
  });

  it('techniques: hammer-on, pull-off and slides are legato; bends; muted; ghost', () => {
    const [e] = rows('e|-5h7p5-7/9-9\\7-|');
    const g = readGroup([e], guitar);
    expect(g.notes.map((n) => `${n.fret}${n.kind[0]}`)).toEqual(['5p', '7l', '5l', '7p', '9s', '9p', '7s']);
    const bend = readGroup(rows('B|-7b9r7-8b-|'), guitar).notes;
    expect(bend.map((n) => [n.fret, n.kind, n.bendTo ?? null])).toEqual([
      [7, 'pick', 59 + 9],
      [7, 'legato', null],
      [8, 'pick', 59 + 10],
    ]);
    const muted = readGroup(rows('E|-x-x-(5)-~-|'), guitar).notes;
    expect(muted.map((n) => n.kind)).toEqual(['muted', 'muted', 'pick']);
    expect(muted[2].ghost).toBe(true);
  });

  it('ragged lines and stray characters are fine', () => {
    const g = readGroup(rows('e|-0---3', 'B|-1-', 'G|-0------2--|', 'D|-2', 'A|-3', 'E|---'), guitar);
    expect(g.notes.map((n) => [n.step, n.string, n.fret])).toEqual([
      [1, 0, 0],
      [1, 1, 1],
      [1, 2, 0],
      [1, 3, 2],
      [1, 4, 3],
      [5, 0, 3],
      [8, 2, 2],
    ]);
  });

  it('bass tab on a 4-string staff', () => {
    const g = readGroup(rows('G|--------|', 'D|--------|', 'A|-----3--|', 'E|-0-3----|'), { instrument: 'bass' });
    expect(g.instrument).toBe('bass');
    expect(g.notes.map((n) => n.midi)).toEqual([28, 31, 36]);
  });

  it('ukulele, re-entrant', () => {
    const g = readGroup(rows('A|-0-|', 'E|-0-|', 'C|-0-|', 'G|-2-|'), { instrument: 'ukulele' });
    expect(g.notes.map((n) => n.midi)).toEqual([69, 64, 60, 69]);
  });

  it('drum staffs are kept but not played', () => {
    const g = readGroup(rows('HH|x-x-x-x-|', 'SD|----o---|', 'BD|o-------|'), guitar);
    expect(g.drums).toBe(true);
    expect(g.notes).toEqual([]);
  });
});

describe('splitGroups', () => {
  it('two named systems back to back', () => {
    const r = rows(...['e', 'B', 'G', 'D', 'A', 'E', 'e', 'B', 'G', 'D', 'A', 'E'].map((n) => `${n}|---|`));
    expect(splitGroups(r, 6).map((g) => g.length)).toEqual([6, 6]);
  });
  it('"E B G D A E" with capital Es stays one group per system', () => {
    const r = rows(...['E', 'B', 'G', 'D', 'A', 'E', 'E', 'B', 'G', 'D', 'A', 'E'].map((n) => `${n}|---|`));
    expect(splitGroups(r, 6).map((g) => g.length)).toEqual([6, 6]);
  });
  it('unnamed bass systems split by 4', () => {
    expect(splitGroups(rows(...Array(8).fill('|----|')), 4).map((g) => g.length)).toEqual([4, 4]);
  });
});

describe('planTab', () => {
  const messy: BlockLine[] = [
    { kind: 'chords' },
    ...staff('e|-0---|', 'B|-1---|', 'G|-0---|', 'D|-2---|', 'A|-3---|', 'E|-----|'),
    ...staff('e|---3-|', 'B|-----|', 'G|-----|', 'D|-----|', 'A|-----|', 'E|-----|'),
  ];

  it('plays repeated staff groups in sequence', () => {
    const plan = planTab(messy, guitar)!;
    expect(plan.groups.length).toBe(2);
    expect(plan.length).toBe(10);
    expect(plan.offsets).toEqual([0, 5]);
    const notes = planNotes(plan);
    expect(notes.at(-1)).toMatchObject({ at: 5 + 3, fret: 3, string: 0 });
  });

  it('locates the cursor: group, text column and the lines it covers', () => {
    const plan = planTab(messy, guitar)!;
    expect(locate(plan, 1)).toEqual({ group: 0, col: 3, row: 1, rows: 6 });
    expect(locate(plan, 8)).toEqual({ group: 1, col: 5, row: 7, rows: 6 });
    expect(locate(plan, 10)).toBeNull();
  });

  it('fails soft: lyrics between staffs end a group, drum-only blocks give nothing', () => {
    const lines: BlockLine[] = [
      ...staff('e|-0-|', 'B|-0-|'),
      { kind: 'chords' },
      ...staff('e|-3-|', 'B|-3-|'),
    ];
    expect(planTab(lines, guitar)!.groups.length).toBe(2);
    expect(planTab(staff('HH|x-x-|', 'BD|o---|'), guitar)).toBeNull();
    expect(planTab(staff('e|-----|', 'B|-----|'), guitar)).toBeNull();
  });
});

describe('timing', () => {
  it('a 16th at 120 bpm is 0.125 s; 8ths and half speed', () => {
    expect(stepSeconds(120, 16)).toBeCloseTo(0.125);
    expect(stepSeconds(120, 8)).toBeCloseTo(0.25);
    expect(stepSeconds(120, 16, 0.5)).toBeCloseTo(0.25);
    expect(stepSeconds(0, 16)).toBeCloseTo(60 / 90 / 4); // no tempo: 90
  });
  it('stepAt counts subdivisions, looping or stopping at the end', () => {
    expect(stepAt(-0.1, 0.125, 8, false)).toBe(-1);
    expect(stepAt(0.3, 0.125, 8, false)).toBe(2);
    expect(stepAt(1.2, 0.125, 8, false)).toBe(8);
    expect(stepAt(1.2, 0.125, 8, true)).toBe(1);
  });
  it('a note rings until the next one on its string', () => {
    const plan = planTab(staff('e|-0---3-|', 'B|---1----|'), guitar)!;
    const notes = planNotes(plan);
    expect(ringSteps(notes, 0, plan.length)).toBe(4);
    expect(ringSteps(notes, 1, plan.length)).toBe(plan.length - 3); // to the end
  });
});
