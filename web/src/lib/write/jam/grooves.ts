// Drum grooves and hand percussion, a bar at a time, as hits on the tick
// grid (TPC ticks per cell; a cell is the time signature's beat). Each
// groove works in any time signature: the rule ("kick on one, snare on the
// backbeats, hats in eighths") is applied to the bar's beats, so 5/4, 7/8
// and 12/8 get something sensible too.

import type { TimeSig } from '../../strum';

export type DrumInst =
  'kick' | 'snare' | 'rim' | 'hat' | 'hatOpen' | 'ride' | 'crash' | 'tomHi' | 'tomMid' | 'tomLo' | 'shaker' | 'tambourine' | 'clap' | 'cowbell';

export const DRUM_INSTS: DrumInst[] = [
  'kick',
  'snare',
  'rim',
  'hat',
  'hatOpen',
  'ride',
  'crash',
  'tomHi',
  'tomMid',
  'tomLo',
  'shaker',
  'tambourine',
  'clap',
  'cowbell',
];

export interface DrumHit {
  tick: number;
  inst: DrumInst;
  vel: number;
}

const TPC = 12; // = plan.ts TPC (not imported: plan imports this file)

const compound = (ts: TimeSig) => ts.den === 8 && ts.num % 3 === 0 && ts.num > 3;

/**
 * The bar's pulse: where its counted beats start, in cells. 4/4: every
 * cell; 6/8 and 12/8: every third; 7/8: 2+2+3; 5/8: 2+3; 3/4: every cell.
 */
export function beatCells(cells: number, ts: TimeSig): number[] {
  if (compound(ts)) return range(0, cells, 3);
  if (ts.den === 8 && cells > 3) {
    // Odd eighths: groups of two, the last a three.
    const out: number[] = [];
    let k = 0;
    while (k < cells) {
      out.push(k);
      k += cells - k === 3 ? 3 : 2;
    }
    return out;
  }
  return range(0, cells, 1);
}

const range = (from: number, to: number, step: number) => {
  const out: number[] = [];
  for (let k = from; k < to; k += step) out.push(k);
  return out;
};

/** The backbeats: every other counted beat after the first (2 and 4 in 4/4; 2 and 3 in 3/4). */
function backbeats(beats: number[], ts: TimeSig): number[] {
  if (beats.length === 3 && ts.den !== 8) return [beats[1], beats[2]];
  if (beats.length === 1) return [];
  return beats.filter((_, j) => j % 2 === 1);
}

export type FillKind = 'auto' | 'snare' | 'toms' | 'build' | 'kick' | 'none';

export interface DrumOptions {
  /** End the bar with a fill (the section's last bar): true = down the toms, or a kind. */
  fill?: boolean | FillKind | null;
  /** Start it with a crash (a new section). */
  crash?: boolean;
  /** How busy: 1 (sparse) … 3 (as the groove goes) … 5 (full). */
  density?: number;
}

/** A bar of a groove. */
export function drumBar(id: string, cells: number, ts: TimeSig, o: DrumOptions = {}): DrumHit[] {
  const beats = beatCells(cells, ts);
  const back = backbeats(beats, ts);
  const hits: DrumHit[] = [];
  const hit = (cell: number, off: number, inst: DrumInst, vel: number) => hits.push({ tick: cell * TPC + off, inst, vel });
  const eighths = (inst: DrumInst, vel: number, accent = vel) => {
    for (let k = 0; k < cells; k++) {
      if (compound(ts) || ts.den === 8) hit(k, 0, inst, beats.includes(k) ? accent : vel);
      else {
        hit(k, 0, inst, accent);
        hit(k, 6, inst, vel);
      }
    }
  };
  const c = compound(ts);
  switch (id) {
    case 'off':
      return [];
    case 'halftime': {
      // Snare on the middle of the bar, kick on one (and a pickup).
      hit(0, 0, 'kick', 0.95);
      const mid = beats[Math.floor(beats.length / 2)] ?? 0;
      if (mid > 0) hit(mid, 0, 'snare', 0.9);
      if (cells >= 4 && !c) hit(cells - 1, 6, 'kick', 0.6);
      eighths('hat', 0.4, 0.6);
      break;
    }
    case 'four':
      for (const b of beats) hit(b, 0, 'kick', 0.95);
      for (const b of back) hit(b, 0, 'clap', 0.7);
      for (const b of beats) {
        if (c) hit(b + 1, 6, 'hatOpen', 0.5);
        else hit(b, 6, 'hatOpen', 0.55);
      }
      if (!c) for (const b of beats) hit(b, 0, 'hat', 0.35);
      break;
    case 'shuffle':
      if (c) return drumBar('six8', cells, ts, o);
      hit(0, 0, 'kick', 0.95);
      if (beats.length >= 3) hit(beats[2], 0, 'kick', 0.8);
      for (const b of back) hit(b, 0, 'snare', 0.85);
      // Triplet "1 – a": on the beat and two-thirds through.
      for (let k = 0; k < cells; k++) {
        hit(k, 0, 'ride', 0.6);
        hit(k, 8, 'ride', 0.4);
      }
      break;
    case 'ballad':
      hit(0, 0, 'kick', 0.85);
      if (beats.length >= 4 && !c) hit(beats[2], 6, 'kick', 0.55);
      for (const b of back) hit(b, 0, 'rim', 0.6);
      eighths('hat', 0.28, 0.42);
      break;
    case 'sidestick':
      hit(0, 0, 'kick', 0.7);
      if (beats.length >= 3) hit(beats[2], 0, 'kick', 0.55);
      for (const b of back) hit(b, 0, 'rim', 0.55);
      for (let k = 0; k < cells; k++) hit(k, 0, 'hat', beats.includes(k) ? 0.35 : 0.25);
      break;
    case 'tom':
      for (const b of beats) hit(b, 0, 'tomLo', b === 0 ? 0.85 : 0.65);
      for (let k = 0; k < cells; k++) if (!c) hit(k, 6, 'tomLo', 0.35);
      hit(0, 0, 'kick', 0.8);
      break;
    case 'waltz':
      if (!c && cells % 3 === 0) {
        // Oom-pah-pah: kick on one, light snare on two and three.
        for (let k = 0; k < cells; k += 3) {
          hit(k, 0, 'kick', 0.9);
          hit(k + 1, 0, 'snare', 0.45);
          hit(k + 2, 0, 'snare', 0.45);
        }
        for (let k = 0; k < cells; k++) hit(k, 0, 'hat', 0.35);
        break;
      }
      return drumBar(c ? 'six8' : 'rock', cells, ts, o);
    case 'six8':
      if (!c) {
        // Played as a triplet feel over simple time.
        hit(0, 0, 'kick', 0.9);
        for (const b of back) hit(b, 0, 'snare', 0.8);
        for (let k = 0; k < cells; k++) for (const t of [0, 4, 8]) hit(k, t, 'hat', t === 0 ? 0.5 : 0.3);
        break;
      }
      // 6/8: kick on one, snare on four, hats every eighth; kick pickup on six.
      for (const [j, b] of beats.entries()) {
        hit(b, 0, j % 2 === 0 ? 'kick' : 'snare', j % 2 === 0 ? 0.9 : 0.8);
        if (j % 2 === 1) hit(b + 2, 0, 'kick', 0.5);
      }
      for (let k = 0; k < cells; k++) hit(k, 0, 'hat', beats.includes(k) ? 0.5 : 0.3);
      break;
    default: {
      // Rock 8ths: kick on one and three (and the "and" of three), snare on the backbeats.
      hit(0, 0, 'kick', 0.95);
      if (c) {
        for (const [j, b] of beats.entries()) if (j % 2 === 1) hit(b, 0, 'snare', 0.85);
        for (const [j, b] of beats.entries()) if (j > 0 && j % 2 === 0) hit(b, 0, 'kick', 0.8);
      } else {
        for (const b of back) hit(b, 0, 'snare', 0.9);
        if (beats.length >= 4) {
          hit(beats[2], 0, 'kick', 0.85);
          hit(beats[2], 6, 'kick', 0.6);
        } else if (beats.length === 2) hit(beats[1], 6, 'kick', 0.6);
      }
      eighths('hat', 0.38, 0.6);
    }
  }
  const d = Math.max(1, Math.min(5, o.density ?? 3));
  if (d !== 3) applyDensity(hits, d, cells, ts, beats);
  const fill = o.fill === true ? 'auto' : o.fill || 'none';
  if (fill !== 'none') addFill(hits, cells, ts, beats, fill);
  if (o.crash) {
    hits.push({ tick: 0, inst: 'crash', vel: 0.75 });
    // The crash takes the place of the hats on one.
    for (let i = hits.length - 1; i >= 0; i--) if (hits[i].tick === 0 && (hits[i].inst === 'hat' || hits[i].inst === 'ride')) hits.splice(i, 1);
    if (!hits.some((h) => h.tick === 0 && h.inst === 'kick')) hits.push({ tick: 0, inst: 'kick', vel: 0.9 });
  }
  return hits.sort((a, b) => a.tick - b.tick || DRUM_INSTS.indexOf(a.inst) - DRUM_INSTS.indexOf(b.inst));
}

const CYMBALS: DrumInst[] = ['hat', 'hatOpen', 'ride'];

/**
 * Thins a groove out or fills it in. 2: cymbals on the beat only, no
 * pickup kicks; 1: also softer, and only the downbeat's kick. 4: a kick
 * pickup into the next bar and an open hat on the last off-beat; 5: also
 * sixteenth hats (simple time) and a kick on the "and" of two.
 */
function applyDensity(hits: DrumHit[], d: number, cells: number, ts: TimeSig, beats: number[]) {
  const c = compound(ts) || ts.den === 8;
  const onBeat = (t: number) => t % TPC === 0 && beats.includes(t / TPC);
  if (d <= 2) {
    for (let i = hits.length - 1; i >= 0; i--) {
      const h = hits[i];
      if (CYMBALS.includes(h.inst) && !onBeat(h.tick)) hits.splice(i, 1);
      else if (h.inst === 'kick' && h.tick !== 0 && (d === 1 || h.vel < 0.7 || !onBeat(h.tick))) hits.splice(i, 1);
    }
    if (d === 1) for (const h of hits) h.vel *= h.inst === 'kick' ? 0.85 : 0.7;
    return;
  }
  const has = (tick: number, inst: DrumInst) => hits.some((h) => h.tick === tick && h.inst === inst);
  const last = (cells - 1) * TPC + (c ? 0 : 6);
  if (!has(last, 'kick')) hits.push({ tick: last, inst: 'kick', vel: 0.6 });
  if (!c) {
    for (let i = hits.length - 1; i >= 0; i--) if (hits[i].tick === last && hits[i].inst === 'hat') hits.splice(i, 1);
    if (hits.some((h) => h.inst === 'hat') && !has(last, 'hatOpen')) hits.push({ tick: last, inst: 'hatOpen', vel: 0.5 });
  }
  if (d >= 5) {
    if (!c && cells >= 2 && !has(TPC + 6, 'kick')) hits.push({ tick: TPC + 6, inst: 'kick', vel: 0.65 });
    if (!c && hits.some((h) => h.inst === 'hat'))
      for (let k = 0; k < cells; k++) for (const off of [3, 9]) if (!has(k * TPC + off, 'hat')) hits.push({ tick: k * TPC + off, inst: 'hat', vel: 0.22 });
    for (const h of hits) if (h.inst === 'snare') h.vel = Math.min(1, h.vel * 1.08);
  }
}

/**
 * A fill at the end of the bar, getting louder. auto: sixteenths from the
 * snare down the toms over the last beat or two (triplets in compound
 * time); snare: the same on the snare; toms: high to low toms only; build:
 * the whole bar, eighths then sixteenths on the snare; kick: a kick and
 * snare pickup on the last beat.
 */
function addFill(hits: DrumHit[], cells: number, ts: TimeSig, beats: number[], kind: FillKind = 'auto') {
  const c = compound(ts);
  const fromCell = kind === 'build' ? 0 : kind === 'kick' ? cells - 1 : c ? beats[beats.length - 1] : cells >= 4 ? cells - 2 : cells - 1;
  const from = fromCell * TPC;
  for (let i = hits.length - 1; i >= 0; i--) if (hits[i].tick >= from && hits[i].inst !== 'kick') hits.splice(i, 1);
  const step = c || ts.den === 8 ? TPC / 2 : TPC / 4;
  const end = cells * TPC;
  if (kind === 'kick') {
    hits.push({ tick: from, inst: 'kick', vel: 0.85 }, { tick: from + TPC / 2, inst: 'snare', vel: 0.8 }, { tick: from + (TPC * 3) / 4, inst: 'snare', vel: 0.9 });
    return;
  }
  if (kind === 'build') {
    const half = Math.floor(end / 2 / step) * step;
    for (let t = 0; t < end; t += t < half ? step * 2 : step) hits.push({ tick: t, inst: 'snare', vel: 0.4 + (0.55 * t) / end });
    return;
  }
  const n = Math.round((end - from) / step);
  const order: DrumInst[] =
    kind === 'snare'
      ? ['snare']
      : kind === 'toms'
        ? ['tomHi', 'tomHi', 'tomMid', 'tomMid', 'tomLo', 'tomLo']
        : ['snare', 'snare', 'tomHi', 'tomHi', 'tomMid', 'tomMid', 'tomLo', 'tomLo'];
  for (let j = 0; j < n; j++) {
    const inst = order[Math.min(order.length - 1, Math.floor((j * order.length) / n))];
    hits.push({
      tick: from + j * step,
      inst,
      vel: 0.55 + (0.4 * j) / Math.max(1, n - 1),
    });
  }
}

/** A bar of hand percussion. */
export function percBar(id: string, cells: number, ts: TimeSig): DrumHit[] {
  const beats = beatCells(cells, ts);
  const back = backbeats(beats, ts);
  const c = compound(ts) || ts.den === 8;
  const hits: DrumHit[] = [];
  const hit = (tick: number, inst: DrumInst, vel: number) => hits.push({ tick, inst, vel });
  const shaker = (vel: number) => {
    // Sixteenths, the off-beat eighth pushed: "ch-k-CH-k".
    if (c) {
      for (let k = 0; k < cells; k++) {
        hit(k * TPC, 'shaker', (beats.includes(k) ? 0.75 : 0.5) * vel);
        hit(k * TPC + 6, 'shaker', 0.3 * vel);
      }
      return;
    }
    const lv = [0.55, 0.3, 0.85, 0.3];
    for (let k = 0; k < cells; k++) for (let j = 0; j < 4; j++) hit(k * TPC + j * 3, 'shaker', lv[j] * vel);
  };
  switch (id) {
    case 'off':
      return [];
    case 'tambourine':
      for (const b of back) hit(b * TPC, 'tambourine', 0.85);
      for (let k = 0; k < cells; k++) if (!c) hit(k * TPC + 6, 'tambourine', 0.35);
      break;
    case 'shakertamb':
      shaker(0.8);
      for (const b of back) hit(b * TPC, 'tambourine', 0.8);
      break;
    case 'clap':
      for (const b of back) hit(b * TPC, 'clap', 0.85);
      break;
    case 'cowbell':
      for (const b of beats) hit(b * TPC, 'cowbell', b === 0 ? 0.8 : 0.6);
      break;
    default:
      shaker(1);
  }
  return hits.sort((a, b) => a.tick - b.tick);
}
