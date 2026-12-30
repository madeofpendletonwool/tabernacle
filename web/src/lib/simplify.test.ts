import { describe, expect, it } from 'vitest';
import { chordFamily, easiestCapo, originsOf, simplifyChord, withSimplify } from './simplify';
import { prepareSong, type SongSource } from './songprep';
import { transposeChord } from './music';

const easy = (c: string) => simplifyChord(c, 'easy');
const easiest = (c: string) => simplifyChord(c, 'easiest');

describe('Easy mapping', () => {
  const table: [string, string][] = [
    // major family → major triad
    ['C', 'C'],
    ['Cmaj7', 'C'],
    ['CM7', 'C'],
    ['CΔ7', 'C'],
    ['Cmaj9', 'C'],
    ['Cmaj13', 'C'],
    ['Cadd9', 'C'],
    ['C(add9)', 'C'],
    ['Cadd2', 'C'],
    ['Cadd11', 'C'],
    ['C6', 'C'],
    ['C6/9', 'C'],
    ['C69', 'C'],
    ['Csus2', 'C'],
    ['Csus4', 'C'],
    ['Csus', 'C'],
    ['C2', 'C'],
    ['Caug', 'C'],
    ['C+', 'C'],
    ['Cmaj', 'C'],
    // minor family → minor triad
    ['Am', 'Am'],
    ['Amin', 'Am'],
    ['Ami', 'Am'],
    ['A-', 'Am'],
    ['Am7', 'Am'],
    ['A-7', 'Am'],
    ['Amin7', 'Am'],
    ['Am9', 'Am'],
    ['Am11', 'Am'],
    ['Am6', 'Am'],
    ['Amadd9', 'Am'],
    ['Am(add9)', 'Am'],
    ['AmMaj7', 'Am'],
    ['Am(maj7)', 'Am'],
    // dominant → 7
    ['G7', 'G7'],
    ['G9', 'G7'],
    ['G11', 'G7'],
    ['G13', 'G7'],
    ['G7sus4', 'G7'],
    ['G7sus', 'G7'],
    ['G9sus4', 'G7'],
    ['G7#9', 'G7'],
    ['G7b9', 'G7'],
    ['G7(b9)', 'G7'],
    ['G7#5', 'G7'],
    ['G7+', 'G7'],
    ['G7b5', 'G7'],
    ['G7alt', 'G7'],
    // half-diminished → minor; diminished stays diminished
    ['Bm7b5', 'Bm'],
    ['Bø', 'Bm'],
    ['Bø7', 'Bm'],
    ['Bm7-5', 'Bm'],
    ['Bdim', 'Bdim'],
    ['Bdim7', 'Bdim'],
    ['B°', 'Bdim'],
    ['B°7', 'Bdim'],
    // power chords stay
    ['E5', 'E5'],
    ['F#5', 'F#5'],
    // slash chords lose the bass
    ['G/B', 'G'],
    ['D/F#', 'D'],
    ['Am7/G', 'Am'],
    ['Cmaj7/E', 'C'],
    ['Bb/D', 'Bb'],
    // accidentals keep their spelling
    ['Bbmaj7', 'Bb'],
    ['A#maj7', 'A#'],
    ['Ebm9', 'Ebm'],
    ['D#m9', 'D#m'],
    ['F#7#9', 'F#7'],
    ['Gb13', 'Gb7'],
  ];
  for (const [from, to] of table) it(`${from} → ${to}`, () => expect(easy(from)).toBe(to));

  it('leaves non-chords alone', () => {
    for (const t of ['N.C.', 'x2', '|', '', 'Hello']) expect(easy(t)).toBe(t);
  });
  it('is a no-op when off', () => {
    expect(simplifyChord('Cmaj7/E', 'off')).toBe('Cmaj7/E');
  });
  it('is idempotent', () => {
    for (const [, to] of table) expect(easy(to)).toBe(to);
  });
  it('classifies families', () => {
    expect(chordFamily('maj7')).toBe('');
    expect(chordFamily('m7')).toBe('m');
    expect(chordFamily('13')).toBe('7');
    expect(chordFamily('dim7')).toBe('dim');
    expect(chordFamily('5')).toBe('5');
  });
});

describe('Easiest mapping', () => {
  it('keeps cowboy sevenths, turns the rest into triads', () => {
    for (const c of ['E7', 'A7', 'D7', 'G7', 'B7']) expect(easiest(c)).toBe(c);
    expect(easiest('E9')).toBe('E7');
    expect(easiest('C7')).toBe('C');
    expect(easiest('F7')).toBe('F');
    expect(easiest('Bb13')).toBe('Bb');
    expect(easiest('F#7')).toBe('F#');
  });
  it('turns diminished into minor', () => {
    expect(easiest('Bdim')).toBe('Bm');
    expect(easiest('C#dim7')).toBe('C#m');
    expect(easiest('Bm7b5')).toBe('Bm');
  });
  it('does everything Easy does', () => {
    expect(easiest('Cmaj7/E')).toBe('C');
    expect(easiest('Am9')).toBe('Am');
    expect(easiest('E5')).toBe('E5');
  });
});

describe('transpose then simplify', () => {
  it('composes in that order', () => {
    const r = withSimplify((n) => transposeChord(n, 2, 'sharp'), 'easy');
    expect(r('Cmaj7')).toBe('D');
    expect(r('Am7/G')).toBe('Bm');
    expect(r('G13')).toBe('A7');
  });
  it('judges Easiest sevenths on the transposed root', () => {
    const r = withSimplify((n) => transposeChord(n, -2, 'flat'), 'easiest');
    expect(r('C7')).toBe('Bb'); // Bb7 is no cowboy shape
    expect(r('C#7')).toBe('B7'); // but B7 is
  });
  it('lists where simplified chords came from', () => {
    const plain = (n: string) => n;
    const m = originsOf(['Cmaj7', 'C', 'Cadd9', 'Am'], plain, (n) => simplifyChord(n, 'easy'));
    expect(m.get('C')).toEqual(['Cmaj7', 'Cadd9']);
    expect(m.has('Am')).toBe(false);
  });
});

const jazz: SongSource = {
  title: 'Jazzy',
  artist: 'X',
  key: 'Eb',
  capo: 0,
  tuning: '',
  tuning_name: '',
  format: 'ug',
  content: '[Verse]\n[ch]Ebmaj7[/ch] [ch]Cm7[/ch] [ch]Fm9[/ch] [ch]Bb13[/ch]\n',
};

describe('prepareSong with simplify', () => {
  it('Easy keeps the key and capo', () => {
    const p = prepareSong(jazz, 0, 0, 'auto', undefined, 'guitar', { simplify: 'easy' });
    expect(p.chords).toEqual(['Eb', 'Cm', 'Fm', 'Bb7']);
    expect(p.capo).toBe(0);
    expect(p.autoCapo).toBe(false);
    expect(p.origins.get('Eb')).toEqual(['Ebmaj7']);
  });
  it('Easiest finds a capo with open shapes, same sounding key', () => {
    const p = prepareSong(jazz, 0, 0, 'auto', undefined, 'guitar', { simplify: 'easiest' });
    expect(p.autoCapo).toBe(true);
    // Capo 3: Eb Cm Fm Bb sound as C Am Dm G shapes.
    expect(p.capo).toBe(3);
    expect(p.chords).toEqual(['C', 'Am', 'Dm', 'G7']);
    expect(p.soundingKey).toBe('Eb');
  });
  it('Easiest ignores the person’s own capo, and transposes first', () => {
    const p = prepareSong(jazz, 2, 5, 'auto', undefined, 'guitar', { simplify: 'easiest' });
    // Sounds in F: capo 5 gives C shapes, capo 1 gives E shapes; C Am Dm G is cheapest.
    expect(p.soundingKey).toBe('F');
    expect(p.chords).toEqual(['C', 'Am', 'Dm', 'G7']);
    expect(p.capo).toBe(5);
  });
  it('Easiest gives no capo to ukulele or piano', () => {
    const p = prepareSong(jazz, 0, 3, 'auto', undefined, 'ukulele', { simplify: 'easiest' });
    expect(p.capo).toBe(0);
    expect(p.autoCapo).toBe(false);
    expect(p.chords).toEqual(['Eb', 'Cm', 'Fm', 'Bb']);
  });
  it('Easiest leaves the capo alone in odd tunings', () => {
    const p = prepareSong({ ...jazz, tuning: 'D A D G B E' }, 0, 0, 'auto', undefined, 'guitar', { simplify: 'easiest' });
    expect(p.autoCapo).toBe(false);
    expect(p.capo).toBe(0);
  });
  it('picks the lowest capo on a tie, and no capo when the song is already open', () => {
    const open: SongSource = { ...jazz, key: 'G', content: '[ch]Gmaj7[/ch] [ch]Em7[/ch] [ch]Cadd9[/ch] [ch]D7sus4[/ch]' };
    const p = prepareSong(open, 0, 0, 'auto', undefined, 'guitar', { simplify: 'easiest' });
    expect(p.capo).toBe(0);
    expect(p.chords).toEqual(['G', 'Em', 'C', 'D7']);
  });
  it('easiestCapo ranks by open shapes', () => {
    const sounding = ['F', 'Dm', 'Bb', 'C'];
    const best = easiestCapo((c) => sounding.map((s) => simplifyChord(transposeChord(s, -c, 'sharp'), 'easiest')));
    expect(best.capo).toBe(3); // D Bm G A (capo 5, C Am F G, ties on F but costs more capo)
    expect(best.barres).toBe(0);
  });
});
