// About how long a step takes: a plain guess, until this person has finished
// enough of the same kind to go by. The two are never mixed up: every
// estimate says which it is.

import type { PastSession, StepKind } from './types';

export interface Estimate {
  min: number;
  /** guess: nobody measured anything. you: the middle one of the last `n` they finished. */
  from: 'guess' | 'you';
  n: number;
}

/** Minutes for one: a section's words, a part. Setting up is in there. Takes and listening go by the song's length on top. */
const GUESS: Record<StepKind, number> = {
  chords: 10, words: 15, sections: 15, arrange: 15, tracks: 4, practise: 5, take: 5, listen: 3, rough: 5, mix: 20, decide: 3, master: 10, export: 5,
  start: 20, idea: 15, noodle: 15, new: 15,
};
/** Times through the song. A part: once to warm up, two takes. */
const THROUGH: Partial<Record<StepKind, number>> = { take: 3, practise: 2, listen: 1, decide: 1 };
/** Mixing again after one more take. */
const AGAIN = 8;

/** Kinds where "finished" can be told from what's in the song. */
export const COUNTED: StepKind[] = ['chords', 'words', 'sections', 'arrange', 'take', 'mix'];
const ENOUGH = 3;
const LATEST = 8;

const round = (min: number) => (min < 10 ? Math.max(1, Math.round(min)) : Math.round(min / 5) * 5);
const middle = (l: number[]) => {
  const s = [...l].sort((a, b) => a - b);
  const h = s.length >> 1;
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
};

/**
 * Minutes each finished one took, the latest last. Time on the same thing in
 * earlier sessions that didn't finish it counts towards it.
 */
export function finished(history: PastSession[]): Partial<Record<StepKind, number[]>> {
  const out: Partial<Record<StepKind, number[]>> = {};
  const open = new Map<string, number>();
  for (const s of [...history].sort((a, b) => a.started_at.localeCompare(b.started_at)))
    for (const t of s.steps) {
      if (!COUNTED.includes(t.kind) || !t.song_id) continue;
      const k = `${t.song_id}:${t.kind}`;
      const sec = (open.get(k) ?? 0) + t.seconds;
      if (!t.units) {
        open.set(k, sec);
        continue;
      }
      open.delete(k);
      // (Next to no time: it was finished some other way.)
      if (sec >= 60) for (let i = 0; i < t.units; i++) (out[t.kind] ??= []).push(sec / 60 / t.units);
    }
  return out;
}

export function estimator(history: PastSession[]) {
  const past = finished(history);
  return (kind: StepKind, songSeconds: number, again = false): Estimate => {
    const mine = again ? [] : (past[kind] ?? []).slice(-LATEST);
    if (mine.length >= ENOUGH) return { min: round(middle(mine)), from: 'you', n: mine.length };
    return { min: round(again ? AGAIN : GUESS[kind] + ((THROUGH[kind] ?? 0) * songSeconds) / 60), from: 'guess', n: 0 };
  };
}

export const estimateText = (e: Estimate) => `about ${e.min} min`;
export const estimateNote = (e: Estimate) => (e.from === 'you' ? `Going by the last ${e.n} you finished` : 'A rough guess');
