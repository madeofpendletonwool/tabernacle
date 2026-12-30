import { describe, expect, it } from 'vitest';
import { parseTab, type Block } from './tabparse';
import { chartBlocks, viewBlocks } from './views';
import { countLines } from './tempo';
import { prepareSong } from './songprep';
import { simplifyChord } from './simplify';

const SONG = `[Intro]
[ch]Em[/ch]  [ch]G[/ch]  [ch]D[/ch]  [ch]A7sus4[/ch]
[ch]Em[/ch]  [ch]G[/ch]  [ch]D[/ch]  [ch]A7sus4[/ch]

[Riff]
[ch]Em[/ch]          [ch]G[/ch]
e|-----0-----3---|
B|---0---0-----3-|
G|-0-------0-----|

[Verse]
[ch]Em[/ch]            [ch]G[/ch]
Sunday is gonna be the one
[ch]D[/ch]                 [ch]A7sus4[/ch]
That they're gonna bring it home to you
[ch]Em[/ch]            [ch]G[/ch]
By noon we could've maybe
[ch]D[/ch]                [ch]A7sus4[/ch]
Finished what we came to do
(spoken: yeah)

[Chorus]
[ch]C[/ch]  [ch]D[/ch]  [ch]Em[/ch]  x2
[ch]C[/ch]  [ch]D[/ch]  [ch]Em[/ch]  x2
N.C.

[Outro]
Just a lyric with no chords`;

const blocks = parseTab(SONG, 'ug');
const names = (bs: Block[]) => bs.map((b) => b.kind);
const rowText = (r: { tokens: { text: string }[]; repeat: number }) => r.tokens.map((t) => t.text).join(' ') + (r.repeat > 1 ? ` ×${r.repeat}` : '');

describe('view modes', () => {
  it('full is the song as parsed', () => {
    expect(viewBlocks(blocks, 'full')).toBe(blocks);
  });

  it('drops sections left empty', () => {
    const b = parseTab('[Solo]\ne|--3--3--3--3--|\nB|--3--3--3--3--|\n\n[Verse]\n[ch]G[/ch]\nla\n', 'ug');
    expect(viewBlocks(b, 'chords').flatMap((x) => (x.kind === 'section' ? [x.label] : []))).toEqual(['Verse']);
    expect(viewBlocks(parseTab('[Intro]\n[ch]G[/ch] [ch]C[/ch]\n\n[Verse]\n[ch]G[/ch]\nla\n', 'ug'), 'lyrics')[0]).toMatchObject({ kind: 'section', label: 'Verse' });
  });

  it('chords + lyrics drops tab staffs, keeps their chord line', () => {
    const v = viewBlocks(blocks, 'chords');
    expect(v.some((b) => b.kind === 'tab')).toBe(false);
    const riff = v.findIndex((b) => b.kind === 'section' && b.label === 'Riff');
    expect(v[riff + 1]).toMatchObject({ kind: 'chords' });
    // Four verse lines, and the chorus line that "N.C." sits under.
    expect(v.filter((b) => b.kind === 'pair')).toHaveLength(5);
    expect(v.some((b) => b.kind === 'text' && b.text.includes('spoken'))).toBe(true);
  });

  it('lyrics only keeps words, no chords', () => {
    const v = viewBlocks(blocks, 'lyrics');
    expect(v.some((b) => b.kind === 'chords' || b.kind === 'pair' || b.kind === 'tab')).toBe(false);
    const text = v.flatMap((b) => (b.kind === 'text' ? [b.text] : []));
    expect(text[0]).toBe('Sunday is gonna be the one');
    expect(text).toContain('Just a lyric with no chords');
    expect(v[v.length - 1].kind).not.toBe('blank');
  });
});

describe('chords-only chart', () => {
  const chart = chartBlocks(blocks);
  const charts = chart.filter((b) => b.kind === 'chart');

  it('groups chord lines per section, without lyrics or tabs', () => {
    const labels = chart.flatMap((b) => (b.kind === 'section' ? [b.label] : []));
    // The outro has only a lyric: nothing to chart, so it's left out.
    expect(labels).toEqual(['Intro', 'Riff', 'Verse', 'Chorus']);
    expect(chart.some((b) => b.kind === 'text' || b.kind === 'pair' || b.kind === 'tab')).toBe(false);
  });

  it('collapses identical consecutive lines into ×N', () => {
    const intro = charts[0];
    if (intro.kind !== 'chart') throw new Error();
    expect(intro.rows.map(rowText)).toEqual(['Em G D A7sus4 ×2']);
    const verse = charts[2];
    if (verse.kind !== 'chart') throw new Error();
    // Em G / D A7sus4 alternate: nothing to merge.
    expect(verse.rows.map(rowText)).toEqual(['Em G', 'D A7sus4', 'Em G', 'D A7sus4']);
  });

  it('keeps x2 and N.C. tokens', () => {
    const chorus = charts[3];
    if (chorus.kind !== 'chart') throw new Error();
    // Two "C D Em x2" lines: played four times.
    expect(chorus.rows.map(rowText)).toEqual(['C D Em ×4', 'N.C.']);
  });

  it('takes the chords from above a tab', () => {
    const riff = charts[1];
    if (riff.kind !== 'chart') throw new Error();
    expect(riff.rows.map(rowText)).toEqual(['Em G']);
  });

  it('merges lines that only differ before simplifying', () => {
    const b = parseTab('[ch]Cmaj7[/ch] [ch]G[/ch]\n[ch]C[/ch] [ch]G/B[/ch]\n', 'ug');
    expect(chartBlocks(b).filter((x) => x.kind === 'chart').flatMap((x) => (x.kind === 'chart' ? x.rows : []))).toHaveLength(2);
    const merged = chartBlocks(b, (n) => simplifyChord(n, 'easy'));
    const rows = merged.flatMap((x) => (x.kind === 'chart' ? x.rows : []));
    expect(rows).toHaveLength(1);
    expect(rows[0].repeat).toBe(2);
  });

  it('splits songs without sections at blank lines', () => {
    const b = parseTab('[ch]A[/ch] [ch]D[/ch]\nla la\n\n[ch]E[/ch]\nla\n', 'ug');
    expect(names(chartBlocks(b))).toEqual(['chart', 'chart']);
  });

  it('still counts musical lines for tempo pacing', () => {
    // 2 intro + riff chord line + 4 verse + 4 chorus (2 lines, each x2) + N.C.
    expect(countLines(chart)).toBe(12);
  });
});

describe('prepareSong views', () => {
  const song = { title: 't', artist: 'a', key: 'G', capo: 0, tuning: '', tuning_name: '', format: 'ug', content: SONG };
  it('applies the view after simplifying', () => {
    const p = prepareSong(song, 0, 0, 'auto', undefined, 'guitar', { simplify: 'easy', view: 'chart' });
    expect(p.view).toBe('chart');
    expect(p.blocks.some((b) => b.kind === 'chart')).toBe(true);
    expect(p.chords).toContain('A7');
    expect(p.chords).not.toContain('A7sus4');
  });
});
