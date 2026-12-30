import { describe, expect, it } from 'vitest';
import {
  blockInsertion,
  convertPlain,
  editChord,
  highlight,
  looksLikeChordsOverLyrics,
  moveChord,
  nextSectionName,
  placeChord,
  plainSectionHeader,
  serializeChordLine,
  suggestChords,
  tabTemplate,
} from './editor';
import { chordsInSong, parseTab } from './tabparse';

const PLAIN = `Verse 1:
G        D           Em
Walking down the river road
C              G
Every step I take

Chorus
C          G   x2
Oh, carry me home
e|-----0-----|
B|---1---1---|`;

describe('convertPlain', () => {
  const out = convertPlain(PLAIN);
  it('tags chord lines and turns plain section names into headers', () => {
    expect(out.split('\n').slice(0, 3)).toEqual([
      '[Verse 1]',
      '[ch]G[/ch]        [ch]D[/ch]           [ch]Em[/ch]',
      'Walking down the river road',
    ]);
    expect(out).toContain('[Chorus]\n[ch]C[/ch]          [ch]G[/ch]   x2\nOh, carry me home');
  });
  it('keeps chord columns, so chords stay over the same letters', () => {
    const before = parseTab(PLAIN, 'text');
    const after = parseTab(out, 'ug');
    const pairs = (bs: typeof before) => bs.filter((b) => b.kind === 'pair').map((b) => b.kind === 'pair' && b.tokens);
    expect(pairs(after)).toEqual(pairs(before));
  });
  it('leaves lyrics, tab staffs and existing markup alone', () => {
    expect(out).toContain('e|-----0-----|\nB|---1---1---|');
    const mixed = '[Verse]\n[ch]A[/ch]\nHello\nAm   G\nThere';
    expect(convertPlain(mixed)).toBe('[Verse]\n[ch]A[/ch]\nHello\n[ch]Am[/ch]   [ch]G[/ch]\nThere');
    expect(convertPlain('Just some words\nAnd I sing')).toBe('Just some words\nAnd I sing');
  });
  it('normalizes Windows newlines', () => {
    expect(convertPlain('G\r\nla')).toBe('[ch]G[/ch]\nla');
  });
  it('spots the plain format', () => {
    expect(looksLikeChordsOverLyrics(PLAIN)).toBe(true);
    expect(looksLikeChordsOverLyrics('[ch]G[/ch]\nla')).toBe(false);
    expect(looksLikeChordsOverLyrics('Every day I sing\nA song')).toBe(false);
  });
  it('recognizes section names in common spellings', () => {
    expect(plainSectionHeader('Chorus:')).toBe('[Chorus]');
    expect(plainSectionHeader('(pre-chorus)')).toBe('[Pre-Chorus]');
    expect(plainSectionHeader('VERSE 2')).toBe('[Verse 2]');
    expect(plainSectionHeader('Chorus x2')).toBe('[Chorus X2]');
    expect(plainSectionHeader('Verse of the day')).toBeNull();
    expect(plainSectionHeader('[Chorus]')).toBeNull();
  });
});

describe('chord placement in the source', () => {
  const SRC = '[Verse]\n[ch]G[/ch]          [ch]D[/ch]\nWalking down the river road\nNo chords here';

  it('adds a chord to an existing chord line at a lyric column', () => {
    // "river" starts at col 17.
    const out = placeChord(SRC, { chordLine: 1, lyricLine: 2, col: 17 }, 'Em');
    expect(out.split('\n')[1]).toBe('[ch]G[/ch]          [ch]D[/ch]     [ch]Em[/ch]');
    const pair = parseTab(out, 'ug')[1];
    expect(pair.kind === 'pair' && pair.tokens.map((t) => [t.col, t.text])).toEqual([
      [0, 'G'],
      [11, 'D'],
      [17, 'Em'],
    ]);
  });

  it('inserts before existing chords without moving them', () => {
    const out = placeChord(SRC, { chordLine: 1, lyricLine: 2, col: 8 }, 'C');
    const pair = parseTab(out, 'ug')[1];
    expect(pair.kind === 'pair' && pair.tokens.map((t) => [t.col, t.text])).toEqual([
      [0, 'G'],
      [8, 'C'],
      [11, 'D'],
    ]);
  });

  it('renames a chord already at that column', () => {
    const out = placeChord(SRC, { chordLine: 1, lyricLine: 2, col: 11 }, 'Dsus4');
    expect(out.split('\n')[1]).toBe('[ch]G[/ch]          [ch]Dsus4[/ch]');
  });

  it('pushes a chord right only if it would touch the one before', () => {
    const out = placeChord(SRC, { chordLine: 1, lyricLine: 2, col: 1 }, 'Am');
    const pair = parseTab(out, 'ug')[1];
    expect(pair.kind === 'pair' && pair.tokens.map((t) => t.col)).toEqual([0, 2, 11]);
  });

  it('creates a chord line over a lyric that has none', () => {
    const out = placeChord(SRC, { chordLine: null, lyricLine: 3, col: 3 }, 'A');
    expect(out.split('\n').slice(3)).toEqual(['   [ch]A[/ch]', 'No chords here']);
    expect(parseTab(out, 'ug').map((b) => b.kind)).toEqual(['section', 'pair', 'pair']);
  });

  it('keeps [tab] wrappers intact', () => {
    const src = '[tab][ch]G[/ch]       [ch]C[/ch]\nSunday is late[/tab]';
    const out = placeChord(src, { chordLine: 0, lyricLine: 1, col: 4 }, 'D');
    expect(out.split('\n')[0]).toBe('[tab][ch]G[/ch]   [ch]D[/ch]   [ch]C[/ch]');
  });

  it('renames and deletes by token index', () => {
    expect(editChord(SRC, 1, 1, 'A7').text.split('\n')[1]).toBe('[ch]G[/ch]          [ch]A7[/ch]');
    const del = editChord(SRC, 1, 0, null);
    expect(del.removed).toBeNull();
    expect(del.text.split('\n')[1]).toBe('           [ch]D[/ch]');
  });

  it('removes a chord line left empty, keeping its [tab] tag', () => {
    const del = editChord('[tab][ch]G[/ch]\nHello[/tab]', 0, 0, null);
    expect(del).toEqual({ text: '[tab]Hello[/tab]', removed: 0 });
    expect(editChord('[ch]G[/ch]\nHello', 0, 0, null)).toEqual({ text: 'Hello', removed: 0 });
  });

  it('moves a chord along its line', () => {
    const out = moveChord(SRC, { line: 1, index: 1 }, { chordLine: 1, lyricLine: 2, col: 22 });
    const pair = parseTab(out, 'ug')[1];
    expect(pair.kind === 'pair' && pair.tokens.map((t) => [t.col, t.text])).toEqual([
      [0, 'G'],
      [22, 'D'],
    ]);
  });

  it('moves a chord to another lyric, even when its old line disappears', () => {
    const src = '[ch]G[/ch]\nOne\nTwo';
    const out = moveChord(src, { line: 0, index: 0 }, { chordLine: null, lyricLine: 2, col: 1 });
    expect(out).toBe('One\n [ch]G[/ch]\nTwo');
    // Moving the only chord within its own lyric: the line is rebuilt.
    expect(moveChord(src, { line: 0, index: 0 }, { chordLine: 0, lyricLine: 1, col: 2 })).toBe('  [ch]G[/ch]\nOne\nTwo');
  });

  it('serializes tokens with extras', () => {
    expect(serializeChordLine([
      { col: 0, text: 'Am', chord: true },
      { col: 1, text: 'x2', chord: false },
    ])).toBe('[ch]Am[/ch] x2');
  });
});

describe('inserting blocks', () => {
  it('numbers verses', () => {
    expect(nextSectionName('', 'Verse')).toBe('Verse 1');
    expect(nextSectionName('[Verse]\nla', 'Verse')).toBe('Verse 2');
    expect(nextSectionName('[Verse 1]\n[Verse 3]', 'Verse')).toBe('Verse 4');
    expect(nextSectionName('[Verse 1]', 'Chorus')).toBe('Chorus');
  });
  it('makes a tab staff from the tuning', () => {
    const t = tabTemplate('', 4).split('\n');
    expect(t).toEqual(['[tab]', 'e|----|', 'B|----|', 'G|----|', 'D|----|', 'A|----|', 'E|----|', '[/tab]']);
    expect(tabTemplate('D A D G B E', 2).split('\n').slice(1, 7)).toEqual(['E|--|', 'B|--|', 'G|--|', 'D|--|', 'A|--|', 'D|--|']);
    expect(parseTab(tabTemplate('', 8), 'ug').map((b) => b.kind)).toEqual(['tab']);
  });
  it('puts a block on its own lines, after a blank line', () => {
    // Caret mid-line: after that line, with a blank line between.
    expect(blockInsertion('abc\ndef', 1, '[Chorus]')).toEqual({ at: 3, insert: '\n\n[Chorus]\n', caret: 14 });
    // Caret on an empty line that already follows a blank one (or text): right there.
    expect(blockInsertion('abc\n\n\ndef', 5, '[Chorus]')).toEqual({ at: 5, insert: '[Chorus]\n', caret: 14 });
    expect(blockInsertion('abc\n\ndef', 4, '[Chorus]')).toEqual({ at: 4, insert: '\n[Chorus]\n', caret: 14 });
    // Empty document.
    expect(blockInsertion('', 0, '[Intro]')).toEqual({ at: 0, insert: '[Intro]\n', caret: 8 });
    // At the end of the text.
    const r = blockInsertion('la', 2, '[Outro]');
    expect('la'.slice(0, r.at) + r.insert).toBe('la\n\n[Outro]\n');
  });
});

describe('highlight', () => {
  it('wraps chords and headers without changing the characters', () => {
    const src = '[Verse]\n[tab][ch]A<b[/ch] & x[/tab]';
    const html = highlight(src);
    expect(html).toContain('<span class="h-sec">[Verse]</span>');
    expect(html).toContain('<span class="h-ch">A&lt;b</span>');
    const text = html.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    expect(text).toBe(src + '\n');
  });
});

describe('suggestChords', () => {
  it('offers the song chords first, then the vocabulary', () => {
    expect(suggestChords('', ['G', 'D', 'Em'])).toEqual(['G', 'D', 'Em']);
    const s = suggestChords('e', ['Em7', 'G']);
    expect(s.slice(0, 2)).toEqual(['E', 'Em7']);
    expect(s).toContain('Em');
    expect(suggestChords('G', ['G7'])[0]).toBe('G');
    expect(suggestChords('G/B', [])[0]).toBe('G/B');
    expect(suggestChords('C', [], 3)).toEqual(['C', 'C#', 'Cm']);
  });
  it('agrees with the parser on what the song uses', () => {
    expect(chordsInSong(parseTab('[ch]G[/ch] [ch]D[/ch]\nla', 'ug'))).toEqual(['G', 'D']);
  });
});
