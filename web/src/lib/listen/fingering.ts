// Where to play each note: string and fret, for a whole riff at once. Notes
// that start together are one event (a chord or a double stop). Each event
// gets its playable fingerings (one string per note, a fretting hand that
// spans at most five frets), each with a cost of its own (stretch, height
// up the neck, open strings are cheap in open position, a chord shape from
// the library is cheaper still) and a cost to get there from the event
// before (how far the hand moves, less when there's time to move). The
// cheapest path through all the events wins (dynamic programming).
//
// Strings are numbered as tab and alphaTex do: 1 is the highest-pitched.

import type { RiffNote } from '../write/types';

export interface Fretboard {
  /** Open strings, lowest first (MIDI). */
  tuning: number[];
  capo: number;
  maxFret: number;
}

export interface Position {
  string: number;
  fret: number;
}

export const GUITAR_STANDARD = [40, 45, 50, 55, 59, 64];
export const BASS_STANDARD = [28, 33, 38, 43];

/** Every place a pitch can be played (frets counted from the capo). */
export function positionsFor(midi: number, fb: Fretboard): Position[] {
  const out: Position[] = [];
  const n = fb.tuning.length;
  for (let i = 0; i < n; i++) {
    const fret = midi - fb.tuning[i] - fb.capo;
    if (fret >= 0 && fret <= fb.maxFret) out.push({ string: n - i, fret });
  }
  return out;
}

/** The pitch at a string and fret. */
export const pitchAt = (fb: Fretboard, string: number, fret: number) => fb.tuning[fb.tuning.length - string] + fb.capo + fret;

/** Moves notes outside the instrument's range by octaves until they fit. */
export function fitRange(notes: RiffNote[], fb: Fretboard): RiffNote[] {
  const lo = fb.tuning[0] + fb.capo;
  const hi = fb.tuning[fb.tuning.length - 1] + fb.capo + fb.maxFret;
  return notes.map((n) => {
    let m = n.midi;
    while (m < lo) m += 12;
    while (m > hi) m -= 12;
    return m === n.midi ? n : { ...n, midi: m };
  });
}

interface Cand {
  pos: Position[];
  /** Where the hand sits (the index finger's fret: it covers four frets from there), or -1 with only open strings. */
  anchor: number;
  cost: number;
}

export interface FingerOptions {
  /** The chord sounding at a tick (for library shapes). */
  chordAt?: (tick: number) => string | null;
  /** A chord's library shapes: frets per string, lowest string first (-1 muted, 0 open), plus its base fret. */
  shapes?: (chord: string) => { frets: number[]; baseFret: number }[];
  /** Ticks in a beat (for how much time there is to move). */
  beatTicks?: number;
  /** Notes starting this close (ticks) are one event (a strum). */
  together?: number;
}

const MAX_SPAN = 5;
const MAX_CANDS = 96;
/** Frets the hand covers without moving (index to little finger). */
const REACH = 3;

function candidatesFor(pitches: number[], fb: Fretboard, shapeSets: Set<string>[]): Cand[] {
  const options = pitches.map((p) => positionsFor(p, fb));
  const out: Cand[] = [];
  const used = new Set<number>();
  const cur: Position[] = [];
  const n = fb.tuning.length;
  const walk = (i: number) => {
    if (out.length > 4000) return;
    if (i === pitches.length) {
      out.push(...score(cur.slice()));
      return;
    }
    for (const p of options[i]) {
      if (used.has(p.string)) continue;
      // Higher pitches on higher strings (as hands play chords).
      if (cur.length && n - p.string < n - cur[cur.length - 1].string) continue;
      const fretted = [...cur, p].filter((x) => x.fret > 0).map((x) => x.fret);
      if (fretted.length && Math.max(...fretted) - Math.min(...fretted) > MAX_SPAN - 1) continue;
      used.add(p.string);
      cur.push(p);
      walk(i + 1);
      cur.pop();
      used.delete(p.string);
    }
  };
  // One fingering, with each place the hand could be to play it.
  const score = (pos: Position[]): Cand[] => {
    const fretted = pos.filter((x) => x.fret > 0).map((x) => x.fret);
    const lo = fretted.length ? Math.min(...fretted) : -1;
    const hi = fretted.length ? Math.max(...fretted) : -1;
    const span = fretted.length ? hi - lo : 0;
    let cost = 0;
    if (span > REACH) cost += (span - REACH) * 1.6;
    const opens = pos.length - fretted.length;
    if (lo < 0 || lo <= 4) cost -= 0.35 * opens;
    else cost += 0.15 * opens;
    // More than four fretted notes needs a barre (several at the lowest fret).
    if (fretted.length > 4 && fretted.filter((f) => f === lo).length < 2) cost += 3;
    // Single notes: middle strings are a touch easier than the extremes.
    if (pos.length === 1) cost += 0.02 * Math.abs(pos[0].string - (n + 1) / 2);
    if (pos.length > 1) {
      const key = pos.map((x) => `${x.string}:${x.fret}`).sort().join(',');
      if (shapeSets.some((s) => s.has(key))) cost -= 1.5;
    }
    if (lo < 0) return [{ pos, anchor: -1, cost }];
    const out: Cand[] = [];
    for (let p = Math.max(1, Math.min(lo, hi - REACH)); p <= lo; p++) out.push({ pos, anchor: p, cost: cost + 0.07 * p });
    return out;
  };
  walk(0);
  return out.sort((a, b) => a.cost - b.cost).slice(0, MAX_CANDS);
}

function moveCost(from: number, to: number, gapBeats: number): number {
  if (from < 0 || to < 0) return 0;
  const d = Math.abs(to - from);
  if (d === 0) return 0;
  const hurry = gapBeats >= 1 ? 0.5 : 1;
  // Any move costs (a shift), more the further it goes.
  return hurry * (0.4 + 0.45 * d + (d > 4 ? 1 : 0));
}

/**
 * The riff with a string and fret on every note it can place. Notes with
 * no place on the instrument (out of range, or more notes at once than
 * strings: the quietest go) keep no position.
 */
export function fingerRiff(notes: RiffNote[], fb: Fretboard, o: FingerOptions = {}): RiffNote[] {
  const beat = o.beatTicks ?? 12;
  const together = o.together ?? 2;
  const sorted = notes.map((n, i) => ({ n, i })).sort((a, b) => a.n.start - b.n.start || a.n.midi - b.n.midi);
  // Events: notes starting together.
  const events: { idx: number[]; start: number }[] = [];
  for (const x of sorted) {
    const last = events[events.length - 1];
    if (last && x.n.start - last.start <= together) last.idx.push(x.i);
    else events.push({ idx: [x.i], start: x.n.start });
  }
  const out: RiffNote[] = notes.map((n) => {
    const c = { ...n };
    delete c.string;
    delete c.fret;
    return c;
  });
  const strings = fb.tuning.length;
  const evCands: { cands: Cand[]; idx: number[] }[] = [];
  for (const ev of events) {
    // One note per pitch, at most one per string: the loudest win.
    let idx = [...new Map(ev.idx.map((i) => [notes[i].midi, i])).values()];
    idx = idx.filter((i) => positionsFor(notes[i].midi, fb).length);
    if (idx.length > strings) idx = idx.sort((a, b) => notes[b].vel - notes[a].vel).slice(0, strings);
    idx.sort((a, b) => notes[a].midi - notes[b].midi);
    if (!idx.length) continue;
    const pitches = idx.map((i) => notes[i].midi);
    const shapeSets: Set<string>[] = [];
    const chord = o.chordAt?.(ev.start);
    if (chord && o.shapes && idx.length > 1) {
      for (const sh of o.shapes(chord)) {
        const set = new Set<string>();
        sh.frets.forEach((f, k) => {
          if (f < 0) return;
          const fret = f === 0 ? 0 : f + sh.baseFret - 1;
          set.add(`${strings - k}:${fret}`);
        });
        // Every subset of the shape counts: a strum may miss strings.
        const subsets = new Set<string>();
        const all = [...set];
        for (let mask = 1; mask < 1 << all.length; mask++) {
          const part = all.filter((_, b) => mask & (1 << b));
          if (part.length >= 2) subsets.add(part.sort().join(','));
        }
        shapeSets.push(subsets);
      }
    }
    let cands = candidatesFor(pitches, fb, shapeSets);
    // Too many notes for one hand: drop the quietest until it fits.
    while (!cands.length && idx.length > 1) {
      const q = idx.reduce((m, i) => (notes[i].vel < notes[m].vel ? i : m), idx[0]);
      idx = idx.filter((i) => i !== q);
      cands = candidatesFor(
        idx.map((i) => notes[i].midi),
        fb,
        shapeSets,
      );
    }
    if (cands.length) evCands.push({ cands, idx });
  }
  if (!evCands.length) return out;
  // Dynamic programming; an open-only fingering keeps the hand where it was (the anchor carries along the path).
  const E = evCands.length;
  const cost: Float64Array[] = [];
  const anchor: Int16Array[] = [];
  const back: Int16Array[] = [];
  const first = evCands[0].cands;
  cost.push(Float64Array.from(first.map((c) => c.cost)));
  anchor.push(Int16Array.from(first.map((c) => c.anchor)));
  back.push(new Int16Array(first.length).fill(-1));
  for (let e = 1; e < E; e++) {
    const cs = evCands[e].cands;
    const prev = evCands[e - 1].cands;
    const gap = (notes[evCands[e].idx[0]].start - notes[evCands[e - 1].idx[0]].start) / beat;
    const c = new Float64Array(cs.length);
    const a = new Int16Array(cs.length);
    const bk = new Int16Array(cs.length);
    for (let j = 0; j < cs.length; j++) {
      let best = Infinity;
      let arg = 0;
      for (let i = 0; i < prev.length; i++) {
        const v = cost[e - 1][i] + moveCost(anchor[e - 1][i], cs[j].anchor, gap);
        if (v < best) {
          best = v;
          arg = i;
        }
      }
      c[j] = best + cs[j].cost;
      bk[j] = arg;
      a[j] = cs[j].anchor >= 0 ? cs[j].anchor : anchor[e - 1][arg];
    }
    cost.push(c);
    anchor.push(a);
    back.push(bk);
  }
  let j = 0;
  for (let k = 1; k < cost[E - 1].length; k++) if (cost[E - 1][k] < cost[E - 1][j]) j = k;
  for (let e = E - 1; e >= 0; e--) {
    const cand = evCands[e].cands[j];
    evCands[e].idx.forEach((ni, k) => {
      out[ni].string = cand.pos[k].string;
      out[ni].fret = cand.pos[k].fret;
    });
    j = back[e][j];
  }
  return out;
}

/** The other places one note could be played (for "move this note"), nearest the current fret first. */
export function alternatives(n: RiffNote, fb: Fretboard): Position[] {
  const here = n.fret ?? 0;
  return positionsFor(n.midi, fb).sort((a, b) => Math.abs(a.fret - here) - Math.abs(b.fret - here));
}
