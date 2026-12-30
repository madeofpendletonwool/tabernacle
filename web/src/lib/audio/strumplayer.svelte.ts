// Loops a strumming pattern through the audio engine: strokes are scheduled
// a little ahead on the audio clock (so timers that run late don't make the
// rhythm stumble), and `strumPlayer.index` follows the stroke being heard,
// for the moving highlight. One pattern plays at a time, app-wide.

import { diagramsReady, loadDiagrams, type Instrument } from '../chorddb';
import { prefs } from '../settings.svelte';
import { getVoicing } from '../voicings.svelte';
import { beatStarts, slotAt, slotsBetween, slotSeconds, slotsPerBar, strokeSound, type StrumPattern, type TimeSig } from '../strum';
import { audioTime, clickAt, stopStrings, strumAt, unlockAudio } from './engine';
import { chordMidi } from './voicing';

export const strumPlayer = $state({
  /** Which pattern is playing (the caller's key), or '' when stopped. */
  key: '',
  /** The stroke being heard, or -1. */
  index: -1,
});

export interface StrumRun {
  key: string;
  pattern: StrumPattern;
  ts: TimeSig;
  bpm: number;
  instrument: Instrument;
  /** The chord to strum, read at every stroke so it can change mid-loop. */
  chord: () => string | null;
  /** Shapes are played under this capo (guitar). */
  capo: number;
  /** Tick on each beat, brighter on the bar's first. */
  click?: boolean;
}

const LOOKAHEAD = 0.15; // seconds scheduled ahead
const TICK_MS = 25;

let timer: ReturnType<typeof setInterval> | null = null;
let frame = 0;
let run: StrumRun | null = null;
let start = 0;
let slot = 0;
let scheduledTo = 0;
let notesCache = { key: '', notes: [] as number[] };

function notesFor(r: StrumRun): number[] {
  const name = r.chord();
  if (!name) return [];
  const key = `${r.instrument}|${name}|${r.capo}|${getVoicing(r.instrument, name)}`;
  if (notesCache.key !== key) {
    notesCache = { key, notes: chordMidi(name, r.instrument, { capo: r.capo, voicing: getVoicing(r.instrument, name) }).notes };
  }
  return notesCache.notes;
}

function schedule() {
  const now = audioTime();
  if (!run || now === null) return;
  const r = run;
  const len = r.pattern.beats.length;
  const perBar = slotsPerBar(r.pattern, r.ts);
  const starts = beatStarts(r.pattern, r.ts);
  for (const { k, t } of slotsBetween(start, slot, scheduledTo, now + LOOKAHEAD)) {
    const i = k % len;
    const b = r.pattern.beats[i];
    if (r.click && starts[i]) clickAt(t, i % perBar === 0, prefs.volume);
    const s = strokeSound(b);
    if (s.stop) stopStrings(t);
    if (s.silent) continue;
    if (r.instrument === 'bass') {
      // A bass doesn't strum: the root on each beat the pattern plays, the octave never doubled.
      if (!starts[i]) continue;
      const root = notesFor(r)[0];
      if (root !== undefined)
        strumAt([root], t, { timbre: 'bass', volume: prefs.volume, reverse: false, level: i % perBar === 0 ? 1.1 : 0.9, muted: s.muted, palm: s.palm });
      continue;
    }
    strumAt(notesFor(r), t, { timbre: r.instrument, volume: prefs.volume, reverse: s.reverse, level: s.level, muted: s.muted, palm: s.palm });
  }
  scheduledTo = now + LOOKAHEAD;
}

function follow() {
  const now = audioTime();
  if (run && now !== null) {
    const i = slotAt(now, start, slot, run.pattern.beats.length);
    if (i !== strumPlayer.index) strumPlayer.index = i;
  }
  frame = requestAnimationFrame(follow);
}

function onHidden() {
  if (document.visibilityState === 'hidden') stopStrum();
}

/**
 * Start looping a pattern. Call from a tap/click handler (it starts the
 * audio). Starting another pattern stops the one playing.
 */
export function playStrum(r: StrumRun): boolean {
  stopStrum();
  const c = unlockAudio();
  if (!c || !r.pattern.beats.length) return false;
  run = r;
  strumPlayer.key = r.key;
  strumPlayer.index = -1;
  slot = slotSeconds(r.pattern, r.ts, r.bpm);
  const begin = () => {
    if (run !== r) return;
    start = (audioTime() ?? 0) + 0.08;
    scheduledTo = start;
    schedule();
    timer = setInterval(schedule, TICK_MS);
    frame = requestAnimationFrame(follow);
  };
  document.addEventListener('visibilitychange', onHidden);
  if (diagramsReady(r.instrument)) begin();
  else loadDiagrams(r.instrument).then(begin, begin);
  return true;
}

export function stopStrum(): void {
  if (timer) clearInterval(timer);
  cancelAnimationFrame(frame);
  timer = null;
  if (run) stopStrings();
  run = null;
  strumPlayer.key = '';
  strumPlayer.index = -1;
  document.removeEventListener('visibilitychange', onHidden);
}

/** Stop only if `key` is what's playing (a component going away). */
export function stopStrumIf(key: string): void {
  if (strumPlayer.key === key) stopStrum();
}
