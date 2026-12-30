import { describe, expect, it } from 'vitest';
import { countChords, estimateKey, fifthsDistance, keyName, keyRelation, parseKey, relationTone } from './keys';

const k = (n: string) => parseKey(n)!;

describe('keys', () => {
  it('parses and spells keys', () => {
    expect(parseKey('Am')).toEqual({ pc: 9, minor: true });
    expect(parseKey('Eb major')).toEqual({ pc: 3, minor: false });
    expect(parseKey('F# minor')).toEqual({ pc: 6, minor: true });
    expect(parseKey('')).toBeNull();
    expect(parseKey('Hello')).toBeNull();
    expect(keyName({ pc: 10, minor: false })).toBe('Bb');
    expect(keyName({ pc: 6, minor: true })).toBe('F#m');
  });

  it('measures the circle of fifths', () => {
    expect(fifthsDistance(k('C'), k('G'))).toBe(1);
    expect(fifthsDistance(k('C'), k('F'))).toBe(1);
    expect(fifthsDistance(k('C'), k('Am'))).toBe(0);
    expect(fifthsDistance(k('C'), k('F#'))).toBe(6);
    expect(fifthsDistance(k('C'), k('Eb'))).toBe(3);
    expect(fifthsDistance(k('Em'), k('D'))).toBe(1);
  });

  it('classifies key changes', () => {
    expect(keyRelation(k('G'), k('G'))).toBe('same');
    expect(keyRelation(k('C'), k('Am'))).toBe('relative');
    expect(keyRelation(k('A'), k('Am'))).toBe('parallel');
    expect(keyRelation(k('D'), k('A'))).toBe('dominant');
    expect(keyRelation(k('D'), k('G'))).toBe('dominant');
    expect(keyRelation(k('G'), k('A'))).toBe('step');
    expect(keyRelation(k('E'), k('F'))).toBe('step');
    expect(keyRelation(k('C'), k('F#'))).toBe('distant');
    expect(keyRelation(k('A'), k('Eb'))).toBe('distant');
    expect(keyRelation(null, k('C'))).toBe('unknown');
    expect(relationTone('relative')).toBe('good');
    expect(relationTone('distant')).toBe('far');
  });

  it('guesses keys from chords', () => {
    // I–V–vi–IV in G.
    expect(estimateKey(countChords(['G', 'D', 'Em', 'C', 'G', 'D', 'Em', 'C', 'G']), 'G')).toBe('G');
    // Starts on the IV but ends home.
    expect(estimateKey(countChords(['C', 'G', 'D', 'G', 'C', 'D', 'G']), 'G')).toBe('G');
    // Minor: i–VI–III–VII.
    expect(estimateKey(countChords(['Am', 'F', 'C', 'G', 'Am', 'F', 'C', 'G', 'Am']), 'Am')).toBe('Am');
    // E major with sharps.
    expect(estimateKey(countChords(['E', 'B', 'C#m', 'A', 'E']), 'E')).toBe('E');
    expect(estimateKey([], null)).toBeNull();
    expect(estimateKey([{ name: 'N.C.', count: 3 }])).toBeNull();
  });
});
