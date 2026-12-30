import { describe, expect, it } from 'vitest';
import { midiFreq } from './pitch';
import { clampA4, nearestString, parseNote, parseNotes, songTuning, tuningById, tuningNotes, tunerTarget } from './tunings';

describe('parsing notes', () => {
  it('reads note names with sharps and flats', () => {
    expect(parseNote('E')).toBe(4);
    expect(parseNote('Eb')).toBe(3);
    expect(parseNote('D#')).toBe(3);
    expect(parseNote('F♯')).toBe(6);
    expect(parseNote('Cb')).toBe(11);
    expect(parseNote('H')).toBeNull();
  });
  it('reads tunings written in many ways', () => {
    expect(parseNotes('E A D G B E')).toEqual([4, 9, 2, 7, 11, 4]);
    expect(parseNotes('EADGBE')).toEqual([4, 9, 2, 7, 11, 4]);
    expect(parseNotes('eadgbe')).toEqual([4, 9, 2, 7, 11, 4]);
    expect(parseNotes('Eb Ab Db Gb Bb Eb')).toEqual([3, 8, 1, 6, 10, 3]);
    expect(parseNotes('EbAbDbGbBbEb')).toEqual([3, 8, 1, 6, 10, 3]);
    expect(parseNotes('D-A-D-G-A-D')).toEqual([2, 9, 2, 7, 9, 2]);
    expect(parseNotes('G, C, E, A')).toEqual([7, 0, 4, 9]);
    expect(parseNotes('Half step down')).toBeNull();
    expect(parseNotes('')).toBeNull();
  });
});

describe("a song's tuning", () => {
  const id = (t: string, n = '', inst?: string) => songTuning(t, n, inst).tuning.id;
  it('is standard when empty or standard', () => {
    expect(id('', '')).toBe('standard');
    expect(id('E A D G B E', 'Standard')).toBe('standard');
    expect(id('E A D G B E', 'E Standard')).toBe('standard');
    expect(songTuning('', '').note).toBe('');
  });
  it('matches the common alternate tunings by their notes', () => {
    expect(id('D A D G B E')).toBe('drop-d');
    expect(id('Eb Ab Db Gb Bb Eb', 'Half Step Down')).toBe('eb');
    expect(id('D# G# C# F# A# D#')).toBe('eb');
    expect(id('D G C F A D', 'Full Step Down')).toBe('d');
    expect(id('D A D G A D')).toBe('dadgad');
    expect(id('D G D G B D')).toBe('open-g');
    expect(id('D A D F# A D')).toBe('open-d');
    expect(id('C G C F A D')).toBe('drop-c');
  });
  it('puts each string in the right octave (tuned down, not up)', () => {
    expect(songTuning('D A D G B E', '').tuning.strings).toEqual([38, 45, 50, 55, 59, 64]);
    // An unlisted tuning keeps its notes: open C.
    const c = songTuning('C G C G C E', 'Open C');
    expect(c.tuning.id).toBe('song');
    expect(c.tuning.name).toBe('Open C');
    expect(c.tuning.strings).toEqual([36, 43, 48, 55, 60, 64]);
    expect(c.note).toBe('');
  });
  it('falls back to the name when there are no notes', () => {
    expect(id('', 'Drop D')).toBe('drop-d');
    expect(id('', 'Half Step Down')).toBe('eb');
    expect(id('', 'Eb')).toBe('eb');
    expect(id('', 'Open G')).toBe('open-g');
    expect(id('', 'DADGAD')).toBe('dadgad');
  });
  it('knows ukulele and bass tunings', () => {
    expect(id('G C E A')).toBe('uke');
    expect(id('E A D G')).toBe('bass');
    // A standard guitar tab read on ukulele: tune the uke.
    expect(id('E A D G B E', '', 'ukulele')).toBe('uke');
    expect(id('', '', 'ukulele')).toBe('uke');
  });
  it('a bass song preselects bass tuning', () => {
    expect(songTuning('', '', 'bass').tuning.id).toBe('bass');
    expect(songTuning('E A D G', '', 'bass').tuning.id).toBe('bass');
    expect(songTuning('B E A D G', '', 'bass').tuning.id).toBe('bass-5');
    // A guitar's drop D on a bass song: the bass drops its E too.
    expect(songTuning('D A D G B E', '', 'bass').tuning.strings).toEqual([26, 33, 38, 43]);
    expect(songTuning('Eb Ab Db Gb', '', 'bass').tuning.strings).toEqual([27, 32, 37, 42]);
  });

  it('says so when it cannot read the tuning, and uses standard', () => {
    const s = songTuning('weird stuff', 'Nashville');
    expect(s.tuning.id).toBe('standard');
    expect(s.note).toMatch(/weird stuff/);
    expect(s.note).toMatch(/standard/);
    expect(songTuning('', 'Something odd').note).toMatch(/Something odd/);
  });
});

describe('strings', () => {
  const std = tuningById('standard')!;
  it('finds the nearest string and the cents from it', () => {
    expect(nearestString(midiFreq(45) * Math.pow(2, -12 / 1200), std)).toMatchObject({ index: 1 });
    expect(nearestString(midiFreq(45) * Math.pow(2, -12 / 1200), std).cents).toBeCloseTo(-12, 6);
    expect(nearestString(midiFreq(38), std).index).toBe(0); // a low D: the low E string, tuned down
    expect(nearestString(midiFreq(38), std).cents).toBeCloseTo(-200, 6);
    expect(nearestString(330, std).index).toBe(5);
  });
  it('honours A4', () => {
    const r = nearestString(midiFreq(45, 432), std, 432);
    expect(r.index).toBe(1);
    expect(r.cents).toBeCloseTo(0, 6);
  });
  it('lists notes and clamps A4', () => {
    expect(tuningNotes(std)).toBe('E A D G B E');
    expect(tuningNotes(tuningById('eb')!)).toBe('E♭ A♭ D♭ G♭ B♭ E♭');
    expect(clampA4(420)).toBe(432);
    expect(clampA4(450)).toBe(446);
    expect(clampA4(441.4)).toBe(441);
  });
});

describe('tuner target', () => {
  const std = tuningById('standard')!;
  const off = (midi: number, cents: number) => midiFreq(midi) * Math.pow(2, cents / 1200);
  it('aims for the nearest string in auto, even a semitone out', () => {
    expect(tunerTarget(off(45, -8), std, 440, null)).toMatchObject({ midi: 45, string: 1 });
    const f = tunerTarget(off(41, 0), std, 440, null); // an F on the low E string: tune down
    expect(f).toMatchObject({ midi: 40, string: 0 });
    expect(f.cents).toBeCloseTo(100, 6);
  });
  it('is chromatic away from every string, and with no strings', () => {
    expect(tunerTarget(off(48, 10), std, 440, null)).toMatchObject({ midi: 48, string: -1 });
    const c = tunerTarget(off(61, -20), tuningById('chromatic')!, 440, null);
    expect(c).toMatchObject({ midi: 61, string: -1 });
    expect(c.cents).toBeCloseTo(-20, 6);
  });
  it('sticks to a picked string however far off', () => {
    const t = tunerTarget(off(40, 0), tuningById('drop-d')!, 440, 0); // E string to be dropped to D
    expect(t).toMatchObject({ midi: 38, string: 0 });
    expect(t.cents).toBeCloseTo(200, 6);
  });
});
