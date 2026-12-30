import { describe, expect, it } from 'vitest';
import { loadChordDb, lookupChord } from '../chorddb';
import { pianoChord } from '../piano';
import { chordMidi, midiToHz, pianoMidi, shapeMidi, theoryMidi, TUNINGS } from './voicing';

describe('shapeMidi', () => {
  it('reads an open shape in standard tuning, muted strings silent', () => {
    // C (x32010): C3 E3 G3 C4 E4
    const c = { frets: [-1, 3, 2, 0, 1, 0], fingers: [], baseFret: 1, barres: [] };
    expect(shapeMidi(c, 'guitar')).toEqual([null, 48, 52, 55, 60, 64]);
  });
  it('counts frets from baseFret, but open strings stay open', () => {
    // C barre at the 3rd fret (x35553 written as 1,3,3,3,1 from base 3)
    const barre = { frets: [-1, 1, 3, 3, 3, 1], fingers: [], baseFret: 3, barres: [1] };
    expect(shapeMidi(barre, 'guitar')).toEqual([null, 48, 55, 60, 64, 67]);
    const open = { frets: [0, 2, 2, 1, 0, 0], fingers: [], baseFret: 5, barres: [] };
    expect(shapeMidi(open, 'guitar')[0]).toBe(40);
    expect(shapeMidi(open, 'guitar')[1]).toBe(45 + 6);
  });
  it('a capo raises every string, open ones included', () => {
    const g = { frets: [3, 2, 0, 0, 0, 3], fingers: [], baseFret: 1, barres: [] };
    expect(shapeMidi(g, 'guitar', 2)).toEqual([45, 49, 52, 57, 61, 69]);
  });
  it('uses re-entrant GCEA on ukulele', () => {
    expect(TUNINGS.ukulele).toEqual([67, 60, 64, 69]);
    const c = { frets: [0, 0, 0, 3], fingers: [], baseFret: 1, barres: [] };
    expect(shapeMidi(c, 'ukulele')).toEqual([67, 60, 64, 72]);
  });
});

describe('chordMidi', () => {
  it('plays the shape shown in the diagram, voicing by voicing', async () => {
    await loadChordDb('guitar');
    expect(chordMidi('C', 'guitar')).toEqual({ notes: [48, 52, 55, 60, 64], source: 'shape' });
    const shapes = lookupChord('C', 'guitar')!.shapes;
    const second = shapeMidi(shapes[1], 'guitar').filter((n) => n !== null);
    expect(chordMidi('C', 'guitar', { voicing: 1 }).notes).toEqual(second);
    // Wraps around like the diagram's ‹ › buttons.
    expect(chordMidi('C', 'guitar', { voicing: shapes.length }).notes).toEqual([48, 52, 55, 60, 64]);
  });
  it('sounds a capo’d shape higher by the capo', async () => {
    await loadChordDb('guitar');
    // G shapes with capo 2 sound as A.
    expect(chordMidi('G', 'guitar', { capo: 2 }).notes).toEqual([45, 49, 52, 57, 61, 69]);
    const a = chordMidi('G', 'guitar', { capo: 2 }).notes.map((n) => n % 12);
    expect(new Set(a)).toEqual(new Set([9, 1, 4])); // A C# E
  });
  it('leaves muted strings out', async () => {
    await loadChordDb('guitar');
    // D (xx0232): four strings
    expect(chordMidi('D', 'guitar').notes).toEqual([50, 57, 62, 66]);
  });
  it('plays ukulele shapes on GCEA', async () => {
    await loadChordDb('ukulele');
    expect(chordMidi('C', 'ukulele')).toEqual({ notes: [67, 60, 64, 72], source: 'shape' });
    expect(chordMidi('Am', 'ukulele').notes).toEqual([69, 60, 64, 69]);
  });
  it('plays piano voicings and inversions as drawn, from C3', () => {
    expect(chordMidi('C', 'piano')).toEqual({ notes: [48, 52, 55], source: 'piano' });
    expect(chordMidi('C', 'piano', { voicing: 1 }).notes).toEqual(pianoMidi(pianoChord('C', 1)!));
    expect(chordMidi('Am', 'piano').notes).toEqual([57, 60, 64]);
    // Slash chord: bass lowest.
    expect(chordMidi('C/E', 'piano').notes[0] % 12).toBe(4);
  });
  it('falls back to chord theory when there is no shape', () => {
    const notes = theoryMidi('C', 'guitar');
    expect(notes[0]).toBe(48); // C3 bass, low on the neck
    expect(new Set(notes.map((n) => n % 12))).toEqual(new Set([0, 4, 7]));
    const g = theoryMidi('G7', 'guitar');
    expect(g[0]).toBe(43); // G2
    expect(new Set(g.map((n) => n % 12))).toEqual(new Set([7, 11, 2, 5]));
    for (const n of g) expect(n).toBeGreaterThanOrEqual(40);
    // Slash bass goes lowest.
    expect(theoryMidi('C/E', 'guitar')[0]).toBe(40);
    // Ukulele stays around middle C.
    const u = theoryMidi('F', 'ukulele');
    for (const n of u) expect(n).toBeGreaterThanOrEqual(60);
    expect(new Set(u.map((n) => n % 12))).toEqual(new Set([5, 9, 0]));
  });
  it('plays nothing for text that is not a chord', async () => {
    await loadChordDb('guitar');
    expect(chordMidi('N.C.', 'guitar')).toEqual({ notes: [], source: 'none' });
    expect(chordMidi('xyz', 'piano')).toEqual({ notes: [], source: 'none' });
  });
});

describe('midiToHz', () => {
  it('tunes A4 to 440', () => {
    expect(midiToHz(69)).toBe(440);
    expect(midiToHz(57)).toBeCloseTo(220);
  });
});
