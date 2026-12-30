import { describe, expect, it } from 'vitest';
import { buildUnits, findMonoBreak, paginate, prettyChord, sectionUnit, wrapWords, type Measure, type Unit } from './sheet';
import { parseTab } from './tabparse';
import { transposeChord } from './music';

// Fake metrics: monospace 0.6em per char, proportional 0.5em.
const measure: Measure = (text, font, size) => text.length * size * (font.startsWith('mono') ? 0.6 : 0.5);
const base = { size: 10, measure, rename: (n: string) => n };

const SONG = `[Verse]
[ch]Am[/ch]       [ch]C[/ch]          [ch]D[/ch]           [ch]F[/ch]
There is a house in New Orleans they call the Rising Sun
[Riff]
e|-----0-----|-----0-----|-----0-----|-----0-----|-----0-----|-----0-----|
B|---1---1---|---1---1---|---1---1---|---1---1---|---1---1---|---1---1---|
G|-2-------2-|-2-------2-|-2-------2-|-2-------2-|-2-------2-|-2-------2-|
D|-----------|-----------|-----------|-----------|-----------|-----------|
A|-0---------|-3---------|-0---------|-3---------|-0---------|-3---------|
E|-----------|-----------|-----------|-----------|-----------|-----------|`;

describe('buildUnits', () => {
  const blocks = parseTab(SONG, 'ug');

  it('keeps a chord line and its lyric in one unit when it fits', () => {
    const units = buildUnits(blocks, { ...base, width: 1000, wrap: false });
    const pair = units.find((u) => u.kind === 'pair')!;
    expect(pair.rows).toHaveLength(2);
    expect(pair.rows[0].runs.map((r) => r.text)).toEqual(['Am', 'C', 'D', 'F']);
    // Exact columns: "Am" at 0, "C" at col 9 → x = 9 * 6pt.
    expect(pair.rows[0].runs[1].x).toBeCloseTo(9 * 6);
  });

  it('wraps a long monospace pair at a space no chord straddles, chords riding along', () => {
    const units = buildUnits(blocks, { ...base, width: 30 * 6, wrap: false });
    const pairs = units.filter((u) => u.kind === 'pair');
    expect(pairs.length).toBeGreaterThan(1);
    for (const p of pairs) {
      expect(p.rows.length).toBeGreaterThanOrEqual(1);
      for (const r of p.rows) for (const run of r.runs) expect(run.x + run.text.length * 6).toBeLessThanOrEqual(30 * 6 + 0.01);
    }
    // Every chord still appears exactly once.
    const chords = pairs.flatMap((p) => p.rows.flatMap((r) => r.runs.filter((x) => x.role === 'chord').map((x) => x.text)));
    expect(chords).toEqual(['Am', 'C', 'D', 'F']);
  });

  it('wraps a proportional pair between words, each line its own unit', () => {
    const units = buildUnits(blocks, { ...base, width: 120, wrap: true });
    const pairs = units.filter((u) => u.kind === 'pair');
    expect(pairs.length).toBeGreaterThan(1);
    const words = pairs.flatMap((p) => p.rows.filter((r) => r.runs[0]?.role === 'lyric').flatMap((r) => r.runs.map((x) => x.text)));
    expect(words.join(' ').replace(/\s+/g, ' ')).toBe('There is a house in New Orleans they call the Rising Sun');
  });

  it('keeps the lines of a wrapped lyric together', () => {
    const wrapped = buildUnits(blocks, { ...base, width: 120, wrap: true }).filter((u) => u.kind === 'pair');
    expect(wrapped.slice(0, -1).every((u) => u.keepWithNext)).toBe(true);
    expect(wrapped[wrapped.length - 1].keepWithNext).toBeFalsy();
  });

  it('never wraps tab: the whole staff group is one unit, shrunk to fit', () => {
    const units = buildUnits(blocks, { ...base, width: 300, wrap: true });
    const tab = units.filter((u) => u.kind === 'tab');
    expect(tab).toHaveLength(1);
    expect(tab[0].rows).toHaveLength(6);
    const size = tab[0].rows[0].size;
    expect(size).toBeLessThan(9);
    for (const r of tab[0].rows) expect(r.runs[0].text.length * 0.6 * size).toBeLessThanOrEqual(300.01);
  });

  it('applies the chord renamer and printed label', () => {
    const units = buildUnits(parseTab('[ch]F#m[/ch] [ch]Bb[/ch]\nhello world', 'ug'), {
      ...base,
      width: 500,
      wrap: false,
      rename: (n) => transposeChord(n, 0, 'sharp'),
      label: prettyChord,
    });
    expect(units[0].rows[0].runs.map((r) => r.text)).toEqual(['F♯m', 'B♭']);
  });
});

describe('findMonoBreak', () => {
  it('avoids breaking inside a chord', () => {
    const tokens = [{ col: 8, text: 'Cmaj7', chord: true }];
    // A break at col 10 would cut "Cmaj7" (cols 8-12); the space at col 7 is used instead.
    expect(findMonoBreak(tokens, 'aaaaaaa bbbbbbbbbbbbb', 10)).toBeLessThanOrEqual(8);
  });
});

describe('wrapWords', () => {
  it('wraps on spaces', () => {
    expect(wrapWords('one two three four', (s) => s.length <= 9)).toEqual(['one two', 'three', 'four']);
  });
});

const box = (h: number, kind: Unit['kind'] = 'pair'): Unit => ({ kind, rows: [{ dy: 0, size: 10, height: h, runs: [] }], height: h });

describe('paginate', () => {
  it('fills columns then pages, never splitting a unit', () => {
    const units = Array.from({ length: 10 }, () => box(30));
    const pages = paginate(units, { columns: 2, columnHeight: () => 100 });
    // 3 per column, 2 columns per page → 6 per page.
    expect(pages).toHaveLength(2);
    expect(pages[0].columns.map((c) => c.length)).toEqual([3, 3]);
    expect(pages[1].columns.map((c) => c.length)).toEqual([3, 1]);
    for (const p of pages) for (const c of p.columns) for (const pl of c) expect(pl.y + pl.unit.height).toBeLessThanOrEqual(100);
  });

  it('uses a shorter first page for the title block', () => {
    const pages = paginate(
      Array.from({ length: 6 }, () => box(30)),
      { columns: 1, columnHeight: (i) => (i === 0 ? 60 : 100) },
    );
    expect(pages.map((p) => p.columns[0].length)).toEqual([2, 3, 1]);
  });

  it('keeps a section label with the next unit', () => {
    const section = sectionUnit('Chorus', { size: 10 });
    const units = [box(30), box(30), section, box(30)];
    const pages = paginate(units, { columns: 1, columnHeight: () => 100 });
    // Section + its pair don't both fit after 60pt, so both move to page 2.
    expect(pages[0].columns[0].map((p) => p.unit.kind)).toEqual(['pair', 'pair']);
    expect(pages[1].columns[0].map((p) => p.unit.kind)).toEqual(['section', 'pair']);
  });

  it('keeps a section label with every line of a wrapped lyric', () => {
    // Label + a two-line pair: after 50pt of other text only 50pt is left, so all three move on together.
    const section = sectionUnit('Chorus', { size: 10 });
    const first = { ...box(20), keepWithNext: true };
    const pages = paginate([box(50), section, first, box(20)], { columns: 1, columnHeight: () => 100 });
    expect(pages[0].columns[0].map((p) => p.unit.kind)).toEqual(['pair']);
    expect(pages[1].columns[0].map((p) => p.unit.kind)).toEqual(['section', 'pair', 'pair']);
  });

  it('drops spacing at the top of a column', () => {
    const pages = paginate([box(90), box(5, 'space'), box(30)], { columns: 1, columnHeight: () => 100 });
    expect(pages[1].columns[0][0].unit.kind).toBe('pair');
    expect(pages[1].columns[0][0].y).toBe(0);
  });

  it('splits only a unit taller than a whole column, between rows', () => {
    const tall: Unit = {
      kind: 'tab',
      rows: Array.from({ length: 12 }, (_, i) => ({ dy: i * 20, size: 10, height: 20, runs: [] })),
      height: 240,
    };
    const pages = paginate([tall], { columns: 1, columnHeight: () => 100 });
    expect(pages.length).toBe(3);
    const rows = pages.flatMap((p) => p.columns[0].flatMap((c) => c.unit.rows));
    expect(rows).toHaveLength(12);
    for (const p of pages) expect(p.columns[0][0].unit.height).toBeLessThanOrEqual(100);
  });

  it('counts pages for a real song', () => {
    const units = buildUnits(parseTab(SONG.repeat(8), 'ug'), { ...base, width: 400, wrap: true });
    const one = paginate(units, { columns: 1, columnHeight: () => 300 });
    const two = paginate(units, { columns: 2, columnHeight: () => 300 });
    expect(one.length).toBeGreaterThan(two.length);
    // No tab group was split.
    const tabs = [one, two].flatMap((pages) => pages.flatMap((p) => p.columns.flatMap((c) => c.filter((x) => x.unit.kind === 'tab'))));
    for (const t of tabs) expect(t.unit.rows).toHaveLength(6);
  });
});

describe('prettyChord', () => {
  it('swaps accidentals without changing length', () => {
    for (const [a, b] of [
      ['F#m7', 'F♯m7'],
      ['Bb/D', 'B♭/D'],
      ['E7#9', 'E7#9'],
      ['Ebmaj7', 'E♭maj7'],
    ]) {
      expect(prettyChord(a)).toBe(b);
      expect(prettyChord(a).length).toBe(a.length);
    }
  });
});

describe('chords-only chart in the PDF', () => {
  it('lays chart rows out as wrapped chord groups with ×N', async () => {
    const { chartBlocks } = await import('./views');
    const blocks = chartBlocks(parseTab('[Verse]\n[ch]Am[/ch] [ch]C[/ch]\nla\n[ch]Am[/ch] [ch]C[/ch]\nla\n[ch]D[/ch] [ch]F[/ch]\nla', 'ug'));
    const wide = buildUnits(blocks, { ...base, width: 1000, wrap: true });
    expect(wide.map((u) => u.kind)).toEqual(['section', 'chords']);
    const texts = wide[1].rows[0].runs.map((r) => r.text);
    expect(texts).toEqual(['Am', 'C', '×2', 'D', 'F']);
    expect(wide[1].rows[0].runs.find((r) => r.text === 'Am')!.role).toBe('chord');
    // Narrow: groups wrap as a whole.
    const narrow = buildUnits(blocks, { ...base, width: 60, wrap: true });
    const lines = narrow.filter((u) => u.kind === 'chords').map((u) => u.rows[0].runs.map((r) => r.text).join(' '));
    expect(lines).toEqual(['Am C ×2', 'D F']);
    for (const u of narrow) for (const r of u.rows) for (const run of r.runs) expect(run.x).toBeLessThan(60);
  });
});
