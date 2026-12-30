// Suggesting a running order for a set. Pure and deterministic (a seeded
// random number generator), tested in setorder.test.ts.
//
// An order's cost adds up, for each pair of neighbouring songs:
//   - a tuning change (heavy: the guitar has to be retuned on stage),
//   - a capo change (medium, a little more per fret moved),
//   - the key jump (by how the keys relate; distant keys cost by their
//     distance on the circle of fifths),
// plus how far each song's energy (its tempo, ranked within the set) is from
// a curve that opens strong, dips in the middle and builds to the end.
//
// The search: greedy (nearest next song, from every possible opener), then
// simulated annealing with swaps and segment reversals over the songs that
// aren't pinned, bounded by an iteration count (deterministic) and a time
// budget (a safety net, ~50 ms). The input order is never made worse.

import { fifthsDistance, keyRelation, type Key } from './keys';
import { sameTuning } from './setbuilder';

export interface OrderItem {
  key: Key | null;
  bpm: number | null;
  tuning: string;
  capo: number;
}

export interface Weights {
  tuning: number;
  capo: number;
  capoPerFret: number;
  key: number;
  energy: number;
}

export const WEIGHTS: Weights = { tuning: 10, capo: 2, capoPerFret: 0.35, key: 1, energy: 4 };

export interface OrderOptions {
  /** Keep the first / last song where it is. */
  pinFirst?: boolean;
  pinLast?: boolean;
  /** Positions (indices in the input) that stay put. */
  pinned?: number[];
  seed?: number;
  /** Annealing steps (default scales with the set's size). */
  iterations?: number;
  /** Stop after this long whatever the step count (default 50 ms). */
  budgetMs?: number;
  weights?: Partial<Weights>;
  /** For tests: a clock. */
  now?: () => number;
}

/** What one key change costs, before the key weight: 0 (same key) up to ~3.4 (opposite side of the circle). */
export function keyCost(a: Key | null, b: Key | null): number {
  const r = keyRelation(a, b);
  switch (r) {
    case 'same':
      return 0;
    case 'relative':
      return 0.2;
    case 'dominant':
      return 0.6;
    case 'parallel':
      return 0.9;
    case 'step':
      return 1;
    case 'unknown':
      return 0.8;
    default:
      return 1 + Math.max(0, fifthsDistance(a!, b!) - 2) * 0.6;
  }
}

/** The energy a song should have at position t (0 = opener, 1 = closer): strong, dip, build. */
export function energyTarget(t: number): number {
  const pts: [number, number][] = [
    [0, 0.8],
    [0.15, 0.72],
    [0.55, 0.38],
    [0.85, 0.85],
    [1, 1],
  ];
  for (let i = 1; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x0, y0] = pts[i - 1];
    if (t <= x1) return y0 + ((t - x0) / (x1 - x0)) * (y1 - y0);
  }
  return 1;
}

/** Each song's energy, 0..1: its tempo's rank in the set (unknown tempo = middle). */
export function energies(items: OrderItem[]): number[] {
  const known = items.map((it, i) => ({ i, bpm: it.bpm })).filter((x) => x.bpm != null) as { i: number; bpm: number }[];
  const out = items.map(() => 0.5);
  if (known.length < 2) return out;
  known.sort((a, b) => a.bpm - b.bpm);
  known.forEach((x, r) => {
    // Equal tempos share a rank.
    let lo = r;
    while (lo > 0 && known[lo - 1].bpm === x.bpm) lo--;
    let hi = r;
    while (hi < known.length - 1 && known[hi + 1].bpm === x.bpm) hi++;
    out[x.i] = (lo + hi) / 2 / (known.length - 1);
  });
  return out;
}

export interface Breakdown {
  tuningChanges: number;
  capoChanges: number;
  capoFrets: number;
  distantKeys: number;
  keyCost: number;
  energyCost: number;
  total: number;
}

function pairCost(a: OrderItem, b: OrderItem, w: Weights): number {
  let c = 0;
  if (!sameTuning(a.tuning, b.tuning)) c += w.tuning;
  if (a.capo !== b.capo) c += w.capo + w.capoPerFret * Math.abs(a.capo - b.capo);
  return c + w.key * keyCost(a.key, b.key);
}

/** The cost of an order (indices into items), part by part. */
export function breakdown(items: OrderItem[], order: number[], weights: Partial<Weights> = {}, energy = energies(items)): Breakdown {
  const w = { ...WEIGHTS, ...weights };
  const b: Breakdown = { tuningChanges: 0, capoChanges: 0, capoFrets: 0, distantKeys: 0, keyCost: 0, energyCost: 0, total: 0 };
  const n = order.length;
  for (let p = 0; p < n; p++) {
    const it = items[order[p]];
    const t = n > 1 ? p / (n - 1) : 0;
    const d = energy[order[p]] - energyTarget(t);
    b.energyCost += w.energy * d * d;
    if (p === 0) continue;
    const prev = items[order[p - 1]];
    if (!sameTuning(prev.tuning, it.tuning)) b.tuningChanges++;
    if (prev.capo !== it.capo) {
      b.capoChanges++;
      b.capoFrets += Math.abs(prev.capo - it.capo);
    }
    if (keyRelation(prev.key, it.key) === 'distant') b.distantKeys++;
    b.keyCost += w.key * keyCost(prev.key, it.key);
  }
  b.total =
    b.tuningChanges * w.tuning + b.capoChanges * w.capo + b.capoFrets * w.capoPerFret + b.keyCost + b.energyCost;
  return b;
}

export function orderCost(items: OrderItem[], order: number[], weights: Partial<Weights> = {}, energy = energies(items)): number {
  const w = { ...WEIGHTS, ...weights };
  const n = order.length;
  let c = 0;
  for (let p = 0; p < n; p++) {
    const d = energy[order[p]] - energyTarget(n > 1 ? p / (n - 1) : 0);
    c += w.energy * d * d;
    if (p > 0) c += pairCost(items[order[p - 1]], items[order[p]], w);
  }
  return c;
}

/** A small seeded random number generator (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function fixedPositions(n: number, o: OrderOptions): Set<number> {
  const fixed = new Set((o.pinned ?? []).filter((p) => p >= 0 && p < n));
  if (o.pinFirst && n) fixed.add(0);
  if (o.pinLast && n) fixed.add(n - 1);
  return fixed;
}

export interface Suggestion {
  order: number[];
  cost: number;
  inputCost: number;
  /** False when nothing better than the input was found. */
  changed: boolean;
  before: Breakdown;
  after: Breakdown;
  iterations: number;
  ms: number;
}

/** Suggest a running order for the set (see the top of this file). */
export function suggestOrder(items: OrderItem[], o: OrderOptions = {}): Suggestion {
  const now = o.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
  const t0 = now();
  const n = items.length;
  const w = { ...WEIGHTS, ...o.weights };
  const energy = energies(items);
  const cost = (ord: number[]) => orderCost(items, ord, w, energy);
  const input = items.map((_, i) => i);
  const inputCost = cost(input);
  const fixed = fixedPositions(n, o);
  const free = input.filter((p) => !fixed.has(p));
  const done = (order: number[], c: number, iterations: number): Suggestion => {
    const changed = c < inputCost - 1e-9 && order.some((v, i) => v !== i);
    const final = changed ? order : input;
    return {
      order: final,
      cost: changed ? c : inputCost,
      inputCost,
      changed,
      before: breakdown(items, input, w, energy),
      after: breakdown(items, final, w, energy),
      iterations,
      ms: now() - t0,
    };
  };
  if (free.length < 2) return done(input, inputCost, 0);

  // Greedy: fill the open positions left to right with the cheapest next
  // song, trying every free song as the first one placed.
  const greedy = (start: number): number[] => {
    const left = new Set(free);
    const ord: number[] = new Array(n);
    for (const p of fixed) ord[p] = p;
    let firstFree = true;
    for (let p = 0; p < n; p++) {
      if (fixed.has(p)) continue;
      let pick = -1;
      if (firstFree) pick = start;
      else {
        let bestC = Infinity;
        const t = n > 1 ? p / (n - 1) : 0;
        for (const i of left) {
          const d = energy[i] - energyTarget(t);
          let c = w.energy * d * d;
          if (p > 0) c += pairCost(items[ord[p - 1]], items[i], w);
          if (p + 1 < n && fixed.has(p + 1)) c += pairCost(items[i], items[p + 1], w);
          if (c < bestC - 1e-12) {
            bestC = c;
            pick = i;
          }
        }
      }
      firstFree = false;
      ord[p] = pick;
      left.delete(pick);
    }
    return ord;
  };
  let best = input.slice();
  let bestCost = inputCost;
  for (const s of free) {
    const g = greedy(s);
    const c = cost(g);
    if (c < bestCost - 1e-12) {
      best = g;
      bestCost = c;
    }
  }

  // Annealing over the free positions.
  const rand = rng(o.seed ?? 1);
  const iterations = o.iterations ?? Math.min(60000, 1500 * n);
  const budget = o.budgetMs ?? 50;
  let cur = best.slice();
  let curCost = bestCost;
  const T0 = 2;
  const T1 = 0.02;
  let it = 0;
  for (; it < iterations; it++) {
    if ((it & 255) === 0 && now() - t0 > budget) break;
    const T = T0 * Math.pow(T1 / T0, it / iterations);
    const a = free[Math.floor(rand() * free.length)];
    const b = free[Math.floor(rand() * free.length)];
    if (a === b) continue;
    const next = cur.slice();
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    let segmentFree = true;
    for (let p = lo; p <= hi && segmentFree; p++) if (fixed.has(p)) segmentFree = false;
    if (segmentFree && rand() < 0.5) {
      for (let i = lo, j = hi; i < j; i++, j--) [next[i], next[j]] = [next[j], next[i]];
    } else {
      [next[a], next[b]] = [next[b], next[a]];
    }
    const c = cost(next);
    if (c <= curCost || rand() < Math.exp((curCost - c) / T)) {
      cur = next;
      curCost = c;
      if (c < bestCost - 1e-12) {
        best = next;
        bestCost = c;
      }
    }
  }
  return done(best, bestCost, it);
}

/**
 * Group the songs by tuning (standard first, or the pinned opener's tuning,
 * then each tuning in the order it first appears), keeping their order within
 * a tuning. Pinned positions stay.
 */
export function groupByTuning(items: OrderItem[], o: Pick<OrderOptions, 'pinFirst' | 'pinLast' | 'pinned'> = {}): number[] {
  const n = items.length;
  const fixed = fixedPositions(n, o);
  const free = items.map((_, i) => i).filter((i) => !fixed.has(i));
  const groups: { tuning: string; songs: number[] }[] = [];
  for (const i of free) {
    let g = groups.find((x) => sameTuning(x.tuning, items[i].tuning));
    if (!g) groups.push((g = { tuning: items[i].tuning, songs: [] }));
    g.songs.push(i);
  }
  // After a pinned opener, its tuning carries on; otherwise standard leads.
  const lead = fixed.has(0) && n ? items[0].tuning : '';
  groups.sort((a, b) => Number(!sameTuning(a.tuning, lead)) - Number(!sameTuning(b.tuning, lead)));
  const flat = groups.flatMap((g) => g.songs);
  const out: number[] = [];
  let k = 0;
  for (let p = 0; p < n; p++) out.push(fixed.has(p) ? p : flat[k++]);
  return out;
}

/** How far each song moved: order[i] came from position order[i]; moves[i] = from − to (positive = up). */
export function moves(order: number[]): number[] {
  return order.map((from, to) => from - to);
}
