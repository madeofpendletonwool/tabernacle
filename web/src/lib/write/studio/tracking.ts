// Tracking a song's parts one after another: which part is next, what a
// press does now, which pass a mark means. Pure; Tracking.svelte shows it
// and studio.svelte.ts records.
//
// What needs a take is the song's facts' business (album/stage.ts), so this,
// the album and "tracked" agree. By section, a part needs one until there's
// something on it there.

import { songFacts } from '../album/facts';
import { sectionLabel, played } from '../content';
import type { DraftStructure } from '../types';
import { type Place, spansOf, trackName } from './place';
import type { Pedal } from './pedals';

export interface Part {
  id: string;
  name: string;
  /** has: a take's heard here. unused: the song doesn't need it. skipped: not now. */
  state: 'has' | 'needs' | 'unused' | 'skipped';
}

/** A part of the song to record over: a time through a section ('' = the whole song). */
export interface Stretch {
  item: string;
  label: string;
  from: number;
  to: number;
}

export function stretches(st: DraftStructure, p: Place): Stretch[] {
  const out: Stretch[] = [{ item: '', label: 'Whole song', from: 0, to: p.map.length }];
  const names = new Map<string, number>();
  const items = played(st).filter((x) => p.items.has(x.item.id));
  const total = new Map<string, number>();
  for (const x of items) total.set(sectionLabel(x.sec), (total.get(sectionLabel(x.sec)) ?? 0) + 1);
  for (const x of items) {
    const label = sectionLabel(x.sec);
    const n = (names.get(label) ?? 0) + 1;
    names.set(label, n);
    out.push({ item: x.item.id, label: total.get(label)! > 1 ? `${label} (${n} of ${total.get(label)})` : label, ...p.items.get(x.item.id)! });
  }
  return out;
}

/** Skipping is for here: another section still asks for the part. */
export const skipKey = (track: string, item: string) => `${track}@${item}`;

export function partsOf(st: DraftStructure, p: Place, at: Stretch, skipped: string[]): Part[] {
  const facts = songFacts(st).tracks;
  const [a, b] = [p.map.secondsAt(at.from), p.map.secondsAt(at.to)];
  return (st.tracks ?? []).map((t, i) => {
    const has = at.item ? spansOf(t, p).some((s) => !s.r.mute && Math.min(b, s.b) - Math.max(a, s.a) > Math.min(1, (b - a) / 4)) : facts[i].regions > 0;
    return { id: t.id, name: trackName(t, i), state: has ? 'has' : facts[i].unused ? 'unused' : skipped.includes(skipKey(t.id, at.item)) ? 'skipped' : 'needs' };
  });
}

/** The next part that needs a take, going round from this one. */
export function nextPart(parts: Part[], from: string | null): Part | null {
  const at = parts.findIndex((p) => p.id === from);
  for (let k = 1; k <= parts.length; k++) {
    const p = parts[(at + k + parts.length) % parts.length];
    if (p.state === 'needs') return p;
  }
  return null;
}

/** By section: the next one something's missing in, going round. */
export function nextStretch(st: DraftStructure, p: Place, all: Stretch[], now: Stretch, skipped: string[]): Stretch | null {
  if (!now.item) return null;
  const list = all.filter((s) => s.item);
  const at = list.findIndex((s) => s.item === now.item);
  for (let k = 1; k < list.length; k++) {
    const s = list[(at + k) % list.length];
    if (partsOf(st, p, s, skipped).some((x) => x.state === 'needs')) return s;
  }
  return null;
}

export type Phase = 'ready' | 'counting' | 'recording' | 'saving' | 'review' | 'done' | 'rescue';
export type Act = 'record' | 'stop' | 'cancel' | 'mark' | 'keep' | 'redo' | 'skip' | 'hear' | 'on' | 'rescue';

/** What a pedal does now. */
export function press(phase: Phase, p: Pedal, more = false): Act | null {
  const go = p === 'go';
  switch (phase) {
    case 'ready':
      return go ? 'record' : 'skip';
    case 'counting':
      return 'cancel';
    case 'recording':
      return go ? 'stop' : 'mark';
    case 'review':
      return go ? 'keep' : 'redo';
    case 'done':
      return go ? (more ? 'on' : 'hear') : null;
    case 'rescue':
      return go ? 'rescue' : null;
    default:
      return null;
  }
}
/** Where one pedal pressed twice means something else than once. (Stopping can't wait to find out.) */
export const waitsForTwo = (phase: Phase) => phase === 'review' || phase === 'ready';

/**
 * The pass a mark means: the one that's just gone round, when the next has
 * only begun (you know it was good once it's over), else the one being played.
 */
export function marked(pass: number, elapsed: number, len: number): number {
  return pass > 0 && elapsed < Math.min(4, len / 4) ? pass - 1 : pass;
}

// ---- where it was left ----

export interface Left {
  track: string | null;
  item: string;
  skipped: string[];
  /** Go round until stopped, or once: null = round for a section, once for the song. */
  round: boolean | null;
  /** Play it back when it stops. */
  back: boolean;
}
const key = (draft: number) => `tbn-tracking-${draft}`;
export const LEFT: Left = { track: null, item: '', skipped: [], round: null, back: true };
export function loadLeft(draft: number): Left {
  try {
    return { ...LEFT, ...JSON.parse(localStorage.getItem(key(draft)) ?? '{}') };
  } catch {
    return { ...LEFT };
  }
}
export function saveLeft(draft: number, l: Left) {
  try {
    localStorage.setItem(key(draft), JSON.stringify(l));
  } catch {}
}
