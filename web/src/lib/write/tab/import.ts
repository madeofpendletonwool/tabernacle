// A riff lane from a track of a score alphaTab has read (a Guitar Pro file
// in the library, or anything else it opens): the bars picked, each note
// with its string and fret (tab counts from the highest string, alphaTab
// from the lowest), ties, and the techniques a riff lane keeps.

import type * as AT from '@coderline/alphatab';
import { TPC } from '../arrange/tempo';
import type { Riff, RiffNote, Tech } from '../types';

/** alphaTab's ticks a quarter note. */
const AT_QUARTER = 960;

export interface TrackChoice {
  index: number;
  name: string;
  strings: number;
  bars: number;
  inst: Riff['inst'] | null;
}

/** The tracks a riff can come from (fretted, not drums). */
export function riffTracks(score: AT.model.Score): TrackChoice[] {
  return score.tracks
    .map((t, index) => {
      const st = t.staves[0];
      const strings = st?.tuning.length ?? 0;
      const low = strings ? Math.min(...st.tuning) : 0;
      const inst: Riff['inst'] | null = !st || st.isPercussion || strings < 4 ? null : low < 36 ? (strings <= 6 ? 'bass' : null) : strings <= 7 ? 'guitar' : null;
      return { index, name: t.name || `Track ${index + 1}`, strings, bars: st?.bars.length ?? 0, inst };
    })
    .filter((t) => t.inst !== null);
}

function techs(n: AT.model.Note): { tech?: Tech[]; bend?: number } {
  const t: Tech[] = [];
  if (n.isHammerPullOrigin) t.push(n.hammerPullDestination && n.hammerPullDestination.fret < n.fret ? 'p' : 'h');
  if (n.slideOutType) t.push(n.slideTarget && n.slideTarget.fret < n.fret ? '\\' : '/');
  let bend: number | undefined;
  const pts = n.bendPoints ?? [];
  if (n.hasBend && pts.length >= 2) {
    const first = pts[0].value;
    const last = pts[pts.length - 1].value;
    const top = Math.max(...pts.map((p) => p.value));
    bend = Math.max(1, Math.min(4, Math.round(top / 2)));
    t.push(first > last ? 'r' : 'b');
  }
  if (n.vibrato) t.push('~');
  if (n.isDead) t.push('x');
  if (n.isPalmMute) t.push('pm');
  if (n.harmonicType) t.push('<>');
  return t.length ? { tech: t.slice(0, 6), ...(bend ? { bend } : {}) } : {};
}

/**
 * Bars [from, to) (0-based) of a track as a riff lane, in the first picked
 * bar's time signature (notes past a shorter grid are dropped; at most 64
 * bars). Grace notes are left out.
 */
export function scoreToRiff(score: AT.model.Score, track: number, from: number, to: number, name = ''): Riff {
  const t = score.tracks[track];
  const st = t.staves[0];
  const mb0 = score.masterBars[from];
  const cells = Math.max(1, Math.min(16, mb0.timeSignatureNumerator));
  const den = [2, 4, 8, 16].includes(mb0.timeSignatureDenominator) ? mb0.timeSignatureDenominator : 4;
  const last = Math.min(to, from + 64, st.bars.length);
  const barTicks = cells * TPC;
  const k = (TPC * den) / 4 / AT_QUARTER; // our ticks per alphaTab tick
  const tuning = [...st.tuning].reverse(); // low string first
  const strings = tuning.length;
  const low = Math.min(...tuning);
  const notes: RiffNote[] = [];
  for (let b = from; b < last; b++) {
    const bar = st.bars[b];
    const at = (b - from) * barTicks;
    for (const beat of bar.voices[0]?.beats ?? []) {
      if (beat.isRest || beat.graceType) continue;
      const start = Math.round(beat.playbackStart * k);
      if (start >= barTicks) continue;
      const dur = Math.max(1, Math.min(barTicks - start, Math.round(beat.playbackDuration * k)));
      for (const n of beat.notes) {
        if (n.isPercussion || n.fret < 0) continue;
        const string = strings - n.string + 1;
        if (string < 1 || string > strings) continue;
        const note: RiffNote = { start: at + start, dur, midi: n.realValue, vel: 100, string, fret: Math.min(24, n.fret) };
        if (n.isTieDestination) note.tie = true;
        Object.assign(note, n.isTieDestination ? {} : techs(n));
        notes.push(note);
      }
    }
  }
  return {
    ...(name ? { name: name.replace(/[[\]()]/g, '').slice(0, 40) } : {}),
    inst: low < 36 ? 'bass' : 'guitar',
    tuning,
    capo: Math.max(0, Math.min(12, st.capo || 0)),
    cells,
    den,
    bars: Math.max(1, last - from),
    notes: notes.sort((a, b) => a.start - b.start || (a.string ?? 0) - (b.string ?? 0)).slice(0, 4096),
  };
}
