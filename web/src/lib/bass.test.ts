import { describe, expect, it } from 'vitest';
import { bassInfo, bassMidi, bassRoot, bassShapes } from './bass';
import { lookupChord } from './chorddb';
import { chordMidi } from './audio/voicing';

describe('bass notes for chords', () => {
  it('plays the root, or the slash bass', () => {
    expect(bassInfo('Am7')).toEqual({ note: 'A', pc: 9, fifth: 7 });
    expect(bassInfo('C/G')).toEqual({ note: 'G', pc: 7, fifth: null });
    expect(bassInfo('Bdim')?.fifth).toBe(6);
    expect(bassInfo('Bm7b5')?.fifth).toBe(6);
    expect(bassInfo('Caug')?.fifth).toBe(8);
    expect(bassInfo('H7')).toBeNull();
  });

  it('boxes: root on E or A, fifth and octave above, lowest position first', () => {
    // G: 3rd fret on E (root), 5th fret on A and D.
    const [g] = bassShapes('G');
    expect(g).toMatchObject({ frets: [3, 5, 5, -1], baseFret: 1, root: 0 });
    // C: 3rd fret on A is lower than the 8th on E.
    const [c, cHigh] = bassShapes('C');
    expect(c.root).toBe(1);
    expect(c.frets[0]).toBe(-1);
    expect(c.baseFret).toBe(1);
    expect(c.frets.slice(1)).toEqual([3, 5, 5]);
    expect(cHigh).toMatchObject({ root: 0, baseFret: 8, frets: [1, 3, 3, -1] });
    // Open E and open A.
    expect(bassShapes('E')[0]).toMatchObject({ frets: [0, 2, 2, -1], root: 0 });
    expect(bassShapes('Am')[0]).toMatchObject({ frets: [-1, 0, 2, 2], root: 1 });
    // Slash chord: just the octave; diminished fifth one fret lower.
    expect(bassShapes('C/G')[0].frets).toEqual([3, -1, 5, -1]);
    expect(bassShapes('Bdim')[0]).toMatchObject({ root: 1, frets: [-1, 2, 3, 4] });
  });

  it('is what lookupChord gives for bass (no library to load)', () => {
    expect(lookupChord('G', 'bass')?.shapes[0].root).toBe(0);
    expect(lookupChord('nonsense', 'bass')).toBeNull();
  });

  it('sounds the root and its octave in the bass range', () => {
    expect(bassMidi('G')).toEqual([31, 43]); // G1
    expect(bassMidi('C')).toEqual([36, 48]); // C2 on the A string
    expect(bassMidi('C', 1)).toEqual([36, 48]); // same pitch on the E string, 8th fret
    expect(bassMidi('E')).toEqual([28, 40]);
    expect(bassMidi('D/F#')).toEqual([30, 42]);
    expect(bassRoot('A')).toBe(33);
    expect(chordMidi('Am', 'bass')).toEqual({ notes: [33, 45], source: 'shape' });
    // Something no box exists for still sounds, from theory.
    expect(chordMidi('C', 'bass', { voicing: 0 }).notes[0]).toBe(36);
  });
});
