// A small song with everything the exports have to carry: an intro riff
// with techniques, verse and chorus with words, a bass riff, a key change,
// a tempo change, 3/4 and 6/8 bars, a ritardando and a held last chord.
// Used by the export tests (and to write the demo files).

import type { ExportSource } from './song';
import type { DraftStructure, Riff } from '../types';

const lead: Riff = {
  name: 'Lead',
  inst: 'guitar',
  tuning: [40, 45, 50, 55, 59, 64],
  capo: 0,
  cells: 4,
  den: 4,
  bars: 2,
  notes: [
    { start: 0, dur: 6, midi: 69, vel: 100, string: 1, fret: 5, tech: ['h'] },
    { start: 6, dur: 6, midi: 71, vel: 90, string: 1, fret: 7 },
    { start: 12, dur: 12, midi: 69, vel: 100, string: 2, fret: 10, tech: ['b'], bend: 2 },
    { start: 24, dur: 12, midi: 69, vel: 100, string: 2, fret: 10, tie: true },
    { start: 36, dur: 6, midi: 40, vel: 90, string: 6, fret: 0, tech: ['pm'] },
    { start: 42, dur: 6, midi: 40, vel: 90, string: 6, fret: 0, tech: ['pm'] },
    { start: 48, dur: 24, midi: 67, vel: 100, string: 1, fret: 3, tech: ['~'] },
    { start: 72, dur: 12, midi: 76, vel: 90, string: 1, fret: 12, tech: ['<>'] },
    { start: 84, dur: 12, midi: 52, vel: 90, string: 5, fret: 7, tech: ['/'] },
  ],
};

const bassRiff: Riff = {
  name: 'Bass',
  inst: 'bass',
  tuning: [28, 33, 38, 43],
  capo: 0,
  cells: 4,
  den: 4,
  bars: 1,
  notes: [
    { start: 0, dur: 12, midi: 31, vel: 110, string: 4, fret: 3 },
    { start: 18, dur: 6, midi: 31, vel: 90, string: 4, fret: 3 },
    { start: 24, dur: 12, midi: 38, vel: 100, string: 2, fret: 0 },
    { start: 36, dur: 12, midi: 35, vel: 100, string: 3, fret: 2 },
  ],
};

export const demoStructure: DraftStructure = {
  v: 2,
  sections: [
    { id: 'i', name: '', kind: 'intro', repeat: 1, chords: [['G', '', '', ''], ['C', '', 'D', '']], lyrics: [], riffs: [lead] },
    {
      id: 'v',
      name: '',
      kind: 'verse',
      repeat: 1,
      chords: [['G', '', '', ''], ['Em', '', '', ''], ['C', '', '', ''], ['D', '', '', '']],
      lyrics: [
        { text: 'Down by the river where the old lights burn', chords: [] },
        { text: 'Every road I take keeps leading me home', chords: [] },
      ],
      riffs: [bassRiff],
    },
    {
      id: 'c',
      name: '',
      kind: 'chorus',
      repeat: 1,
      chords: [['C', '', '', ''], ['G', '', '', ''], ['D', '', '', ''], ['Em', '', 'D/F#', '']],
      lyrics: [{ text: 'Hold on hold on to the morning', chords: [] }],
    },
    { id: 'b', name: '', kind: 'bridge', repeat: 1, chords: [['Am', '', ''], ['F', '', ''], ['C', '', ''], ['G', '', '']], lyrics: [{ text: 'And the waltz goes round', chords: [] }] },
    { id: 'o', name: '', kind: 'outro', repeat: 1, chords: [['G', '', '', '', '', ''], ['C', '', '', '', '', '']], lyrics: [] },
  ],
  arrangement: [
    { id: 'a1', section: 'i', energy: 2 },
    { id: 'a2', section: 'v', energy: 2 },
    { id: 'a3', section: 'c', energy: 4 },
    { id: 'a4', section: 'v', energy: 3, tempo: 104 },
    { id: 'a5', section: 'c', energy: 4, repeat: 2 },
    { id: 'a6', section: 'b', energy: 3, ts: '3/4', tempo: 96 },
    { id: 'a7', section: 'c', label: 'last', energy: 5, ts: '4/4', transpose: 2, ramp: { to: 80, bars: 2 } },
    { id: 'a8', section: 'o', energy: 2, ts: '6/8', tempo: 60, hold: true, coda: true },
  ],
};

export const demoSource: ExportSource = {
  title: 'River Lights',
  artist: 'Demo',
  capo: 0,
  bpm: 100,
  timeSig: '4/4',
  feel: 'straight',
  structure: demoStructure,
};
