import { describe, expect, it } from 'vitest';
import { rankCapos, scoreCapo, shapeDifficulty, suggestCapos } from './capo';
import { transposeChord } from './music';

/** Shapes at each capo for chords that should sound as given. */
const at = (sounding: string[], acc: 'sharp' | 'flat' = 'sharp') => (capo: number) => sounding.map((c) => transposeChord(c, -capo, acc));

describe('shape difficulty', () => {
  it('knows the open chords', () => {
    for (const c of ['C', 'A', 'G', 'E', 'D', 'Am', 'Em', 'Dm', 'A7', 'B7', 'Cmaj7', 'Fmaj7', 'Em7', 'Bm7', 'Dsus4', 'Asus2', 'Cadd9', 'E5'])
      expect(shapeDifficulty(c), c).toBe('open');
  });
  it('calls F and Bm easy-ish, and most others barre', () => {
    expect(shapeDifficulty('F')).toBe('easy');
    expect(shapeDifficulty('Bm')).toBe('easy');
    for (const c of ['Bb', 'F#m', 'C#m', 'Gm', 'Cm', 'Ab', 'Eb', 'Fm', 'B']) expect(shapeDifficulty(c), c).toBe('barre');
  });
  it('judges extended chords by what they reduce to', () => {
    expect(shapeDifficulty('G13')).toBe('open'); // → G7
    expect(shapeDifficulty('Am9')).toBe('open'); // → Am7
    expect(shapeDifficulty('Bbmaj9')).toBe('barre');
  });
  it('ignores slash basses and handles aliases', () => {
    expect(shapeDifficulty('G/B')).toBe('open');
    expect(shapeDifficulty('D/F#')).toBe('open');
    expect(shapeDifficulty('Amin')).toBe('open');
    expect(shapeDifficulty('Db')).toBe('barre');
    expect(shapeDifficulty('C#')).toBe('barre');
    expect(shapeDifficulty('N.C.')).toBe('barre');
  });
});

describe('capo scoring', () => {
  it('counts open shapes and barres', () => {
    expect(scoreCapo(0, ['G', 'C', 'D', 'Em'])).toMatchObject({ open: 4, barres: 0, cost: 0 });
    const hard = scoreCapo(0, ['Bb', 'Eb', 'F', 'Gm']);
    expect(hard).toMatchObject({ open: 0, barres: 3 });
    expect(hard.cost).toBeGreaterThan(10);
  });
  it('prefers a lower capo when shapes are equally easy', () => {
    expect(scoreCapo(0, ['G']).cost).toBeLessThan(scoreCapo(5, ['D']).cost);
  });
});

describe('capo suggestions', () => {
  it('leaves a song already in G alone', () => {
    const [best] = suggestCapos(at(['G', 'C', 'D', 'Em']));
    expect(best).toMatchObject({ capo: 0, shapes: ['G', 'C', 'D', 'Em'], barres: 0 });
  });
  it('finds G shapes at capo 3 for a song in Bb', () => {
    const top = suggestCapos(at(['Bb', 'Eb', 'F', 'Gm'], 'flat'));
    expect(top).toHaveLength(3);
    expect(top[0]).toMatchObject({ capo: 3, shapes: ['G', 'C', 'D', 'Em'], barres: 0, open: 4 });
    // Every suggestion beats playing it with no capo.
    const none = rankCapos(at(['Bb', 'Eb', 'F', 'Gm'], 'flat')).find((o) => o.capo === 0)!;
    for (const o of top) expect(o.cost).toBeLessThan(none.cost);
  });
  it('finds open shapes for a song in C#', () => {
    // Capo 6 gives G Em C D (all open); capo 1 gives C Am F G (F is only "easy").
    const top = suggestCapos(at(['C#', 'A#m', 'F#', 'G#']));
    expect(top[0]).toMatchObject({ capo: 6, shapes: ['G', 'Em', 'C', 'D'], open: 4, barres: 0 });
    expect(top[1]).toMatchObject({ capo: 1, shapes: ['C', 'Am', 'F', 'G'], barres: 0 });
    expect(top.map((o) => o.capo)).not.toContain(0);
  });
  it('picks D shapes at capo 2 for a song in E with F#m and B', () => {
    // E A B C#m: capo 2 gives D G A Bm (one Bm), capo 4 gives C F G Am (one F); capo 0 has B and C#m barres.
    const top = suggestCapos(at(['E', 'A', 'B', 'C#m']));
    expect(top[0].capo).toBe(2);
    expect(top[0].shapes).toEqual(['D', 'G', 'A', 'Bm']);
    expect(top.map((o) => o.capo)).toContain(4);
  });
  it('stays within capo 0..7 and is sorted', () => {
    const all = rankCapos(at(['F#m', 'D', 'A', 'E']));
    expect(all).toHaveLength(8);
    expect(all.map((o) => o.capo).sort()).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    for (let i = 1; i < all.length; i++) expect(all[i].cost).toBeGreaterThanOrEqual(all[i - 1].cost);
  });
  it('returns nothing for a song without chords', () => {
    expect(suggestCapos(() => [])).toEqual([]);
  });
  it('limits how many it offers', () => {
    expect(suggestCapos(at(['A', 'D', 'E']), 2)).toHaveLength(2);
  });
});
