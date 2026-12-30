// The evaluation's test clips: what's played (notes, chords per bar, tempo),
// rendered at test time (render.ts), so the repository keeps only this.

import type { Timbre } from '../../audio/synth';
import type { HeardNote, ListenMode } from '../types';
import { renderHum, renderNotes, strum, type PlayedNote } from './render';

export interface EvalCase {
  id: string;
  name: string;
  bpm: number;
  timeSig: string;
  /** What the player would pick (Auto must agree for the "auto" run). */
  mode: ListenMode;
  expectMode: 'mono' | 'poly';
  /** Truth: every note struck (the notes to find). */
  notes: HeardNote[];
  /** Truth: a chord per bar (empty: not a chord case). */
  chords: string[];
  inst: 'guitar' | 'bass';
  tuning: number[];
  /** Hz range to hear (the instrument's). */
  minHz?: number;
  maxHz?: number;
  render: () => Float32Array;
}

const STD = [40, 45, 50, 55, 59, 64];
const DROP_D = [38, 45, 50, 55, 59, 64];
const BASS = [28, 33, 38, 43];

/** Open chord shapes as sounding pitches, low string first. */
const SHAPES: Record<string, number[]> = {
  G: [43, 47, 50, 55, 59, 67],
  D: [50, 57, 62, 66],
  Em: [40, 47, 52, 55, 59, 64],
  C: [48, 52, 55, 60, 64],
  Am: [45, 52, 57, 60, 64],
  F: [41, 48, 53, 57, 60, 65],
  E: [40, 47, 52, 56, 59, 64],
};

const beat = (bpm: number) => 60 / bpm;
const LEAD = 0.25; // seconds of silence before the first note

function strummed(): EvalCase {
  const bpm = 96;
  const b = beat(bpm);
  const prog = ['G', 'D', 'Em', 'C', 'G', 'D', 'Em', 'C'];
  // D - D U - U D U (eighths): strokes at these eighths of the bar.
  const strokes: [number, boolean, number][] = [
    [0, false, 1],
    [2, false, 0.8],
    [3, true, 0.6],
    [5, true, 0.6],
    [6, false, 0.75],
    [7, true, 0.6],
  ];
  const played: PlayedNote[] = [];
  prog.forEach((c, bar) => {
    strokes.forEach(([e, up, v], k) => {
      const t = LEAD + bar * 4 * b + (e * b) / 2;
      const next = k + 1 < strokes.length ? LEAD + bar * 4 * b + (strokes[k + 1][0] * b) / 2 : LEAD + (bar + 1) * 4 * b;
      played.push(...strum(SHAPES[c], t, next, v, up));
    });
  });
  const seconds = LEAD + prog.length * 4 * b + 1.5;
  return {
    id: 'strum-g-d-em-c',
    name: 'Open chords strummed: G D Em C ×2 (96 BPM)',
    bpm,
    timeSig: '4/4',
    mode: 'auto',
    expectMode: 'poly',
    notes: played,
    chords: prog,
    inst: 'guitar',
    tuning: STD,
    minHz: 70,
    maxHz: 1400,
    render: () => renderNotes(played, 'guitar', seconds),
  };
}

function riffSlidesBends(): EvalCase {
  const bpm = 100;
  const s = beat(bpm) / 4; // a sixteenth
  // E minor pentatonic, open position, with a slide 5→7 on the G string and a bend at the 7th fret of the G string (D3+… = A3 → B3).
  const seq: [number, number, Partial<PlayedNote>?][] = [
    [40, 2],
    [43, 2],
    [45, 2],
    [47, 2],
    [50, 2, { slideTo: 52 }],
    [52, 4],
    [55, 2],
    [52, 2],
    [50, 2],
    [47, 2],
    [45, 4],
    [57, 4, { bend: 2, bendAt: 0.12 }],
    [55, 2],
    [52, 2],
    [50, 4],
    [47, 2],
    [45, 2],
    [43, 2],
    [40, 6],
  ];
  const played: PlayedNote[] = [];
  const truth: HeardNote[] = [];
  let t = LEAD;
  for (const [m, len, extra] of seq) {
    const d = len * s;
    played.push({ t, d, midi: m, vel: 0.85, ...extra });
    truth.push({ t, d, midi: m, vel: 0.85 });
    // A slide lands on its target: that note is heard too (not picked).
    t += d;
  }
  // The slide's target note is the next one in the sequence (played picked), as written.
  return {
    id: 'riff-slides-bends',
    name: 'Single-note riff with a slide and a bend (100 BPM)',
    bpm,
    timeSig: '4/4',
    mode: 'auto',
    expectMode: 'mono',
    notes: truth,
    chords: [],
    inst: 'guitar',
    tuning: STD,
    minHz: 70,
    maxHz: 1400,
    render: () => renderNotes(played, 'guitar', t + 1.5),
  };
}

function powerChordsDropD(): EvalCase {
  const bpm = 140;
  const e = beat(bpm) / 2;
  const chord = (root: number) => [root, root + 7, root + 12];
  // D5 ×6 eighths, F5 ×2 | G5 ×6, F5 ×2, palm-muted except the accents; twice.
  const bars = ['D5', 'G5', 'D5', 'G5'];
  const played: PlayedNote[] = [];
  bars.forEach((c, bar) => {
    for (let k = 0; k < 8; k++) {
      const root = k >= 6 ? 41 : c === 'D5' ? 38 : 43;
      const t = LEAD + bar * 8 * e + k * e;
      const accent = k === 0 || k === 6;
      for (const [i, m] of chord(root).entries()) played.push({ t: t + i * 0.006, d: e * 0.95, midi: m, vel: accent ? 1 : 0.75, choke: accent ? undefined : e * 0.45 });
    }
  });
  const seconds = LEAD + bars.length * 8 * e + 1.2;
  return {
    id: 'power-drop-d',
    name: 'Power-chord riff in drop D, palm-muted, overdriven (140 BPM)',
    bpm,
    timeSig: '4/4',
    mode: 'auto',
    expectMode: 'poly',
    notes: played,
    chords: bars,
    inst: 'guitar',
    tuning: DROP_D,
    minHz: 65,
    maxHz: 1400,
    render: () => renderNotes(played, 'guitar', seconds, { drive: 4 }),
  };
}

function hummed(): EvalCase {
  const bpm = 84;
  const b = beat(bpm);
  // A folk-ish tune in G: G A B D | E D B A | G (half) ...
  const tune: [number, number][] = [
    [67, 1],
    [69, 1],
    [71, 1],
    [74, 1],
    [76, 1],
    [74, 1],
    [71, 1],
    [69, 1],
    [67, 2],
    [71, 1],
    [69, 1],
    [67, 4],
  ];
  const notes: HeardNote[] = [];
  let t = LEAD;
  for (const [m, len] of tune) {
    notes.push({ t, d: len * b - 0.015, midi: m - 12, vel: 0.8 });
    t += len * b;
  }
  return {
    id: 'hummed-melody',
    name: 'Hummed melody with vibrato and glides (84 BPM)',
    bpm,
    timeSig: '4/4',
    mode: 'auto',
    expectMode: 'mono',
    notes,
    chords: [],
    inst: 'guitar',
    tuning: STD,
    minHz: 70,
    maxHz: 1200,
    render: () => renderHum(notes, t + 1),
  };
}

function fingerpicked(): EvalCase {
  const bpm = 80;
  const e = beat(bpm) / 2;
  const prog = ['Am', 'C', 'G', 'E'];
  // Bass, then up the strings and back: p i m a m i (eighths, 8 to a bar).
  const pick = (shape: number[]) => [shape[0], shape[2], shape[3], shape[4], shape[shape.length - 1], shape[4], shape[3], shape[2]];
  const played: PlayedNote[] = [];
  prog.forEach((c, bar) => {
    pick(SHAPES[c]).forEach((m, k) => {
      const t = LEAD + bar * 8 * e + k * e;
      // Ring to the end of the bar (fingerpicking lets strings ring).
      played.push({ t, d: LEAD + (bar + 1) * 8 * e - t, midi: m, vel: k === 0 ? 0.95 : 0.7 });
    });
  });
  const seconds = LEAD + prog.length * 8 * e + 1.5;
  return {
    id: 'fingerpicked-am-c-g-e',
    name: 'Fingerpicked arpeggios: Am C G E (80 BPM)',
    bpm,
    timeSig: '4/4',
    mode: 'auto',
    expectMode: 'poly',
    notes: played,
    chords: prog,
    inst: 'guitar',
    tuning: STD,
    minHz: 70,
    maxHz: 1400,
    render: () => renderNotes(played, 'guitar', seconds),
  };
}

function pianoChords(): EvalCase {
  const bpm = 100;
  const b = beat(bpm);
  const prog = ['Am', 'F', 'C', 'G'];
  const voicing: Record<string, number[]> = { Am: [45, 57, 60, 64], F: [41, 57, 60, 65], C: [48, 55, 60, 64], G: [43, 55, 59, 62] };
  const played: PlayedNote[] = [];
  prog.forEach((c, bar) => {
    for (const k of [0, 2]) for (const m of voicing[c]) played.push({ t: LEAD + (bar * 4 + k) * b, d: 2 * b - 0.05, midi: m, vel: k ? 0.6 : 0.85 });
  });
  return {
    id: 'piano-am-f-c-g',
    name: 'Piano chords, half notes: Am F C G (100 BPM)',
    bpm,
    timeSig: '4/4',
    mode: 'auto',
    expectMode: 'poly',
    notes: played,
    chords: prog,
    inst: 'guitar',
    tuning: STD,
    minHz: 50,
    maxHz: 2000,
    render: () => renderNotes(played, 'piano' as Timbre, LEAD + prog.length * 4 * b + 1.5),
  };
}

function bassLine(): EvalCase {
  const bpm = 110;
  const e = beat(bpm) / 2;
  // Root and fifth eighths: A | A | D | E, a bar each.
  const roots = [33, 33, 38, 40];
  const played: PlayedNote[] = [];
  roots.forEach((r, bar) => {
    [r, r, r + 7, r, r, r + 7, r + 12, r + 7].forEach((m, k) => played.push({ t: LEAD + (bar * 8 + k) * e, d: e * 0.9, midi: m, vel: k % 2 ? 0.7 : 0.9 }));
  });
  return {
    id: 'bass-root-fifth',
    name: 'Bass line, root–fifth eighths (110 BPM)',
    bpm,
    timeSig: '4/4',
    mode: 'auto',
    expectMode: 'mono',
    notes: played,
    chords: [],
    inst: 'bass',
    tuning: BASS,
    minHz: 35,
    maxHz: 500,
    render: () => renderNotes(played, 'bass', LEAD + roots.length * 8 * e + 1.2),
  };
}

export const CASES: EvalCase[] = [strummed(), riffSlidesBends(), powerChordsDropD(), hummed(), fingerpicked(), pianoChords(), bassLine()];
