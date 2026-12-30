import { describe, expect, it } from 'vitest';
import type { SetlistEntry } from './api';
import { parseKey } from './keys';
import {
  capoOptions,
  easiestShapes,
  estimateSeconds,
  fmtLength,
  keyLine,
  matchTranspose,
  nextHint,
  plainEntry,
  resolveEntry,
  sameTuning,
  splitSets,
  summarize,
  transition,
  transitionNotes,
  transposeAll,
  tuningLabel,
  wrapTranspose,
  type PlanSong,
} from './setbuilder';

const song = (o: Partial<PlanSong> = {}): PlanSong => ({
  id: 1,
  title: 'Song',
  artist: '',
  key: 'G',
  capo: 0,
  tuning: '',
  tuning_name: '',
  bpm: null,
  time_signature: '',
  duration_sec: null,
  transpose: 0,
  my_capo: null,
  ...o,
});
const entry = (o: Partial<SetlistEntry> = {}): SetlistEntry => ({ ...plainEntry(1), chords: ['G', 'C', 'D', 'Em'], chord_counts: [4, 2, 2, 1], last_chord: 'G', lines: 40, ...o });

describe('resolving an entry', () => {
  it('prefers the set, then my settings, then the sheet', () => {
    const s = song({ transpose: 1, my_capo: 3 });
    const mine = resolveEntry(s, entry());
    expect([mine.transpose, mine.transposeFrom, mine.capo, mine.capoFrom]).toEqual([1, 'mine', 3, 'mine']);
    const set = resolveEntry(s, entry({ transpose: 2, capo: 2 }));
    expect([set.transpose, set.transposeFrom, set.capo, set.capoFrom]).toEqual([2, 'set', 2, 'set']);
    const sheet = resolveEntry(song({ capo: 4 }), entry());
    expect([sheet.transpose, sheet.transposeFrom, sheet.capo, sheet.capoFrom]).toEqual([0, 'sheet', 4, 'sheet']);
    // A set capo of 0 is a real setting (no capo), not "unset".
    expect(resolveEntry(s, entry({ capo: 0 })).capo).toBe(0);
  });

  it('works out the sounding key and the shapes', () => {
    // G shapes, up 2 = sounds A; with capo 2 that's G shapes again.
    const r = resolveEntry(song(), entry({ transpose: 2, capo: 2 }));
    expect(r.soundingName).toBe('A');
    expect(r.shapesName).toBe('G');
    expect(keyLine(r)).toBe('Sounds A · Capo 2 · G shapes');
    // A tab written for capo 2 in G shapes sounds in A.
    const tab = resolveEntry(song({ capo: 2 }), entry());
    expect(tab.soundingName).toBe('A');
    expect(tab.shapesName).toBe('G');
    expect(keyLine(resolveEntry(song({ key: 'Em' }), entry()))).toBe('Sounds Em · No capo');
  });

  it('guesses a missing key from the chords', () => {
    const r = resolveEntry(song({ key: '' }), entry());
    expect(r.baseKey).toBe('G');
    expect(r.keyGuessed).toBe(true);
    expect(resolveEntry(song({ key: '' }), entry({ chords: [], chord_counts: [] })).soundingName).toBe('');
  });
});

describe('capo suggestions per entry', () => {
  it('finds open shapes for a song in Bb', () => {
    // Bb Eb F Gm: capo 3 gives G C D Em.
    const s = song({ key: 'Bb' });
    const e = entry({ chords: ['Bb', 'Eb', 'F', 'Gm'], chord_counts: [1, 1, 1, 1] });
    const opts = capoOptions(s, e, 0);
    expect(opts[0].capo).toBe(3);
    expect(opts[0].shapes).toEqual(['G', 'C', 'D', 'Em']);
    // In a set key: up 2 (sounds C): capo 0 gives C F G Am, capo 5 G C D Em.
    const up = capoOptions(s, e, 2);
    expect(up.find((o) => o.capo === 0)!.shapes).toEqual(['C', 'F', 'G', 'Am']);
    expect(up[0].capo).toBe(5);
    // Not in alternative tunings.
    expect(capoOptions(song({ tuning: 'DADGBE' }), e, 0)).toEqual([]);
  });

  it('picks easiest capos for the whole set, optionally nudging keys', () => {
    const songs = [song({ key: 'Bb' }), song({ key: 'G' })];
    const entries = [entry({ chords: ['Bb', 'Eb', 'F', 'Gm'], chord_counts: [1, 1, 1, 1] }), entry()];
    const res = songs.map((s, i) => resolveEntry(s, entries[i]));
    const keep = easiestShapes(songs, entries, res, 0);
    expect(keep[0]).toMatchObject({ capo: 3, transpose: null });
    expect(keep[1]).toMatchObject({ capo: 0, transpose: null });
    // B♭ with all barre shapes, no capo allowed past 0: moving to A or C wins.
    const near = easiestShapes(songs, entries, res, 2);
    expect(near[1]).toMatchObject({ capo: 0, transpose: null });
  });
});

describe('key helpers', () => {
  it('matches the previous song', () => {
    expect(matchTranspose(song({ key: 'G' }), entry(), parseKey('A'))).toBe(2);
    expect(matchTranspose(song({ key: 'G' }), entry(), parseKey('F'))).toBe(-2);
    // Minor before: go to its relative major.
    expect(matchTranspose(song({ key: 'G' }), entry(), parseKey('Am'))).toBe(5);
    // Em after D: to Bm, D's relative minor.
    expect(matchTranspose(song({ key: 'Em' }), entry(), parseKey('D'))).toBe(-5);
    expect(matchTranspose(song({ key: '' }), entry({ chords: [] }), parseKey('D'))).toBeNull();
  });

  it('transposes the whole set', () => {
    const songs = [song(), song({ transpose: 5 })];
    const entries = [entry(), entry()];
    const res = songs.map((s, i) => resolveEntry(s, entries[i]));
    expect(transposeAll(entries, res, 2).map((e) => e.transpose)).toEqual([2, -5]);
    expect(wrapTranspose(7)).toBe(-5);
    expect(wrapTranspose(-7)).toBe(5);
    expect(wrapTranspose(6)).toBe(6);
  });
});

describe('transitions', () => {
  it('notes capo moves, retunes and tempo jumps', () => {
    const a = song({ key: 'G', bpm: 90 });
    const b = song({ key: 'D', bpm: 120, tuning: 'DADGBE', tuning_name: 'Drop D' });
    const ra = resolveEntry(a, entry({ capo: 2 }));
    const rb = resolveEntry(b, entry({ capo: 0 }));
    const t = transition(ra, rb, a.tuning, b.tuning);
    expect(t.relation).toBe('dominant');
    expect(t.tone).toBe('ok');
    expect(transitionNotes(t)).toEqual(['Retune: Drop D', 'Capo 2 → 0', '+30 BPM']);
    expect(t.bigCapoMove).toBe(false);
    expect(nextHint('Creep', t, rb)).toBe('Next: Creep · D · capo 2 → 0 · retune Drop D');
    const same = transition(ra, resolveEntry(a, entry({ capo: 2 })), '', 'EADGBE');
    expect(same.relation).toBe('same');
    expect(transitionNotes(same)).toEqual([]);
    expect(transition(resolveEntry(a, entry({ capo: 0 })), resolveEntry(a, entry({ capo: 5 })), '', '').bigCapoMove).toBe(true);
  });

  it('labels tunings', () => {
    expect(tuningLabel('')).toBe('Standard');
    expect(tuningLabel('E A D G B E')).toBe('Standard');
    expect(tuningLabel('DADGBE', 'Drop D')).toBe('Drop D');
    expect(tuningLabel('D A D G B E')).toBe('D A D G B E');
    expect(sameTuning('', 'EADGBE')).toBe(true);
    expect(sameTuning('D A D G B E', 'DADGBE')).toBe(true);
    expect(sameTuning('', 'DADGBE')).toBe(false);
  });
});

describe('lengths and the summary', () => {
  it('estimates song lengths', () => {
    expect(estimateSeconds({ duration_sec: 245, bpm: 100, time_signature: '4/4' }, 40)).toEqual({ seconds: 245, estimated: false });
    // 40 lines × 2 bars × 4 beats at 120 = 160 s.
    expect(estimateSeconds({ duration_sec: null, bpm: 120, time_signature: '4/4' }, 40)).toEqual({ seconds: 160, estimated: true });
    // No tempo: 100 BPM.
    expect(estimateSeconds({ duration_sec: null, bpm: null, time_signature: '' }, 40).seconds).toBe(192);
    // Clamped, and a default with nothing to go on.
    expect(estimateSeconds({ duration_sec: null, bpm: 200, time_signature: '4/4' }, 3).seconds).toBe(60);
    expect(estimateSeconds({ duration_sec: null, bpm: null, time_signature: '' }, 0)).toEqual({ seconds: 210, estimated: true });
  });

  it('splits sets at breaks', () => {
    const e = [plainEntry(1), plainEntry(2), { ...plainEntry(3), set_break: '' }, plainEntry(4), { ...plainEntry(5), set_break: 'Encore' }];
    expect(splitSets(e, [60, 60, 120, 120, 200])).toEqual([
      { label: 'Set 1', start: 0, end: 2, seconds: 120 },
      { label: 'Set 2', start: 2, end: 4, seconds: 240 },
      { label: 'Encore', start: 4, end: 5, seconds: 200 },
    ]);
    expect(splitSets([{ ...plainEntry(1), set_break: 'Acoustic' }])[0].label).toBe('Acoustic');
    expect(splitSets([])).toEqual([]);
  });

  it('adds up the set', () => {
    const songs = [
      song({ key: 'G', bpm: 100, duration_sec: 200 }),
      song({ key: 'G', bpm: 120, duration_sec: 220 }),
      song({ key: 'D', bpm: null, tuning: 'DADGBE' }),
      song({ key: 'Am', bpm: 140, duration_sec: 180 }),
    ];
    const entries = [entry(), entry({ capo: 2 }), { ...entry({ lines: 0 }), set_break: '' }, entry()];
    const res = songs.map((s, i) => resolveEntry(s, entries[i]));
    const sum = summarize(songs, res, entries, 600);
    expect(sum.count).toBe(4);
    expect(sum.seconds).toBe(200 + 220 + 210 + 180);
    expect(sum.estimated).toBe(1);
    expect(sum.keys).toEqual(['G', 'D', 'Am']);
    expect(sum.capoChanges).toBe(2);
    expect(sum.tuningChanges).toBe(2);
    expect(sum.avgBpm).toBe(120);
    expect(sum.sets.map((s) => [s.label, s.seconds])).toEqual([
      ['Set 1', 420],
      ['Set 2', 390],
    ]);
    expect(sum.overBy).toBe(210);
    expect(summarize([], [], [], null)).toMatchObject({ count: 0, seconds: 0, avgBpm: null, overBy: null });
  });

  it('formats lengths', () => {
    expect(fmtLength(200)).toBe('3:20');
    expect(fmtLength(47 * 60 + 10)).toBe('47 min');
    expect(fmtLength(65 * 60)).toBe('1 h 05 min');
  });
});
