import { describe, expect, it } from 'vitest';
import { chordMidi } from './voicing';

// Its own file, so the chord libraries are not loaded yet.
describe('chordMidi without a chord library', () => {
  it('builds fretted chords from theory instead of staying silent', () => {
    const c = chordMidi('Cmaj7', 'guitar');
    expect(c.source).toBe('theory');
    expect(new Set(c.notes.map((n) => n % 12))).toEqual(new Set([0, 4, 7, 11]));
    const u = chordMidi('Dm', 'ukulele', { capo: 0 });
    expect(u.source).toBe('theory');
    expect(new Set(u.notes.map((n) => n % 12))).toEqual(new Set([2, 5, 9]));
  });
  it('still applies the capo', () => {
    const plain = chordMidi('E', 'guitar').notes;
    expect(chordMidi('E', 'guitar', { capo: 3 }).notes).toEqual(plain.map((n) => n + 3));
  });
});
