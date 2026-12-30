import { describe, expect, it } from 'vitest';
import { parseTab } from '../tabparse';
import fixture from '../testdata/draft-content.json';
import { chordLine, draftContent } from './content';
import {
  barsText,
  beatsPerBar,
  chordChanges,
  cleanChord,
  copyBars,
  deleteBars,
  insertBars,
  lastChord,
  parseProgression,
  pasteBars,
  regrid,
  regridBar,
  setBarCount,
  setCell,
  soundingChords,
  transposeStructure,
} from './grid';
import { attachChord, editText, inlineChords, joinLines, lineFromPair, linesMarkup, moveChord, parsePasted, removeChord, splitLine } from './lyrics';
import {
  borrowedChords,
  chordRoman,
  colorVariations,
  diatonic,
  diatonicSevenths,
  nextChords,
  progressionChords,
  PROGRESSIONS,
  romanFor,
  romanToChord,
  secondaryDominants,
} from './theory';
import type { DraftStructure, LyricLine } from './types';

describe('structure → content (shared with drafts.go)', () => {
  for (const c of fixture as {
    name: string;
    structure: DraftStructure;
    content: string;
  }[]) {
    it(c.name, () => {
      expect(draftContent(c.structure)).toBe(c.content);
    });
  }

  it('reads back through tabparse as sections, chord pairs and words', () => {
    const st: DraftStructure = {
      v: 2,
      sections: [
        {
          id: 'a',
          name: '',
          kind: 'verse',
          repeat: 1,
          chords: [],
          lyrics: [
            {
              text: 'Hold on to the night',
              chords: [
                { at: 0, chord: 'C' },
                { at: 15, chord: 'Am' },
              ],
            },
          ],
        },
      ],
    };
    const blocks = parseTab(draftContent(st), 'ug');
    expect(blocks[0]).toMatchObject({ kind: 'section', label: 'Verse' });
    expect(blocks[1].kind).toBe('pair');
  });
});

describe('chord grid', () => {
  it('counts beats by the time signature', () => {
    expect(beatsPerBar('4/4')).toBe(4);
    expect(beatsPerBar('3/4')).toBe(3);
    expect(beatsPerBar('6/8')).toBe(6);
    expect(beatsPerBar('')).toBe(4);
  });

  it('sets cells, growing the grid', () => {
    const g = setCell([], 1, 2, 'D', 4);
    expect(g).toEqual([
      ['', '', '', ''],
      ['', '', 'D', ''],
    ]);
    expect(setCell(g, 0, 0, 'G', 4)[0][0]).toBe('G');
    expect(g[0][0]).toBe(''); // not changed in place
  });

  it('copies, pastes, inserts and deletes bars', () => {
    const g = [
      ['G', '', '', ''],
      ['D', '', '', ''],
      ['Em', '', 'C', ''],
    ];
    const clip = copyBars(g, 1, 3);
    expect(clip).toEqual([
      ['D', '', '', ''],
      ['Em', '', 'C', ''],
    ]);
    expect(pasteBars(g, 2, clip, 4)).toEqual([
      ['G', '', '', ''],
      ['D', '', '', ''],
      ['D', '', '', ''],
      ['Em', '', 'C', ''],
    ]);
    expect(pasteBars([], 1, [['A', '', '', '']], 4)).toEqual([
      ['', '', '', ''],
      ['A', '', '', ''],
    ]);
    expect(insertBars(g, 0, [['C', '', '', '']]).map((b) => b[0])).toEqual(['C', 'G', 'D', 'Em']);
    expect(deleteBars(g, 0, 2)).toEqual([['Em', '', 'C', '']]);
    expect(setBarCount(g, 4, 4)[3]).toEqual(['', '', '', '']);
    expect(setBarCount(g, 1, 4)).toHaveLength(1);
  });

  it('moves chords to another time signature, keeping their place in the bar', () => {
    expect(regridBar(['G', '', 'D', ''], 3)).toEqual(['G', 'D', '']);
    expect(regridBar(['G', '', 'C', ''], 6)).toEqual(['G', '', '', 'C', '', '']);
    expect(regridBar(['A', 'B', 'C', 'D'], 2)).toEqual(['A', 'D']); // crowded: the last one rings on
    expect(regrid([['G', '', '', '']], 4)).toEqual([['G', '', '', '']]);
  });

  it('knows what chord rings on each beat', () => {
    const g = [
      ['G', '', 'D', ''],
      ['', '', '', ''],
      ['N.C.', '', 'C', ''],
    ];
    expect(soundingChords(g, 'E')[1]).toEqual(['D', 'D', 'D', 'D']);
    expect(soundingChords(g)[2]).toEqual([null, null, 'C', 'C']);
    expect(soundingChords([['', 'A', '', '']], 'E')[0]).toEqual(['E', 'A', 'A', 'A']);
    expect(lastChord(g)).toBe('C');
    expect(
      chordChanges([
        ['G', '', 'G', ''],
        ['D', '', '', ''],
      ]),
    ).toEqual(['G', 'D']);
  });

  it('reads typed progressions', () => {
    expect(parseProgression('G D Em C', 4).bars).toEqual([
      ['G', '', '', ''],
      ['D', '', '', ''],
      ['Em', '', '', ''],
      ['C', '', '', ''],
    ]);
    expect(parseProgression('G D | Em C | % | G . D .', 4).bars).toEqual([
      ['G', '', 'D', ''],
      ['Em', '', 'C', ''],
      ['', '', '', ''],
      ['G', '', 'D', ''],
    ]);
    expect(parseProgression('Am, F, C, G', 3).bars.map((b) => b[0])).toEqual(['Am', 'F', 'C', 'G']);
    const bad = parseProgression('G hello D', 4);
    expect(bad.bad).toEqual(['hello']);
    expect(bad.bars).toHaveLength(2);
    expect(cleanChord('[Am7]')).toBe('Am7');
    expect(cleanChord('nc')).toBe('N.C.');
    expect(cleanChord('Hello')).toBeNull();
  });

  it('writes progressions back as text', () => {
    const g = parseProgression('G D | Em C | % | A', 4).bars;
    expect(barsText(g)).toBe('G . D . | Em . C . | % | A');
    expect(
      barsText([
        ['G', '', '', ''],
        ['', '', 'D', ''],
      ]),
    ).toBe('G | . . D .');
    expect(parseProgression(barsText(g), 4).bars).toEqual(g);
  });

  it('transposes the whole draft', () => {
    const st: DraftStructure = {
      v: 2,
      sections: [
        {
          id: 'a',
          name: '',
          kind: 'verse',
          repeat: 1,
          chords: [
            ['G', '', 'D/F#', ''],
            ['N.C.', '', '', ''],
          ],
          lyrics: [{ text: 'la', chords: [{ at: 0, chord: 'Em' }] }],
        },
      ],
    };
    const t = transposeStructure(st, 3, 'flat');
    expect(t.sections[0].chords).toEqual([
      ['Bb', '', 'F/A', ''],
      ['N.C.', '', '', ''],
    ]);
    expect(t.sections[0].lyrics[0].chords[0].chord).toBe('Gm');
    expect(st.sections[0].chords[0][0]).toBe('G');
  });
});

describe('chords over lyrics', () => {
  const line: LyricLine = { text: 'Hold on to the night', chords: [] };

  it('attaches, moves and removes chords', () => {
    let l = attachChord(line, 15, 'Am');
    l = attachChord(l, 0, 'C');
    expect(l.chords).toEqual([
      { at: 0, chord: 'C' },
      { at: 15, chord: 'Am' },
    ]);
    l = attachChord(l, 0, 'G'); // replaces
    expect(l.chords).toEqual([
      { at: 0, chord: 'G' },
      { at: 15, chord: 'Am' },
    ]);
    l = moveChord(l, 1, 5);
    expect(l.chords).toEqual([
      { at: 0, chord: 'G' },
      { at: 5, chord: 'Am' },
    ]);
    l = moveChord(l, 1, 0); // onto another: takes its place
    expect(l.chords).toEqual([{ at: 0, chord: 'Am' }]);
    expect(removeChord(l, 0).chords).toEqual([]);
  });

  it('keeps chords on their letters while words change', () => {
    const l = attachChord(attachChord(line, 15, 'Am'), 5, 'G'); // G on "on", Am on "night"
    const typed = editText(l, 'Hold on tight to the night');
    expect(typed.chords).toEqual([
      { at: 5, chord: 'G' },
      { at: 21, chord: 'Am' },
    ]);
    const cut = editText(l, 'Hold to the night');
    expect(cut.text.slice(cut.chords[1].at)).toBe('night');
    expect(editText(l, l.text)).toBe(l);
  });

  it('splits and joins lines with their chords', () => {
    const l = attachChord(attachChord(line, 15, 'Am'), 0, 'C');
    const [a, b] = splitLine(l, 15);
    expect(a).toEqual({
      text: 'Hold on to the',
      chords: [{ at: 0, chord: 'C' }],
    });
    expect(b).toEqual({ text: 'night', chords: [{ at: 0, chord: 'Am' }] });
    expect(joinLines(a, b)).toEqual(l);
  });

  it('takes chords typed inline', () => {
    const l = inlineChords({ text: 'Hold [G]on to the [Am]night', chords: [] });
    expect(l).toEqual({
      text: 'Hold on to the night',
      chords: [
        { at: 5, chord: 'G' },
        { at: 15, chord: 'Am' },
      ],
    });
    const kept = { text: 'a [note] here', chords: [] };
    expect(inlineChords(kept)).toBe(kept);
  });

  it('round-trips through the song text and tabparse', () => {
    const lines: LyricLine[] = [
      {
        text: 'Hold on to the night',
        chords: [
          { at: 0, chord: 'C' },
          { at: 8, chord: 'G' },
          { at: 15, chord: 'Am' },
        ],
      },
      { text: 'and let it go', chords: [{ at: 4, chord: 'F' }] },
    ];
    const blocks = parseTab(linesMarkup(lines), 'ug');
    const back = blocks.flatMap((b) => (b.kind === 'pair' ? [lineFromPair(b.tokens, b.lyric)] : []));
    expect(back).toEqual(lines);
  });

  it('moves crowded chords right as the reader does', () => {
    expect(
      chordLine([
        { at: 0, chord: 'Cmaj7' },
        { at: 2, chord: 'G' },
      ]),
    ).toBe('[ch]Cmaj7[/ch] [ch]G[/ch]');
  });

  it('reads pasted chords over lyrics into sections', () => {
    const text = ['[Verse 1]', 'G       D', 'Hold on to me', 'Em      C', 'never let go', '', '[Chorus]', 'C  G  Am  F', '', 'Sing it out'].join('\n');
    const secs = parsePasted(text, 4);
    expect(secs.map((s) => [s.name, s.kind])).toEqual([
      ['Verse 1', 'verse'],
      ['Chorus', 'chorus'],
    ]);
    expect(secs[0].lyrics[0]).toEqual({
      text: 'Hold on to me',
      chords: [
        { at: 0, chord: 'G' },
        { at: 8, chord: 'D' },
      ],
    });
    expect(secs[1].chords.map((b) => b[0])).toEqual(['C', 'G', 'Am', 'F']);
    expect(secs[1].lyrics.at(-1)).toEqual({ text: 'Sing it out', chords: [] });
  });
});

describe('chord helper theory', () => {
  it('names the chords of major keys with roman numerals and functions', () => {
    const c = diatonic('C');
    expect(c.map((x) => x.name)).toEqual(['C', 'Dm', 'Em', 'F', 'G', 'Am', 'Bdim']);
    expect(c.map((x) => x.roman)).toEqual(['I', 'ii', 'iii', 'IV', 'V', 'vi', 'vii°']);
    expect(c.map((x) => x.fn)).toEqual(['tonic', 'subdominant', 'tonic', 'subdominant', 'dominant', 'tonic', 'dominant']);
    expect(diatonic('Bb').map((x) => x.name)).toEqual(['Bb', 'Cm', 'Dm', 'Eb', 'F', 'Gm', 'Adim']);
    expect(diatonic('E').map((x) => x.name)).toEqual(['E', 'F#m', 'G#m', 'A', 'B', 'C#m', 'D#dim']);
    expect(diatonic('F#')[6].name).toBe('Fdim'); // E#, spelt by pitch
    expect(diatonic('nope')).toEqual([]);
  });

  it('handles minor keys and modes', () => {
    expect(diatonic('Am').map((x) => x.name)).toEqual(['Am', 'Bdim', 'C', 'Dm', 'Em', 'F', 'G']);
    expect(diatonic('Am').map((x) => x.roman)).toEqual(['i', 'ii°', '♭III', 'iv', 'v', '♭VI', '♭VII']);
    expect(diatonic('Dm').map((x) => x.name)).toEqual(['Dm', 'Edim', 'F', 'Gm', 'Am', 'Bb', 'C']);
    expect(diatonic('Am', 'harmonic').map((x) => x.name)).toEqual(['Am', 'Bdim', 'Caug', 'Dm', 'E', 'F', 'G#dim']);
    expect(diatonic('D', 'dorian').map((x) => x.name)).toEqual(['Dm', 'Em', 'F', 'G', 'Am', 'Bdim', 'C']);
    expect(diatonic('G', 'mixolydian').map((x) => x.roman)).toEqual(['I', 'ii', 'iii°', 'IV', 'v', 'vi', '♭VII']);
    expect(diatonic('E', 'phrygian')[1].name).toBe('F');
    expect(diatonic('F', 'lydian')[1].name).toBe('G');
    expect(diatonicSevenths('C').map((x) => x.name)).toEqual(['Cmaj7', 'Dm7', 'Em7', 'Fmaj7', 'G7', 'Am7', 'Bm7b5']);
  });

  it('reads and writes roman numerals', () => {
    expect(romanFor(10, 'maj')).toBe('♭VII');
    expect(romanFor(6, 'dim')).toBe('♯iv°');
    expect(romanToChord('IV', 'G')).toBe('C');
    expect(romanToChord('bVII', 'G')).toBe('F');
    expect(romanToChord('V7/V', 'C')).toBe('D7');
    expect(romanToChord('ii7', 'C')).toBe('Dm7');
    expect(romanToChord('vii°', 'C')).toBe('Bdim');
    expect(romanToChord('♭VI', 'Em')).toBe('C');
    expect(chordRoman('G7', 'C')).toBe('V7');
    expect(chordRoman('Bb', 'C')).toBe('♭VII');
    expect(chordRoman('Am', 'C')).toBe('vi');
    expect(chordRoman('Fmaj7', 'C')).toBe('IVmaj7');
  });

  it('suggests what comes next', () => {
    const afterV = nextChords('G', 'C');
    expect(afterV[0]).toMatchObject({ chord: 'C', why: 'resolves home' });
    expect(afterV.map((s) => s.chord)).toContain('Am');
    const afterIV = nextChords('F', 'C').map((s) => s.chord);
    expect(afterIV.slice(0, 2)).toEqual(['G', 'C']);
    expect(afterIV).toContain('Fm'); // borrowed iv
    const afterI = nextChords('C', 'C');
    expect(afterI.some((s) => s.kind === 'secondary')).toBe(true);
    const start = nextChords(null, 'G');
    expect(start[0].chord).toBe('G');
    // From outside the key: a secondary dominant resolves down a fifth.
    expect(nextChords('E7', 'C')[0].chord).toBe('Am');
    // Minor keys.
    expect(nextChords('Am', 'Am').map((s) => s.chord)).toEqual(expect.arrayContaining(['Dm', 'F', 'G', 'E']));
    expect(nextChords('D', 'Em')[0].chord).toBe('Em'); // ♭VII → i
    expect(nextChords('G', 'Em')[0].chord).toBe('C'); // ♭III → ♭VI
  });

  it('lists borrowed chords and secondary dominants', () => {
    expect(borrowedChords('C').map((s) => s.chord)).toEqual(['Fm', 'Bb', 'Ab', 'Eb', 'Gm', 'Db']);
    expect(
      borrowedChords('Am')
        .map((s) => s.chord)
        .slice(0, 3),
    ).toEqual(['D', 'E', 'A']);
    expect(secondaryDominants('C').map((s) => s.chord)).toEqual(['A7', 'B7', 'C7', 'D7', 'E7']);
    expect(secondaryDominants('G')[0].why).toBe('leads to Am');
  });

  it('offers colour variations', () => {
    expect(colorVariations('G')).toEqual(['Gsus2', 'Gsus4', 'Gadd9', 'Gmaj7', 'G6', 'G7', 'G/B']);
    expect(colorVariations('Am')).toContain('Am7');
    expect(colorVariations('Am')).toContain('Am/C');
    expect(colorVariations('x')).toEqual([]);
  });

  it('plays the progression table in any key', () => {
    const p = (id: string) => PROGRESSIONS.find((x) => x.id === id)!;
    expect(progressionChords(p('pop'), 'G')).toEqual(['G', 'D', 'Em', 'C']);
    expect(progressionChords(p('iiVI'), 'C')).toEqual(['Dm7', 'G7', 'Cmaj7', 'Cmaj7']);
    expect(progressionChords(p('andalusian'), 'Am')).toEqual(['Am', 'G', 'F', 'E']);
    expect(progressionChords(p('andalusian'), 'C')).toEqual(['Am', 'G', 'F', 'E']); // from the relative minor
    expect(progressionChords(p('pop'), 'Em')).toEqual(['G', 'D', 'Em', 'C']);
    expect(progressionChords(p('blues'), 'A')).toHaveLength(12);
    expect(progressionChords(p('blues'), 'A')[4]).toBe('D7');
  });
});
