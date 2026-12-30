import { describe, expect, it } from 'vitest';
import { parseTimeSig } from '../strum';
import { parseTab } from '../tabparse';
import { planNotes, planTab } from '../tabplay';
import { draftContent, riffLines } from '../write/content';
import { barEvents, riffSlice, timeline, TPC } from '../write/jam/plan';
import type { DraftStructure, Riff, RiffNote } from '../write/types';
import { barGrid, riffToAlphaTex } from './alphatex';
import { beatChromas, keyFromChroma, QUALITIES, recognize, templateScore, toGrid, type BeatChroma } from './chords';
import { alternatives, BASS_STANDARD, fingerRiff, fitRange, GUITAR_STANDARD, positionsFor, type Fretboard } from './fingering';
import { riffMidiNotes, vlq, writeMidi } from './midi';
import { mergeNotes, mononess, segmentNotes, trackPitch } from './mono';
import { BP_FPS, BP_KEYS, decodeNotes, frameTime } from './polynotes';
import { createHandler, ListenClient, type Envelope, type Port, type Reply } from './protocol';
import { cellOffsets, chooseOrigin, quantize, secondsToTicks, snap, type BeatGrid } from './quantize';
import { buildResult, mergeChords } from './result';
import { bestPhase, clickTempo, estimateTempo, prepareEnvelope } from './tempo';
import type { Analysis, HeardNote } from './types';

const ts44 = parseTimeSig('4/4');
const pc = (name: string) => ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'].indexOf(name);

// ---- chords ----

function chroma(pcs: number[], weights?: number[]): Float64Array {
  const c = new Float64Array(12);
  pcs.forEach((p, i) => (c[p] += weights?.[i] ?? 1));
  return c;
}

function best(c: Float64Array, bass = -1, simple = false) {
  let top = { root: -1, q: '', s: -Infinity };
  for (let r = 0; r < 12; r++)
    for (const q of QUALITIES) {
      if (simple && !q.simple) continue;
      const s = templateScore(c, bass, r, q);
      if (s > top.s) top = { root: r, q: q.id, s };
    }
  return top;
}

describe('chord templates', () => {
  it('names triads, sevenths, sus, power chords and dim/aug from their notes', () => {
    expect(best(chroma([7, 11, 2]), 7)).toMatchObject({ root: 7, q: 'maj' }); // G
    expect(best(chroma([4, 7, 11]), 4)).toMatchObject({ root: 4, q: 'min' }); // Em
    expect(best(chroma([2, 9]), 2)).toMatchObject({ root: 2, q: '5' }); // D5
    expect(best(chroma([7, 11, 2, 5]), 7)).toMatchObject({ root: 7, q: '7' }); // G7
    expect(best(chroma([0, 4, 7, 11]), 0)).toMatchObject({ root: 0, q: 'maj7' });
    expect(best(chroma([9, 0, 4, 7]), 9)).toMatchObject({ root: 9, q: 'm7' });
    expect(best(chroma([2, 7, 9]), 2)).toMatchObject({ root: 2, q: 'sus4' });
    expect(best(chroma([2, 4, 9]), 2)).toMatchObject({ root: 2, q: 'sus2' });
    expect(best(chroma([11, 2, 5]), 11)).toMatchObject({ root: 11, q: 'dim' });
    expect(best(chroma([0, 4, 8]), 0)).toMatchObject({ root: 0, q: 'aug' });
    expect(best(chroma([0, 2, 4, 7]), 0)).toMatchObject({ root: 0, q: 'add9' });
  });

  it('a plain triad beats its seventh when the seventh is faint, and simple mode keeps to triads', () => {
    expect(best(chroma([7, 11, 2, 5], [1, 1, 1, 0.15]), 7).q).toBe('maj');
    expect(best(chroma([9, 0, 4, 7]), 9, true)).toMatchObject({ root: 9, q: 'min' });
  });

  it('estimates the key from pitch classes (Krumhansl–Schmuckler)', () => {
    // G major scale, G and D weighted.
    expect(keyFromChroma(chroma([7, 9, 11, 0, 2, 4, 6], [3, 1, 2, 1, 2.5, 1, 1]))).toEqual({ pc: 7, minor: false });
    expect(keyFromChroma(chroma([9, 11, 0, 2, 4, 5, 7], [3, 1, 2.2, 1, 2.5, 1, 1]))).toEqual({ pc: 9, minor: true });
    expect(keyFromChroma(new Float64Array(12))).toBeNull();
  });
});

describe('chord smoothing (Viterbi over beats)', () => {
  const frame = (pcs: number[], bass: number, e = 1): BeatChroma => ({ chroma: chroma(pcs), bass, energy: e });
  const G = () => frame([7, 11, 2], 7);
  const D = () => frame([2, 6, 9], 2);
  const Em = () => frame([4, 7, 11], 4);
  const C = () => frame([0, 4, 7], 0);

  it('reads G D Em C a bar each, despite a stray beat', () => {
    const frames = [G(), G(), G(), G(), D(), D(), frame([2, 6, 9, 1], 1), D(), Em(), Em(), Em(), Em(), C(), C(), C(), C()];
    // A passing note in beat 7 must not change the chord mid-bar.
    const r = recognize(frames, { beatsPerBar: 4, rate: 'beat' });
    expect(r.beats).toEqual(['G', 'G', 'G', 'G', 'D', 'D', 'D', 'D', 'Em', 'Em', 'Em', 'Em', 'C', 'C', 'C', 'C']);
    expect(r.key).toEqual({ pc: 7, minor: false });
    const grid = toGrid(r.beats, 4, 1, 4);
    expect(grid).toEqual([
      ['G', '', '', ''],
      ['D', '', '', ''],
      ['Em', '', '', ''],
      ['C', '', '', ''],
    ]);
  });

  it('changes per bar only, or at half bars, as asked', () => {
    const frames = [G(), G(), C(), C(), D(), D(), D(), D()];
    expect(recognize(frames, { beatsPerBar: 4, rate: 'half' }).beats).toEqual(['G', 'G', 'C', 'C', 'D', 'D', 'D', 'D']);
    const perBar = recognize(frames, { beatsPerBar: 4, rate: 'bar' }).beats;
    expect(new Set(perBar.slice(0, 4)).size).toBe(1);
    expect(perBar.slice(4)).toEqual(['D', 'D', 'D', 'D']);
  });

  it('spells for the key, writes slash basses and silence as no chord', () => {
    const F = (bass = 5) => frame([5, 9, 0], bass);
    const Bb = () => frame([10, 2, 5], 10);
    const frames = [F(), F(), F(), F(), Bb(), Bb(), Bb(), Bb(), F(0), F(0), F(0), F(0), frame([], -1, 0), frame([], -1, 0), frame([], -1, 0), frame([], -1, 0)];
    const r = recognize(frames, { beatsPerBar: 4, rate: 'bar' });
    expect(r.beats.slice(0, 12)).toEqual(['F', 'F', 'F', 'F', 'Bb', 'Bb', 'Bb', 'Bb', 'F/C', 'F/C', 'F/C', 'F/C']);
    expect(r.beats.slice(12)).toEqual(['', '', '', '']);
    expect(toGrid(r.beats, 4, 1, 4)[3]).toEqual(['N.C.', '', '', '']);
  });

  it('builds chroma from notes: struck notes count most, ringing ones fade, the lowest is the bass', () => {
    const notes: RiffNote[] = [
      { start: 0, dur: 48, midi: 43, vel: 100 },
      { start: 0, dur: 48, midi: 59, vel: 100 },
      { start: 0, dur: 48, midi: 62, vel: 100 },
      { start: 24, dur: 12, midi: 64, vel: 60 },
    ];
    const f = beatChromas(notes, 4, 12);
    expect(f[0].bass).toBe(7);
    expect(f[0].chroma[7]).toBeGreaterThan(f[3].chroma[7]);
    expect(f[2].chroma[4]).toBeGreaterThan(0);
    expect(f[1].chroma[4]).toBe(0);
  });
});

// ---- tempo ----

function clicks(bpm: number, seconds: number, fps: number, phase = 0, accentEvery = 0): Float32Array {
  const env = new Float32Array(Math.round(seconds * fps));
  const period = (60 / bpm) * fps;
  for (let k = 0, t = phase * fps; t < env.length; k++, t += period) {
    const i = Math.round(t);
    if (i < env.length) env[i] = accentEvery && k % accentEvery === 0 ? 1 : 0.6;
    // An off-beat eighth, quieter.
    const j = Math.round(t + period / 2);
    if (j < env.length) env[j] = 0.25;
  }
  return env;
}

describe('tempo', () => {
  const fps = 86.13;
  it('finds the tempo of a steady pulse', () => {
    for (const bpm of [72, 96, 120, 140]) {
      const t = estimateTempo(clicks(bpm, 16, fps, 0.31), fps);
      expect(Math.abs(t.bpm - bpm) / bpm).toBeLessThan(0.02);
      expect(t.confidence).toBeGreaterThan(0.2);
    }
  });

  it("leans to the draft's tempo when the playing could be read at double or half", () => {
    const env = clicks(80, 16, fps, 0.1);
    expect(estimateTempo(env, fps, { prior: 160 }).bpm).toBeCloseTo(160, -1);
    expect(estimateTempo(env, fps, { prior: 80 }).bpm).toBeCloseTo(80, -1);
  });

  it('finds where the beats are (phase)', () => {
    const env = prepareEnvelope(clicks(100, 12, fps, 0.37), fps);
    const p = bestPhase(env, (60 / 100) * fps);
    const beat = 0.6;
    const ph = (p.phase / fps) % beat;
    expect(Math.min(Math.abs(ph - 0.37), Math.abs(ph - 0.37 + beat))).toBeLessThan(0.02);
  });

  it("keeps a click's tempo and nudges its downbeat onto the playing", () => {
    const env = clicks(90, 10, fps, 0.54);
    const t = clickTempo(env, fps, { bpm: 90, beatsPerBar: 4, offset: 0.5 });
    expect(t.bpm).toBe(90);
    expect(t.source).toBe('click');
    expect(Math.abs(t.phase - 0.54)).toBeLessThan(0.015);
  });
});

// ---- quantizing ----

describe('quantize', () => {
  const g: BeatGrid = { bpm: 120, origin: 0.2, ts: ts44 };
  const n = (t: number, midi = 60, d = 0.2): HeardNote => ({ t, d, midi, vel: 0.8 });

  it('puts seconds on the 12-ticks-a-cell grid', () => {
    expect(secondsToTicks(0.2, g)).toBe(0);
    expect(secondsToTicks(0.7, g)).toBeCloseTo(12);
  });

  it('snaps to eighths, sixteenths, triplets, and swung eighths', () => {
    expect(cellOffsets('8', ts44, false)).toEqual([0, 6]);
    expect(cellOffsets('16', ts44, false)).toEqual([0, 3, 6, 9]);
    expect(cellOffsets('8t', ts44, false)).toEqual([0, 4, 8]);
    expect(cellOffsets('8', ts44, true)).toEqual([0, 8]);
    expect(snap(7.4, cellOffsets('8', ts44, true))).toBe(8);
    expect(snap(11.2, cellOffsets('16', ts44, false))).toBe(12);
    // 6/8: cells are eighths.
    expect(cellOffsets('16', parseTimeSig('6/8'), false)).toEqual([0, 6]);
  });

  it('quantizes with a strictness: 1 on the grid, 0 as played, between in between', () => {
    // A note at tick 16 (120 BPM: 24 ticks a second): the nearest eighth is 18.
    const t = 0.2 + 16 / 24;
    const at = (strictness: number) => quantize([n(t)], g, { div: '8', swing: false, strictness })[0].start;
    expect(at(1)).toBe(18);
    expect(at(0)).toBe(16);
    expect(at(0.5)).toBe(17);
  });

  it('gives every note a length, merges a doubled note and keeps velocities as 1..127', () => {
    const q = quantize([n(0.2, 60, 0.01), n(0.205, 60, 0.3), n(0.2, 64, 0.5)], g, { div: '8', swing: false, strictness: 1 });
    expect(q.map((x) => [x.start, x.midi])).toEqual([
      [0, 60],
      [0, 64],
    ]);
    expect(q.every((x) => x.dur >= 3 && x.vel >= 1 && x.vel <= 127)).toBe(true);
    expect(q[1].dur).toBe(12);
  });

  it('chooses the downbeat where the strong low notes land, at or before the first note', () => {
    const notes = [n(0.5, 64), n(1.0, 40), n(1.5, 64), n(2.0, 64), n(2.5, 64), n(3.0, 40), n(3.5, 64)];
    const origin = chooseOrigin(notes, { bpm: 120, phase: 0, confidence: 1, source: 'estimate' }, ts44, 4);
    // Downbeats at 1.0 and 3.0 (the low notes): the first one at or before 0.5 is -1.0.
    expect(origin).toBeCloseTo(-1.0, 5);
    const click = chooseOrigin(notes, { bpm: 120, phase: 0.5, confidence: 1, source: 'click' }, ts44, 4);
    expect(click).toBeCloseTo(0.5, 5);
  });
});

// ---- fingering ----

const guitar = (tuning = GUITAR_STANDARD, capo = 0): Fretboard => ({ tuning, capo, maxFret: 22 });
const seq = (midis: number[], step = 6): RiffNote[] => midis.map((m, i) => ({ start: i * step, dur: step, midi: m, vel: 100 }));
const frets = (ns: RiffNote[]) => ns.map((n) => `${n.string}:${n.fret}`);

describe('fingering', () => {
  it('lists every place a pitch can be played', () => {
    expect(positionsFor(64, guitar()).map((p) => `${p.string}:${p.fret}`)).toEqual(['6:24', '5:19', '4:14', '3:9', '2:5', '1:0'].filter((x) => Number(x.split(':')[1]) <= 22));
  });

  it('plays an open-position riff on open strings', () => {
    // E G A, E G Bb A (a blues riff in E): open E, G at the 3rd fret, open A.
    const r = fingerRiff(seq([40, 43, 45, 40, 43, 46, 45]), guitar());
    expect(frets(r)).toEqual(['6:0', '6:3', '5:0', '6:0', '6:3', '5:1', '5:0']);
  });

  it('follows the capo and drop D', () => {
    // The same riff under capo 2: F# A B is open, 3rd fret, open.
    expect(frets(fingerRiff(seq([42, 45, 47]), guitar(GUITAR_STANDARD, 2)))).toEqual(['6:0', '6:3', '5:0']);
    // Drop D power chords: D5 (0 0 0) then F5 (3 3 3) on the bottom three strings.
    const dropD = [38, 45, 50, 55, 59, 64];
    const chords: RiffNote[] = [
      ...[38, 45, 50].map((m) => ({ start: 0, dur: 12, midi: m, vel: 100 })),
      ...[41, 48, 53].map((m) => ({ start: 12, dur: 12, midi: m, vel: 100 })),
    ];
    expect(frets(fingerRiff(chords, guitar(dropD)))).toEqual(['6:0', '5:0', '4:0', '6:3', '5:3', '4:3']);
  });

  it('keeps a high riff in one position rather than jumping to open strings', () => {
    // E minor pentatonic at the 12th fret, played fast: B D E G E D B (top two strings).
    const r = fingerRiff(seq([71, 74, 76, 79, 76, 74, 71], 3), guitar());
    expect(frets(r)).toEqual(['2:12', '2:15', '1:12', '1:15', '1:12', '2:15', '2:12']);
    // Low, it's open position: A C D E G on the D, G, B and E strings.
    expect(frets(fingerRiff(seq([57, 60, 62, 64, 67], 3), guitar()))).toEqual(['3:2', '2:1', '2:3', '1:0', '1:3']);
  });

  it('plays a chord as its library shape when the chord is known', () => {
    // G major, all six strings: 3 2 0 0 0 3.
    const notes = [43, 47, 50, 55, 59, 67].map((m) => ({ start: 0, dur: 48, midi: m, vel: 100 }));
    const shapes = (c: string) => (c === 'G' ? [{ frets: [3, 2, 0, 0, 0, 3], baseFret: 1 }] : []);
    const r = fingerRiff(notes, guitar(), { chordAt: () => 'G', shapes });
    expect(frets(r)).toEqual(['6:3', '5:2', '4:0', '3:0', '2:0', '1:3']);
  });

  it('fingers bass lines on a 4-string bass, and folds notes out of range by octaves', () => {
    const bass: Fretboard = { tuning: BASS_STANDARD, capo: 0, maxFret: 20 };
    expect(frets(fingerRiff(seq([28, 33, 38, 31]), bass))).toEqual(['4:0', '3:0', '2:0', '4:3']);
    const fitted = fitRange(seq([16, 90]), guitar());
    expect(fitted.map((n) => n.midi)).toEqual([40, 78]);
  });

  it('gives a note its other places to play, nearest first', () => {
    const alt = alternatives({ start: 0, dur: 6, midi: 64, vel: 100, string: 2, fret: 5 }, guitar());
    expect(alt[0]).toEqual({ string: 2, fret: 5 });
    expect(alt.map((p) => p.fret)).toContain(0);
  });
});

// ---- alphaTex, MIDI, ASCII tab ----

const riff: Riff = {
  inst: 'guitar',
  tuning: GUITAR_STANDARD,
  capo: 0,
  cells: 4,
  den: 4,
  bars: 2,
  notes: [
    { start: 0, dur: 6, midi: 40, vel: 100, string: 6, fret: 0 },
    { start: 6, dur: 6, midi: 43, vel: 100, string: 6, fret: 3 },
    { start: 12, dur: 12, midi: 45, vel: 100, string: 5, fret: 0 },
    { start: 48, dur: 48, midi: 43, vel: 100, string: 6, fret: 3 },
    { start: 48, dur: 48, midi: 47, vel: 100, string: 5, fret: 2 },
    { start: 48, dur: 48, midi: 50, vel: 100, string: 4, fret: 0 },
  ],
};

describe('alphaTex', () => {
  it('writes tuning, capo, time signature and beats with their lengths', () => {
    const tex = riffToAlphaTex({ ...riff, capo: 2, notes: riff.notes.map((n) => ({ ...n, midi: n.midi + 2 })) }, { title: 'Riff "1"', bpm: 96 });
    expect(tex).toContain('\\title "Riff 1"');
    expect(tex).toContain('\\tempo 96');
    expect(tex).toContain('\\tuning (E4 B3 G3 D3 A2 E2)');
    expect(tex).toContain('\\capo 2');
    expect(tex).toContain('\\ts 4 4');
    const bars = tex.split('\n').slice(-2);
    expect(bars[0]).toBe(':8 0.6 3.6 :4 0.5 :2 r |');
    expect(bars[1]).toBe(':1 (3.6 2.5 0.4)');
  });

  it('writes triplets, and a bar on the triplet grid when that fits better', () => {
    expect(barGrid([0, 4, 8], 4)).toBe(2);
    expect(barGrid([0, 3, 6], 4)).toBe(3);
    const trip: Riff = { ...riff, bars: 1, notes: [0, 4, 8].map((s) => ({ start: s, dur: 4, midi: 40, vel: 90, string: 6, fret: 0 })) };
    expect(riffToAlphaTex(trip).split('\n').at(-1)).toBe(':8 0.6 {tu 3} 0.6 {tu 3} 0.6 {tu 3} :2 r {d}');
  });

  it('is read by alphaTab as the same notes, and exports as Guitar Pro 7', async () => {
    const at = await import('@coderline/alphatab');
    const imp = new at.importer.AlphaTexImporter();
    const settings = new at.Settings();
    imp.initFromString(riffToAlphaTex(riff, { bpm: 100 }), settings);
    const score = imp.readScore();
    const staff = score.tracks[0].staves[0];
    expect(score.masterBars.length).toBe(2);
    expect(staff.tuning).toEqual([64, 59, 55, 50, 45, 40]);
    const beats = staff.bars.flatMap((b) => b.voices[0].beats).filter((b) => !b.isRest);
    // alphaTab numbers strings from the lowest (1); we (and tab) from the highest.
    expect(beats.map((b) => b.notes.map((n) => `${7 - n.string}:${n.fret}`).join(' '))).toEqual(['6:0', '6:3', '5:0', '6:3 5:2 4:0']);
    const gp = new at.exporter.Gp7Exporter().export(score, settings);
    expect(gp.length).toBeGreaterThan(500);
    expect([gp[0], gp[1]]).toEqual([0x50, 0x4b]); // a zip
  });
});

describe('MIDI writer', () => {
  it('writes variable-length quantities', () => {
    expect(vlq(0)).toEqual([0]);
    expect(vlq(127)).toEqual([0x7f]);
    expect(vlq(128)).toEqual([0x81, 0x00]);
    expect(vlq(480)).toEqual([0x83, 0x60]);
    expect(vlq(0x0fffffff)).toEqual([0xff, 0xff, 0xff, 0x7f]);
  });

  it('writes a format-0 file byte for byte', () => {
    const bytes = writeMidi([{ start: 0, dur: 480, midi: 64, vel: 100 }], { bpm: 120, program: 25 });
    expect([...bytes]).toEqual([
      ...[0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0x01, 0xe0],
      ...[0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, 31],
      ...[0x00, 0xff, 0x51, 0x03, 0x07, 0xa1, 0x20], // tempo 500,000 µs a quarter
      ...[0x00, 0xff, 0x58, 0x04, 4, 2, 24, 8], // 4/4
      ...[0x00, 0xc0, 25], // steel guitar
      ...[0x00, 0x90, 64, 100],
      ...[0x83, 0x60, 0x80, 64, 0],
      ...[0x00, 0xff, 0x2f, 0x00],
    ]);
  });

  it('turns riff ticks into MIDI ticks (12 a cell; a cell is a quarter in 4/4, an eighth in 6/8)', () => {
    expect(riffMidiNotes([{ start: 12, dur: 6, midi: 60, vel: 90 }], 4)[0]).toMatchObject({ start: 480, dur: 240 });
    expect(riffMidiNotes([{ start: 12, dur: 6, midi: 60, vel: 90 }], 8)[0]).toMatchObject({ start: 240, dur: 120 });
  });
});

describe('riff as ASCII tab in the song text', () => {
  it('reads back through the tab parser and player as the same notes', () => {
    const lines = riffLines(riff);
    const blocks = parseTab(['[tab]', ...lines, '[/tab]'].join('\n'), 'ug');
    const tab = blocks.find((b) => b.kind === 'tab');
    expect(tab).toBeTruthy();
    const plan = planTab(tab!.kind === 'tab' ? tab!.lines.map((l) => (l.kind === 'staff' ? { kind: 'staff' as const, text: l.text } : { kind: 'chords' as const })) : [], { instrument: 'guitar' });
    const got = planNotes(plan!).map((n) => `${n.at}:${n.midi}`);
    // A column is a sixteenth: 3 ticks.
    expect(got.sort()).toEqual(riff.notes.map((n) => `${n.start / 3}:${n.midi}`).sort());
  });

  it('is part of the draft content, under the section', () => {
    const st: DraftStructure = { v: 2, sections: [{ id: 'a', name: '', kind: 'intro', chords: [['E', '', '', '']], lyrics: [], repeat: 1, riffs: [riff] }] };
    expect(draftContent(st)).toMatch(/^\[Intro\]\n\| \[ch\]E\[\/ch\] \|\n\n\[tab\]\ne\|/);
  });
});

// ---- jam ----

describe('riff in the jam', () => {
  it('slices a riff into bars, looping it over a longer section', () => {
    const r: Riff = { ...riff, bars: 1, notes: [{ start: 0, dur: 12, midi: 40, vel: 127 }, { start: 36, dur: 12, midi: 43, vel: 64 }] };
    expect(riffSlice(r, 48, 96)).toEqual([
      { tick: 0, midi: 40, dur: 12, vel: 1 },
      { tick: 36, midi: 43, dur: 12, vel: 64 / 127 },
    ]);
  });

  it('plays a riff-only section: a bass riff on the bass part, a guitar riff on the riff part', () => {
    const st: DraftStructure = { v: 2, sections: [{ id: 'a', name: '', kind: 'intro', chords: [], lyrics: [], repeat: 2, riffs: [{ ...riff, inst: 'bass', tuning: BASS_STANDARD }] }] };
    const tl = timeline(st, '4/4');
    expect(tl.length).toBe(4);
    const ev = barEvents(tl[2], { ts: ts44, feel: 'swing', click: false });
    expect(ev.filter((e) => e.part === 'riff')).toEqual([]);
    const b = ev.filter((e) => e.part === 'bass');
    expect(b.map((e) => e.tick)).toEqual([0, 6, 12]);
    expect(b[0]).toMatchObject({ midi: 40 });
    // The riff part's voice can take it instead.
    const asRiff = barEvents(tl[2], { ts: ts44, feel: 'straight', click: false, jam: { count_in: 0, click: false, fills: true, parts: { riff: { vol: 1, pattern: 'bass' }, bass: { vol: 1, pattern: 'off' } } } });
    expect(asRiff.filter((e) => e.part === 'riff')[0]).toMatchObject({ voice: 'bass', midi: 40 });
    const g = timeline({ v: 2, sections: [{ ...st.sections[0], riffs: [riff] }] }, '4/4');
    const r = barEvents(g[2], { ts: ts44, feel: 'swing', click: false }).filter((e) => e.part === 'riff');
    expect(r.map((e) => e.tick)).toEqual([0, 6, 12]);
    expect(r[0]).toMatchObject({ voice: 'guitar', midi: 40 });
    const muted = barEvents(tl[0], { ts: ts44, feel: 'straight', click: false, jam: { count_in: 0, click: false, fills: true, parts: { riff: { vol: 1, pattern: 'off' } } } });
    expect(muted.some((e) => e.part === 'riff')).toBe(false);
    expect(TPC).toBe(12);
  });
});

// ---- single notes ----

const SR = 22050;
function tone(notes: { t: number; d: number; midi: number; amp?: number; vibrato?: number }[], seconds: number, harmonics = [1, 0.5, 0.3]): Float32Array {
  const x = new Float32Array(Math.round(seconds * SR));
  for (const n of notes) {
    const f0 = 440 * 2 ** ((n.midi - 69) / 12);
    const a = Math.round(n.t * SR);
    const len = Math.round(n.d * SR);
    let ph = 0;
    for (let i = 0; i < len && a + i < x.length; i++) {
      const t = i / SR;
      const f = f0 * 2 ** (((n.vibrato ?? 0) * Math.sin(2 * Math.PI * 5.5 * t)) / 1200);
      ph += (2 * Math.PI * f) / SR;
      const env = Math.min(1, t / 0.005) * Math.exp(-t * 2) * Math.min(1, (len - i) / (0.01 * SR));
      let v = 0;
      harmonics.forEach((h, k) => (v += h * Math.sin((k + 1) * ph)));
      x[a + i] += (n.amp ?? 0.4) * env * v;
    }
  }
  return x;
}

describe('single-note tracking', () => {
  it('finds each note, its pitch and onset', () => {
    const truth = [
      { t: 0.1, d: 0.3, midi: 52 },
      { t: 0.45, d: 0.3, midi: 55 },
      { t: 0.8, d: 0.3, midi: 57 },
      { t: 1.15, d: 0.5, midi: 64 },
    ];
    const notes = segmentNotes(trackPitch(tone(truth, 2), SR));
    expect(notes.map((n) => n.midi)).toEqual([52, 55, 57, 64]);
    notes.forEach((n, i) => expect(Math.abs(n.t - truth[i].t)).toBeLessThan(0.03));
  });

  it('splits a re-struck note, and keeps a hummed note with vibrato whole', () => {
    const again = segmentNotes(trackPitch(tone([{ t: 0.1, d: 0.4, midi: 57 }, { t: 0.5, d: 0.4, midi: 57 }], 1.2), SR));
    expect(again.length).toBe(2);
    const hum = segmentNotes(trackPitch(tone([{ t: 0.1, d: 1.2, midi: 60, vibrato: 35 }], 1.5, [1, 0.6, 0.4, 0.2]), SR));
    expect(hum.length).toBe(1);
    expect(hum[0].midi).toBe(60);
    expect(hum[0].d).toBeGreaterThan(1);
  });

  it('says how much a clip sounds like one note at a time', () => {
    const one = trackPitch(tone([{ t: 0.1, d: 1, midi: 57 }], 1.2), SR);
    const chord = trackPitch(tone([{ t: 0.1, d: 1, midi: 55 }, { t: 0.1, d: 1, midi: 59 }, { t: 0.1, d: 1, midi: 62 }, { t: 0.1, d: 1, midi: 66 }], 1.2), SR);
    expect(mononess(one)).toBeGreaterThan(0.8);
    expect(mononess(chord)).toBeLessThan(mononess(one));
  });

  it('merges a flicker inside one note but not a new attack', () => {
    const ns = [
      { t: 0, d: 0.2, midi: 60, vel: 0.5 },
      { t: 0.22, d: 0.2, midi: 60, vel: 0.5 },
    ];
    expect(mergeNotes(ns, 0.05).length).toBe(1);
    expect(mergeNotes(ns, 0.05, (n) => n.t > 0.1).length).toBe(2);
  });
});

// ---- the note model's decoding ----

describe('Basic Pitch decoding', () => {
  it('turns onset and frame probabilities into notes, with the window timing', () => {
    const n = 200;
    const frames = new Float32Array(n * BP_KEYS);
    const onsets = new Float32Array(n * BP_KEYS);
    const put = (key: number, a: number, b: number) => {
      onsets[a * BP_KEYS + key] = 0.9;
      for (let f = a; f < b; f++) frames[f * BP_KEYS + key] = 0.8;
    };
    put(40 - 21, 10, 50); // E2
    put(47 - 21, 10, 50); // B2
    put(64 - 21, 60, 70); // E4, short
    // A sustained note with no onset (found by the "melodia" pass).
    for (let f = 100; f < 160; f++) frames[f * BP_KEYS + (55 - 21)] = 0.6;
    const notes = decodeNotes(frames, onsets, n);
    expect(notes.map((x) => x.midi)).toEqual([40, 47, 64, 55]);
    expect(notes[0].t).toBeCloseTo(frameTime(10), 5);
    expect(notes[0].d).toBeCloseTo(frameTime(50) - frameTime(10), 2);
    expect(BP_FPS).toBe(86);
    // Outside the range asked for: gone.
    const high = decodeNotes(frames.slice(), onsets.slice(), n, { maxHz: 300 });
    expect(high.map((x) => x.midi)).toEqual([40, 47, 55]);
  });
});

// ---- the whole page-side result ----

function analysis(notes: HeardNote[], bpm = 120, phase = 0): Analysis {
  return { mode: 'poly', mononess: 0.2, notes, duration: 8, tempo: { bpm, phase, confidence: 1, source: 'click' }, onsets: new Float32Array(10), fps: 86, chroma: new Float32Array(0), chromaFps: 21, backend: 'wasm', timings: {} };
}

describe('Listen result', () => {
  it('turns a strummed G D Em C into chords, a riff and alphaTex', () => {
    const shapes: Record<string, number[]> = { G: [43, 47, 50, 55, 59, 67], D: [50, 57, 62, 66], Em: [40, 47, 52, 55, 59, 64], C: [48, 52, 55, 60, 64] };
    const notes: HeardNote[] = [];
    ['G', 'D', 'Em', 'C'].forEach((c, bar) => {
      for (let beat = 0; beat < 4; beat++) for (const m of shapes[c]) notes.push({ t: bar * 2 + beat * 0.5 + 0.004 * (m % 5), d: 0.45, midi: m, vel: beat ? 0.6 : 0.9 });
    });
    const r = buildResult(analysis(notes), { bpm: 120, origin: null, ts: ts44, div: '8', swing: false, strictness: 1, rate: 'half', simple: false, inst: 'guitar', tuning: GUITAR_STANDARD, capo: 0 });
    expect(r.bars).toBe(4);
    expect(r.chordGrid.map((b) => b[0])).toEqual(['G', 'D', 'Em', 'C']);
    expect(r.key).toBe('G');
    expect(r.riff.notes.every((n) => n.string && n.fret !== undefined)).toBe(true);
    expect(r.tex).toContain('\\ts 4 4');
  });

  it('merges chords into a section: replace, or fill only the empty bars', () => {
    const target = [['A', '', '', ''], ['', '', '', ''], ['', '', '', '']];
    const chords = [['G', '', '', ''], ['', '', '', ''], ['C', '', 'D', '']];
    expect(mergeChords(target, chords, { at: 0, from: 0, to: 3, mode: 'replace', cells: 4 })).toEqual(chords);
    expect(mergeChords(target, chords, { at: 0, from: 0, to: 3, mode: 'fill', cells: 4 })).toEqual([['A', '', '', ''], ['G', '', '', ''], ['C', '', 'D', '']]);
    // From bar 2 of what was heard, into bar 3 of the section (it grows).
    expect(mergeChords(target, chords, { at: 3, from: 1, to: 3, mode: 'replace', cells: 4 })).toEqual([...target, ['G', '', '', ''], ['C', '', 'D', '']]);
  });
});

// ---- the worker's protocol ----

describe('Listen worker protocol', () => {
  function pair(): [Port, Port] {
    const a: Port = { onmessage: null, postMessage: (m) => queueMicrotask(() => b.onmessage?.({ data: m } as MessageEvent)) };
    const b: Port = { onmessage: null, postMessage: (m) => queueMicrotask(() => a.onmessage?.({ data: m } as MessageEvent)) };
    return [a, b];
  }

  it('answers an analysis with progress, then the result; single notes never load the model', async () => {
    const [page, worker] = pair();
    let loads = 0;
    const handle = createHandler(async () => {
      loads++;
      throw new Error('no model here');
    });
    worker.onmessage = (e) => void handle(e.data as Envelope, (r: Reply) => worker.postMessage(r));
    const client = new ListenClient(page);
    const stages: string[] = [];
    const audio = tone([{ t: 0.1, d: 0.4, midi: 57 }, { t: 0.6, d: 0.4, midi: 60 }], 1.5);
    const r = await client.analyze({ audio, sampleRate: SR, mode: 'mono' }, { model: '', wasm: {} }, (s) => stages.push(s));
    expect(r.mode).toBe('mono');
    expect(r.notes.map((n) => n.midi)).toEqual([57, 60]);
    expect(stages.at(-1)).toBe('Done');
    expect(loads).toBe(0);
    // Chords need the model: its failure comes back as an error.
    await expect(client.analyze({ audio: tone([{ t: 0.1, d: 0.4, midi: 57 }], 1), sampleRate: SR, mode: 'poly' }, { model: '', wasm: {} })).rejects.toThrow('no model here');
    expect(loads).toBe(1);
  });

  it('fails what is waiting when the worker dies', async () => {
    const page: Port = { onmessage: null, postMessage: () => {} };
    const client = new ListenClient(page);
    const p = client.warm({ model: '', wasm: {} });
    client.fail('gone');
    await expect(p).rejects.toThrow('gone');
  });
});

// ---- light edits to a riff lane ----

import { deleteNotes, nextPosition, nudgeNotes, recapoRiff, transposeNotes, transposeRiff } from './riffedit';

describe('riff edits', () => {
  it('transposes a note and fingers it near where it was', () => {
    const r = transposeNotes(riff, new Set([1]), 2); // G (6:3) → A
    expect(r.notes[1]).toMatchObject({ midi: 45, string: 6, fret: 5 });
    expect(r.notes[0]).toBe(riff.notes[0]);
  });

  it('nudges inside the riff and deletes', () => {
    const r = nudgeNotes(riff, new Set([0]), -3);
    expect(r.notes[0].start).toBe(0);
    expect(nudgeNotes(riff, new Set([3]), 3).notes[3]).toMatchObject({ start: 51, dur: 45 });
    expect(deleteNotes(riff, new Set([0, 1])).notes.length).toBe(4);
  });

  it('plays a note on another string, keeping its pitch', () => {
    const r = nextPosition(riff, 2); // A on the open 5th string
    expect(r.notes[2]).toMatchObject({ midi: 45, string: 6, fret: 5 });
    expect(nextPosition(r, 2).notes[2]).toMatchObject({ string: 5, fret: 0 });
  });

  it('moves with the key, and keeps its sound under another capo', () => {
    const up = transposeRiff(riff, 2);
    expect(up.notes.map((n) => n.midi)).toEqual(riff.notes.map((n) => n.midi + 2));
    expect(up.notes.every((n) => n.string && n.fret !== undefined)).toBe(true);
    const c2 = recapoRiff(up, 2);
    expect(c2.capo).toBe(2);
    expect(c2.notes.map((n) => n.midi)).toEqual(up.notes.map((n) => n.midi));
    expect(c2.notes[0]).toMatchObject({ string: 6, fret: 0 });
  });
});

describe('downbeat of a riff', () => {
  it('starts a riff on its first note when nothing argues otherwise', () => {
    const b = 0.6; // 100 BPM
    const ns: HeardNote[] = [40, 43, 45, 47, 50, 52, 55, 52, 50, 47, 45, 43, 40, 43, 45, 40].map((m, i) => ({ t: 0.25 + (i * b) / 2, d: b / 2, midi: m, vel: 0.85 }));
    const o = chooseOrigin(ns, { bpm: 100, phase: 0.25 + b, confidence: 1, source: 'estimate' }, ts44, 4);
    expect(o).toBeCloseTo(0.25, 3);
  });
});
