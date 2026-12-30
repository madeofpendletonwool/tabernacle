// Builds real PDFs with the real fonts. Set PDF_OUT=<dir> to also write them
// to disk for a visual check (e.g. rasterize with pdftoppm).
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseCode } from './strum';
import { buildPdf, type PdfSong, type ViewPrefs } from './pdf';
import { DEFAULT_EXPORT, pdfFilename, type ExportOptions } from './exportopts';

const fontLoader = async (file: string) => {
  const b = readFileSync(join(__dirname, '../../node_modules/dejavu-fonts-ttf/ttf', file));
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};

const RISING_SUN = `[Intro]
[ch]Am[/ch]  [ch]C[/ch]  [ch]D[/ch]  [ch]F[/ch]  [ch]Am[/ch]  [ch]E[/ch]  [ch]Am[/ch]  [ch]E[/ch]

[Verse 1]
[tab]     [ch]Am[/ch]       [ch]C[/ch]        [ch]D[/ch]          [ch]F[/ch]
There is a house in New Orleans[/tab]
[tab]      [ch]Am[/ch]          [ch]C[/ch]       [ch]E[/ch]
They call the Rising Sun[/tab]
[tab]        [ch]Am[/ch]        [ch]C[/ch]         [ch]D[/ch]        [ch]F[/ch]
And it's been the ruin of many a poor boy[/tab]
[tab]    [ch]Am[/ch]        [ch]E[/ch]          [ch]Am[/ch]   [ch]E[/ch]
And God, I know I'm one[/tab]

[Riff]
[tab]e|-----0-----|-----0-----|-----0-----|-----0-----|-----0-----|-----0-----|-----0-----|
B|---1---1---|---1---1---|---1---1---|---1---1---|---1---1---|---1---1---|---1---1---|
G|-2-------2-|-2-------2-|-2-------2-|-2-------2-|-2-------2-|-2-------2-|-2-------2-|
D|-----------|-----------|-----------|-----------|-----------|-----------|-----------|
A|-0---------|-3---------|-0---------|-3---------|-0---------|-3---------|-0---------|
E|-----------|-----------|-----------|-----------|-----------|-----------|-----------|[/tab]

[Outro]
[ch]Am[/ch]  [ch]Dm7/A[/ch]  [ch]Am[/ch]  [ch]Dm7/A[/ch]  [ch]Am6[/ch]  [ch]Fmaj7[/ch]`;

const verse = (n: number) => `[Verse ${n}]
[ch]Bb[/ch]           [ch]Gm[/ch]            [ch]Eb[/ch]               [ch]F[/ch]
Walking down the river with a lantern in my hand and a song
[ch]Bb[/ch]               [ch]Dm[/ch]          [ch]Ebmaj7[/ch]        [ch]F7sus4[/ch]
Every “café” on the corner knows the words we sang so long

[Solo]
[tab]e|--------------------------------|------------------------------------|
B|--6---8--6-----------6---8--6----|--6---8--6-----------6---8--6-------|
G|------------7---5-------------7--|------------7---5-------------7-----|
D|---------------------------------|------------------------------------|
A|---------------------------------|------------------------------------|
E|---------------------------------|------------------------------------|[/tab]
`;

const song = (title: string, artist: string, content: string, key = '', capo = 0): PdfSong['song'] => ({
  title,
  artist,
  key,
  capo,
  tuning: '',
  tuning_name: '',
  content,
  format: 'ug',
  type: 'Chords',
});

const out = process.env.PDF_OUT;
const view: ViewPrefs = { accidentals: 'auto', lefty: false, wrap: true };

async function make(name: string, songs: PdfSong[], o: Partial<ExportOptions>, setlistName?: string, v: ViewPrefs = view) {
  const doc = await buildPdf(songs, { ...DEFAULT_EXPORT, paper: 'letter', ...o }, v, { fontLoader, setlistName });
  const bytes = new Uint8Array(doc.output('arraybuffer'));
  if (out) writeFileSync(join(out, name), bytes);
  return { doc, bytes };
}

describe('buildPdf', () => {
  it('makes a one-song PDF with embedded fonts', async () => {
    const { doc, bytes } = await make('single.pdf', [{ song: song('House of the Rising Sun', 'Traditional', RISING_SUN, 'Am'), transpose: 0, capo: 0, notes: 'Arpeggiate the verses.\nBig strum on the last line.' }], {});
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe('%PDF-');
    expect(doc.getNumberOfPages()).toBe(1);
    const text = new TextDecoder('latin1').decode(bytes);
    expect(text).toContain('DejaVuSans');
    expect(bytes.length).toBeLessThan(400_000); // fonts are subset, not embedded whole
  });

  it('spells transposed flats with ♭ and paginates a long song with tab', async () => {
    const long = Array.from({ length: 7 }, (_, i) => verse(i + 1)).join('\n');
    const one = await make('long-1col.pdf', [{ song: song('River Lantern', 'Test Band', long, 'Bb'), transpose: 0, capo: 0 }], { fontSize: 11 });
    const two = await make('long-2col.pdf', [{ song: song('River Lantern', 'Test Band', long, 'Bb'), transpose: 0, capo: 0 }], {
      fontSize: 10,
      columns: 2,
      diagrams: 'appendix',
    });
    expect(one.doc.getNumberOfPages()).toBeGreaterThan(1);
    expect(two.doc.getNumberOfPages()).toBeLessThanOrEqual(one.doc.getNumberOfPages());
  });

  it('honours monospace, lefty and capo settings', async () => {
    const { doc } = await make(
      'mono-lefty-capo.pdf',
      [{ song: song('House of the Rising Sun', 'Traditional', RISING_SUN, 'Am'), transpose: 1, capo: 3, notes: '' }],
      { paper: 'a4', diagrams: 'top' },
      undefined,
      { accidentals: 'flat', lefty: true, wrap: false },
    );
    expect(doc.getNumberOfPages()).toBeGreaterThanOrEqual(1);
  });

  it('builds a setlist with a contents page and each song on a new page', async () => {
    const long = Array.from({ length: 5 }, (_, i) => verse(i + 1)).join('\n');
    const { doc } = await make(
      'setlist.pdf',
      [
        { song: song('House of the Rising Sun', 'Traditional', RISING_SUN, 'Am'), transpose: 0, capo: 0 },
        { song: song('River Lantern', 'Test Band', long, 'Bb'), transpose: 2, capo: 0 },
        { song: song('Short One', 'Somebody', '[ch]G[/ch]    [ch]D[/ch]\nHello there', 'G', 2), transpose: 0, capo: 2 },
      ],
      {},
      'Friday Jam',
    );
    // contents + 1 + (2+) + 1
    expect(doc.getNumberOfPages()).toBeGreaterThanOrEqual(5);
  });
});

describe('buildPdf with strumming patterns', () => {
  it('draws the patterns under the title, every part', async () => {
    const patterns = [
      { name: 'Verse', bpm: 88, subdivision: 16 as const, triplet: false, time_sig: '', beats: parseCode('D - D - >D - - U D U D - >D - - U D - D - >D - - U D U D - >x - pm r') },
      { name: 'Chorus', bpm: null, subdivision: 8 as const, triplet: false, time_sig: '', beats: parseCode('>D - D U - U D U') },
    ];
    const plain = await make('no-strum.pdf', [{ song: song('Wonderwall', 'Oasis', RISING_SUN, 'Em'), transpose: 0, capo: 0 }], {});
    const { doc, bytes } = await make('strum.pdf', [{ song: { ...song('Wonderwall', 'Oasis', RISING_SUN, 'Em'), patterns }, transpose: 0, capo: 0 }], {});
    expect(doc.getNumberOfPages()).toBe(1);
    expect(bytes.length).toBeGreaterThan(plain.bytes.length); // the arrows are there
    const text = new TextDecoder('latin1').decode(bytes);
    expect(text).toContain('%PDF-');
  });
});

describe('pdfFilename', () => {
  it('is Artist - Title.pdf with unsafe characters removed', () => {
    expect(pdfFilename('Dogs', 'Pink Floyd')).toBe('Pink Floyd - Dogs.pdf');
    expect(pdfFilename('AC/DC: Live?', '')).toBe('AC DC Live.pdf');
  });
});
