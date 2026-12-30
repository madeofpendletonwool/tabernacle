import { describe, expect, it } from 'vitest';
import { chooseAccidentals, looksLikeChord, transposeChord, transposeKey } from './music';
import { chordsInSong, layoutTokens, pairToGroups, parseTab } from './tabparse';
import { loadChordDb, lookupChord } from './chorddb';
import { decodeImportHash } from './bookmarklet';

describe('transpose', () => {
  it('moves roots and bass notes', () => {
    expect(transposeChord('Am7', 2, 'sharp')).toBe('Bm7');
    expect(transposeChord('G/B', 2, 'sharp')).toBe('A/C#');
    expect(transposeChord('C', -1, 'sharp')).toBe('B');
    expect(transposeChord('E', 1, 'flat')).toBe('F');
    expect(transposeChord('F#m7b5', 1, 'sharp')).toBe('Gm7b5');
    expect(transposeChord('Bb', 2, 'flat')).toBe('C');
  });
  it('leaves non-chords alone', () => {
    expect(transposeChord('N.C.', 3, 'sharp')).toBe('N.C.');
  });
  it('spells keys sensibly', () => {
    expect(transposeKey('C', 5)).toBe('F');
    expect(transposeKey('C', 3)).toBe('Eb');
    expect(transposeKey('Em', 1)).toBe('Fm');
    expect(transposeKey('Am', 1)).toBe('Bbm');
    expect(chooseAccidentals('G', 3, [], 'auto')).toBe('flat'); // Bb
    expect(chooseAccidentals('G', 2, [], 'auto')).toBe('sharp'); // A
  });
  it('recognizes chord tokens', () => {
    for (const c of ['A', 'Am', 'C#m7', 'Gsus4', 'Dadd9', 'Bbmaj7', 'G/B', 'E7(#9)', 'F#m7b5', 'Cdim7', 'A5'])
      expect(looksLikeChord(c), c).toBe(true);
    for (const w of ['And', 'Bridge', 'Every', 'Am I', 'Dance']) expect(looksLikeChord(w), w).toBe(false);
  });
});

const UG = `[Intro]\r\n[ch]Em7[/ch]  [ch]G[/ch]  [ch]Dsus4[/ch]  [ch]A7sus4[/ch]\r\n\r\n[Verse 1]\r\n[tab][ch]Em7[/ch]          [ch]G[/ch]\r\nSunday is gonna be the one[/tab]\r\n[tab]            [ch]Dsus4[/ch]               [ch]A7sus4[/ch]\r\nThat they're gonna bring it home to you[/tab]\r\n\r\n[Riff]\r\n[tab]e|-----0-----|\r\nB|---3---3---|\r\nG|-0-------0-|[/tab]`;

describe('parseTab (UG markup)', () => {
  const blocks = parseTab(UG, 'ug');
  it('finds sections, pairs and tab staffs', () => {
    expect(blocks.map((b) => b.kind)).toEqual([
      'section', 'chords', 'blank', 'section', 'pair', 'pair', 'blank', 'section', 'tab',
    ]);
  });
  it('keeps chord columns', () => {
    const pair = blocks[4];
    if (pair.kind !== 'pair') throw new Error();
    expect(pair.lyric).toBe('Sunday is gonna be the one');
    expect(pair.tokens).toEqual([
      { col: 0, text: 'Em7', chord: true },
      { col: 13, text: 'G', chord: true },
    ]);
  });
  it('lists unique chords in order', () => {
    expect(chordsInSong(blocks)).toEqual(['Em7', 'G', 'Dsus4', 'A7sus4']);
  });
  it('groups cells into words without splitting words under a chord', () => {
    const groups = pairToGroups(
      [
        { col: 0, text: 'C', chord: true },
        { col: 9, text: 'G', chord: true },
      ],
      'Hello beautiful world',
    );
    // "beautiful" is split at col 9 ("bea|utiful") but stays one group.
    const words = groups.map((g) => g.map((c) => c.text).join(''));
    expect(words).toEqual(['Hello ', 'beautiful ', 'world']);
    expect(groups[1].map((c) => c.chord)).toEqual([null, 'G']);
    expect(groups[0][0].chord).toBe('C');
  });
  it('pushes chords right when transposing makes them longer', () => {
    const laid = layoutTokens(
      [
        { col: 0, text: 'A', chord: true },
        { col: 2, text: 'B', chord: true },
      ],
      (n) => transposeChord(n, 1, 'sharp'),
    );
    expect(laid).toEqual([
      { col: 0, text: 'A#', chord: true },
      { col: 3, text: 'C', chord: true },
    ]);
  });
});

describe('parseTab (plain text)', () => {
  it('detects chord lines', () => {
    const blocks = parseTab('Verse\nAm      F     C\nI walk a lonely road\nAnd I sing', 'text');
    expect(blocks.map((b) => b.kind)).toEqual(['text', 'pair', 'text']);
  });
});

describe('chord library', () => {
  it('finds shapes, aliases and fallbacks', async () => {
    await loadChordDb();
    expect(lookupChord('C')?.shapes[0].frets).toEqual([-1, 3, 2, 0, 1, 0]);
    expect(lookupChord('Em7')?.approx).toBeNull();
    expect(lookupChord('C#m')?.shapes.length).toBeGreaterThan(0);
    expect(lookupChord('Dbmaj7')?.approx).toBeNull();
    expect(lookupChord('G/B')?.approx).toBeNull();
    expect(lookupChord('Asus')?.approx).toBeNull();
    expect(lookupChord('Bø')?.approx).toBeNull();
    expect(lookupChord('E5')?.shapes[0].frets).toEqual([0, 2, 2, -1, -1, -1]);
    expect(lookupChord('A7sus4')?.approx).toBeNull();
    expect(lookupChord('G7sus4add13')?.approx).toMatch(/showing/);
    expect(lookupChord('D/F#')?.approx).toBeNull();
    expect(lookupChord('Am/E')?.approx).toBeNull();
  });
});

describe('bookmarklet hash', () => {
  it('round-trips', () => {
    const p = { format: 'ug', content: '[ch]A[/ch] 100% #1', title: 'Song' };
    expect(decodeImportHash('#j.' + encodeURIComponent(JSON.stringify(p)))).toEqual(p);
    expect(decodeImportHash('#nope')).toBeNull();
  });
});

describe('bookmarklet script', () => {
  it('reads the UG page store and opens the import page', async () => {
    const { bookmarkletHref } = await import('./bookmarklet');
    const code = decodeURIComponent(bookmarkletHref('http://10.0.0.5:8080').slice('javascript:'.length));
    const store = {
      store: {
        page: {
          data: {
            tab: { id: 27596, song_name: 'Wonderwall', artist_name: 'Oasis', type: 'Chords', tonality_name: 'F#m', rating: 4.8, votes: 100 },
            tab_view: { meta: { capo: 2, tuning: { value: 'E A D G B E', name: 'Standard' } }, wiki_tab: { content: '[ch]Em7[/ch]\r\nToday' } },
          },
        },
      },
    };
    let opened = '';
    const fakeWindow = { name: '', open: (u: string) => ((opened = u), {}) };
    const fakeDocument = {
      title: 'x',
      querySelector: (sel: string) => (sel === '.js-store' ? { getAttribute: () => JSON.stringify(store) } : null),
    };
    new Function('window', 'document', 'location', 'alert', code)(
      fakeWindow,
      fakeDocument,
      {
        href: 'https://tabs.ultimate-guitar.com/tab/oasis/wonderwall-chords-27596#x',
        origin: 'https://tabs.ultimate-guitar.com',
        pathname: '/tab/oasis/wonderwall-chords-27596',
      },
      (m: string) => {
        throw new Error(m);
      },
    );
    expect(opened.startsWith('http://10.0.0.5:8080/import#j.')).toBe(true);
    const p = decodeImportHash(opened.slice(opened.indexOf('#')))!;
    expect(p).toMatchObject({ ug_id: 27596, title: 'Wonderwall', artist: 'Oasis', capo: 2, key: 'F#m', format: 'ug' });
    expect(p.source_url).toBe('https://tabs.ultimate-guitar.com/tab/oasis/wonderwall-chords-27596');
  });
});

describe('6/9 chords', () => {
  it('parse and transpose as one chord, not a slash chord', async () => {
    const { parseChord, transposeChord, looksLikeChord } = await import('./music');
    expect(parseChord('Eb6/9')).toEqual({ root: 'Eb', suffix: '6/9', bass: null });
    expect(parseChord('C6/9/E')).toEqual({ root: 'C', suffix: '6/9', bass: 'E' });
    expect(transposeChord('Eb6/9', -3, 'sharp')).toBe('C6/9');
    expect(looksLikeChord('G6/9')).toBe(true);
    expect(parseChord('G/B')).toEqual({ root: 'G', suffix: '', bass: 'B' });
  });
});
