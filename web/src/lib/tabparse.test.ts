import { describe, expect, it } from 'vitest';
import { buildUnits, type Measure } from './sheet';
import { chordTokens, isStaff, labelFits, pairToGroups, parseTab, type Cell } from './tabparse';

const ch = (c: string) => `[ch]${c}[/ch]`;
const pair = (chordLine: string, lyric: string) => {
  const b = parseTab(`${chordLine}\n${lyric}`, 'ug')[0];
  if (b.kind !== 'pair') throw new Error('not a pair');
  return b;
};
const word = (g: Cell[]) => g.map((c) => c.text + c.tail).join('');
const labelled = (g: Cell[]) => g.filter((c) => c.chord !== null || c.extra !== null);

describe('pairToGroups (split-word fix)', () => {
  // The reported bug: "river road, the evening" came out as "road, t he".
  const p = pair(
    `${ch('G')}        ${ch('D')}           ${ch('Em')}       ${ch('C')}`,
    'Walking down the river road, the evening light is fading',
  );
  const groups = pairToGroups(p.tokens, p.lyric);

  it('keeps a word with a chord in it as one unbroken word', () => {
    // C sits on the "h" of "the" (the reported "t he"): still one group.
    expect(groups.map(word)).toEqual(['Walking ', 'down ', 'the ', 'river ', 'road, ', 'the ', 'evening ', 'light ', 'is ', 'fading']);
    const the = groups[5];
    expect(the.map((c) => c.text)).toEqual(['t', 'he ']);
    expect(the[1].chord).toBe('C');
    expect(p.lyric[the[1].col]).toBe('h');
  });

  it('gives plain text no label, so it can never open a gap', () => {
    for (const g of groups) for (const c of g) if (c.chord === null) expect(c.extra).toBeNull();
    // Only the four chords are labelled; everything else is plain words.
    expect(groups.flatMap(labelled).map((c) => c.chord)).toEqual(['G', 'D', 'Em', 'C']);
  });

  it('lets a chord overhang when there is plenty of room before the next one', () => {
    expect(groups.flatMap(labelled).every((c) => c.hang)).toBe(true);
  });

  it('records lyric columns that add up to the whole line', () => {
    const cells = groups.flat();
    let col = 0;
    for (const c of cells) {
      expect(c.col).toBe(col);
      col += c.text.length + c.tail.length;
    }
    expect(col).toBe(p.lyric.length);
  });

  it('reserves room when a long chord is crowded, padding at a space not inside a word', () => {
    // Cmaj7 over " lonely", D right after: no room to overhang.
    const q = pair(`${ch('G')}       ${ch('Cmaj7')}  ${ch('D')}`, 'I walk a lonely road');
    const cells = pairToGroups(q.tokens, q.lyric).flat();
    const cmaj = cells.find((c) => c.chord === 'Cmaj7')!;
    expect(cmaj.hang).toBe(false);
    // Padding goes between " " and "lonely", never inside "lonely".
    expect([cmaj.text, cmaj.tail]).toEqual([' ', 'lonely']);
  });

  it('pads at the end of a crowded stretch that has no space in it', () => {
    const q = pair(`   ${ch('C')}${ch('G')}`, 'beautiful');
    const cells = pairToGroups(q.tokens, q.lyric).flat();
    expect(cells.map((c) => [c.text, c.tail, c.chord])).toEqual([
      ['bea', '', null],
      ['u', '', 'C'],
      ['tiful', '', 'G'],
    ]);
    // One group: the word still never wraps in the middle.
    expect(pairToGroups(q.tokens, q.lyric)).toHaveLength(1);
  });

  it('measures crowding with the transposed name', () => {
    const q = pair(`${ch('A')}    ${ch('D')}`, 'Oh my dear');
    expect(pairToGroups(q.tokens, q.lyric).flat()[0].hang).toBe(true);
    expect(pairToGroups(q.tokens, q.lyric, () => 'A#m7b5').flat()[0].hang).toBe(false);
  });

  it('keeps chords past the end of the lyric', () => {
    const q = pair(`${ch('G')}            ${ch('D')}`, 'Short');
    const cells = pairToGroups(q.tokens, q.lyric).flat();
    expect(cells.map((c) => c.chord).filter(Boolean)).toEqual(['G', 'D']);
    expect(cells[cells.length - 1].text).toBe('');
  });

  it('lets chords past the end of the lyric wrap one by one', () => {
    // A run of chords after a short lyric used to be one unbreakable word, wider than a phone.
    const q = pair(`${ch('G')}       ${ch('D/F#')} ${ch('Em')} ${ch('C')} ${ch('G')} ${ch('D')} ${ch('Am7')} ${ch('C')}`, 'Short');
    const groups = pairToGroups(q.tokens, q.lyric);
    expect(groups[0].map((c) => c.text).join('')).toBe('Short');
    expect(groups.slice(1).map((g) => g.map((c) => c.chord))).toEqual([['D/F#'], ['Em'], ['C'], ['G'], ['D'], ['Am7'], ['C']]);
  });

  it('labelFits wants about twice the label length plus a gap', () => {
    expect(labelFits(1, 4)).toBe(true);
    expect(labelFits(5, 7)).toBe(false);
    expect(labelFits(5, 12)).toBe(true);
  });
});

describe('PDF proportional layout', () => {
  const measure: Measure = (text, font, size) => text.length * size * (font.startsWith('mono') ? 0.6 : 0.5);
  const o = { size: 10, measure, rename: (n: string) => n, wrap: true, width: 1000 };

  it('draws a word with a chord in it flush, no gap', () => {
    // C on the "h" of "the" (col 14).
    const blocks = parseTab(`${ch('G')}             ${ch('C')}\nWalking down the road`, 'ug');
    const [unit] = buildUnits(blocks, o);
    const runs = unit.rows[1].runs;
    expect(runs.map((r) => [r.text, r.x])).toEqual([
      ['Walking', 0],
      ['down', 40],
      ['t', 65],
      ['he', 70],
      ['road', 85],
    ]);
    expect(unit.rows[0].runs.map((r) => [r.text, r.x])).toEqual([
      ['G', 0],
      ['C', 70],
    ]);
  });

  it('never lets two labels overlap', () => {
    const blocks = parseTab(`${ch('Cmaj7')}${ch('F#m7b5')} ${ch('G')}\nI am`, 'ug');
    const [unit] = buildUnits(blocks, o);
    const labels = unit.rows[0].runs;
    for (let i = 1; i < labels.length; i++) {
      expect(labels[i].x).toBeGreaterThanOrEqual(labels[i - 1].x + labels[i - 1].text.length * 0.92 * 10 * 0.5);
    }
  });

  it('has no empty chord row on wrapped lines without chords', () => {
    const blocks = parseTab(`${ch('G')}\nWalking down the long and winding river road tonight`, 'ug');
    const units = buildUnits(blocks, { ...o, width: 100 });
    expect(units.length).toBeGreaterThan(1);
    expect(units[0].rows).toHaveLength(2);
    for (const u of units.slice(1)) expect(u.rows).toHaveLength(1);
  });
});

describe('source lines', () => {
  it('records where each block came from', () => {
    const blocks = parseTab(`[Verse]\n${ch('G')}\nHello\n\nplain\n[tab]e|-----0-----|\nB|---1-----|[/tab]`, 'ug');
    expect(blocks.map((b) => (b.kind === 'blank' ? 'blank' : `${b.kind}@${b.line}`))).toEqual([
      'section@0',
      'pair@1',
      'blank',
      'text@4',
      'tab@5',
    ]);
  });
  it('exports chordTokens for the editor', () => {
    expect(chordTokens(`  ${ch('Am')} x2`)).toEqual([
      { col: 2, text: 'Am', chord: true },
      { col: 5, text: 'x2', chord: false },
    ]);
  });
});

describe('drum tabs', () => {
  it('reads drum staff lines as tab', () => {
    for (const l of ['HH|x-x-x-x-|', 'SD|----o---|', 'BD|o-------|', 'C |x-------|', 'Cr|x---------------|', 'T1|------oo|', 'FT|--------o-o-|']) expect(isStaff(l)).toBe(true);
  });
  it('still reads guitar and bass staffs, and not prose with dashes', () => {
    expect(isStaff('e|---0---|')).toBe(true);
    expect(isStaff('Eb|--3-5--|')).toBe(true);
    expect(isStaff('|-5h7-----|  x4')).toBe(true);
    expect(isStaff('Intro: play it like this -- -- -- --')).toBe(false);
    expect(isStaff('Note: lots of words here ---- and more words')).toBe(false);
  });
  it('a drum part is one tab block, monospace', () => {
    const blocks = parseTab('[Intro]\n[tab]Cr|x---------------|\nHH|--x-x-x-x-x-x-x-|\nSD|----o-------o---|\nBD|o-------o-o-----|[/tab]', 'ug');
    expect(blocks.map((b) => b.kind)).toEqual(['section', 'tab']);
    const tab = blocks[1];
    if (tab.kind !== 'tab') throw new Error();
    expect(tab.lines.map((l) => l.kind)).toEqual(['staff', 'staff', 'staff', 'staff']);
  });
});
