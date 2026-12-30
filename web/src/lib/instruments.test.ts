import { describe, expect, it } from 'vitest';
import { diagramsReady, loadChordDb, loadDiagrams, lookupChord } from './chorddb';
import { inversionCount, isBlack, pianoChord, whiteIndex } from './piano';
import { prepareSong } from './songprep';

describe('ukulele library', () => {
  it('loads separately from guitar and looks up GCEA shapes', async () => {
    await loadChordDb('ukulele');
    expect(diagramsReady('ukulele')).toBe(true);
    expect(lookupChord('C', 'ukulele')?.shapes[0].frets).toEqual([0, 0, 0, 3]);
    expect(lookupChord('Am', 'ukulele')?.shapes[0].frets).toEqual([2, 0, 0, 0]);
    expect(lookupChord('G', 'ukulele')?.shapes[0].frets).toEqual([0, 2, 3, 2]);
    // Sharps map onto the library's flat keys.
    expect(lookupChord('C#m', 'ukulele')?.approx).toBeNull();
    expect(lookupChord('F#7', 'ukulele')?.approx).toBeNull();
    expect(lookupChord('Bø', 'ukulele')?.approx).toBeNull();
  });
  it('has no slash chords, so shows the chord without its bass', async () => {
    await loadChordDb('ukulele');
    expect(lookupChord('G/B', 'ukulele')?.approx).toMatch(/bass B/);
    expect(lookupChord('G/B', 'ukulele')?.shapes[0].frets).toEqual([0, 2, 3, 2]);
  });
  it('builds power chords on four strings', async () => {
    await loadChordDb('ukulele');
    expect(lookupChord('C5', 'ukulele')?.shapes[0]).toMatchObject({ frets: [-1, 0, 3, 3], baseFret: 1 });
    expect(lookupChord('D5', 'ukulele')?.shapes[0]).toMatchObject({ frets: [-1, 1, 4, 4], baseFret: 2 });
  });
  it('keeps the guitar and ukulele caches apart', async () => {
    await Promise.all([loadChordDb('guitar'), loadChordDb('ukulele')]);
    expect(lookupChord('C', 'guitar')?.shapes[0].frets.length).toBe(6);
    expect(lookupChord('C', 'ukulele')?.shapes[0].frets.length).toBe(4);
  });
  it('piano needs nothing loaded', async () => {
    expect(diagramsReady('piano')).toBe(true);
    await expect(loadDiagrams('piano')).resolves.toBeUndefined();
  });
});

describe('piano voicings', () => {
  it('stacks triads and sevenths from the root', () => {
    expect(pianoChord('C')).toMatchObject({ keys: [0, 4, 7], root: 0, bass: null, octaves: 2, notes: ['C', 'E', 'G'], approx: null });
    expect(pianoChord('Am')).toMatchObject({ keys: [9, 12, 16], root: 9, notes: ['A', 'C', 'E'] });
    expect(pianoChord('G7')?.keys).toEqual([7, 11, 14, 17]);
    expect(pianoChord('Fmaj7')?.keys).toEqual([5, 9, 12, 16]);
    expect(pianoChord('Bdim')?.keys).toEqual([11, 14, 17]);
    expect(pianoChord('Dsus4')?.keys).toEqual([2, 7, 9]);
  });
  it('understands aliases and spells flats', () => {
    expect(pianoChord('Bbmaj7')).toMatchObject({ keys: [10, 14, 17, 21], notes: ['B♭', 'D', 'F', 'A'] });
    expect(pianoChord('F#m7')).toMatchObject({ keys: [6, 9, 13, 16], notes: ['F♯', 'A', 'C♯', 'E'] });
    expect(pianoChord('Cø')?.keys).toEqual([0, 3, 6, 10]);
    expect(pianoChord('E5')?.keys).toEqual([4, 11]);
    expect(pianoChord('Asus')?.keys).toEqual([9, 14, 16]);
  });
  it('grows the keyboard for wide chords', () => {
    const b13 = pianoChord('B13')!;
    expect(b13.keys[b13.keys.length - 1]).toBe(32);
    expect(b13.octaves).toBe(3);
  });
  it('puts a slash bass lowest', () => {
    expect(pianoChord('C/G')).toMatchObject({ keys: [7, 12, 16], root: 12, bass: 7, octaves: 2 });
    expect(pianoChord('D/F#')).toMatchObject({ keys: [6, 9, 14], root: 14, bass: 6 });
    // The bass isn't doubled, and the chord stays close so it fits two octaves.
    expect(pianoChord('C/E')?.keys).toEqual([4, 7, 12]);
    expect(pianoChord('F/A')).toMatchObject({ keys: [9, 12, 17], root: 17, octaves: 2 });
    expect(pianoChord('Am7/G')).toMatchObject({ keys: [7, 9, 12, 16], root: 9 });
    expect(pianoChord('G/G')).toMatchObject({ keys: [7, 11, 14], root: 7 });
    expect(pianoChord('C9/E')).toMatchObject({ keys: [4, 7, 10, 12, 14], octaves: 2 });
  });
  it('inverts, keeping track of the root', () => {
    expect(pianoChord('C', 1)).toMatchObject({ keys: [4, 7, 12], root: 12 });
    expect(pianoChord('C', 2)).toMatchObject({ keys: [7, 12, 16], root: 12 });
    expect(pianoChord('C', 3)).toMatchObject({ keys: [0, 4, 7] }); // wraps around
    expect(pianoChord('A', 1)).toMatchObject({ keys: [1, 4, 9], root: 9 }); // moved down to the first octave
    expect(inversionCount(3)).toBe(3);
    expect(inversionCount(6)).toBe(4);
  });
  it('spells notes by their degree in the chord', () => {
    expect(pianoChord('E')?.notes).toEqual(['E', 'G♯', 'B']);
    expect(pianoChord('Cm')?.notes).toEqual(['C', 'E♭', 'G']);
    expect(pianoChord('C7')?.notes).toEqual(['C', 'E', 'G', 'B♭']);
    expect(pianoChord('Ab')?.notes).toEqual(['A♭', 'C', 'E♭']);
    expect(pianoChord('C#m')?.notes).toEqual(['C♯', 'E', 'G♯']);
    expect(pianoChord('Bdim7')?.notes).toEqual(['B', 'D', 'F', 'A♭']);
    expect(pianoChord('Cdim7')?.notes).toEqual(['C', 'E♭', 'G♭', 'B♭♭']);
    expect(pianoChord('E7#9')?.notes).toEqual(['E', 'G♯', 'B', 'D', 'F♯♯']);
    expect(pianoChord('D/F#')?.notes).toEqual(['F♯', 'A', 'D']);
    expect(pianoChord('Bb/D')?.notes).toEqual(['D', 'F', 'B♭']);
  });
  it('falls back for chords it does not know', () => {
    const c = pianoChord('G7sus4add13');
    expect(c?.approx).toMatch(/showing G7sus4/);
    expect(pianoChord('N.C.')).toBeNull();
  });
  it('lays out keys', () => {
    expect([0, 1, 2, 3, 4, 5, 6].map(isBlack)).toEqual([false, true, false, true, false, false, true]);
    expect(whiteIndex(0)).toBe(0);
    expect(whiteIndex(4)).toBe(2);
    expect(whiteIndex(11)).toBe(6);
    expect(whiteIndex(12)).toBe(7);
    expect(whiteIndex(1)).toBe(1); // a black key sits on the line after its white key
  });
});

describe('sounding chords for uke and piano', () => {
  const song = { title: 't', artist: '', key: 'G', capo: 2, tuning: '', tuning_name: '', content: '[ch]G[/ch] [ch]Em[/ch] [ch]C[/ch]', format: 'ug' };
  it('guitar shows shapes for the capo; the sounding key includes the tab capo', () => {
    const p = prepareSong(song, 1, 2, 'auto');
    expect(p.chords).toEqual(['Ab', 'Fm', 'Db']); // shapes under capo 2
    expect(p.soundingKey).toBe('Bb');
    const none = prepareSong(song, 1, 0, 'auto');
    expect(none.shapesKey).toBe('Bb');
    expect(none.soundingKey).toBe('Bb');
  });
  it('ukulele and piano ignore the capo and show what sounds', () => {
    for (const inst of ['ukulele', 'piano'] as const) {
      const p = prepareSong(song, 1, 5, 'auto', undefined, inst);
      expect(p.capo).toBe(0);
      expect(p.chords).toEqual(['Bb', 'Gm', 'Eb']);
      expect(p.shapesKey).toBe('Bb');
      expect(p.soundingKey).toBe('Bb');
      expect(p.instrument).toBe(inst);
    }
  });
});
