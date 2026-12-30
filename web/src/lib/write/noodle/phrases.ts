// Finds what was played, and played again, in a noodling session: pure
// signal processing over features.ts, no guessing at what's good.
//
// 1. Phrases: playing between pauses. A pause is quiet, or no new note for
//    clearly longer than the playing around it left between notes (a last
//    chord can ring for seconds).
// 2. Loops: a phrase that goes round is one idea played several times. Its
//    unit is one time round.
// 3. The same again: one phrase's unit is looked for inside another by
//    lining the two up (dynamic time warping, so a little faster or slower,
//    or uneven, is fine). What's compared is how the notes *change*: in one
//    key every phrase shares most of its notes, so each phrase's average is
//    taken away first.
// 4. Groups: phrases that match go together; how often the idea was played
//    is the loops added up.

import { estimateTempo, prepareEnvelope } from '../../listen/tempo';
import { DIM, type Features, FPS, STEP } from './features';

const CFPS = FPS / STEP;

export interface Phrase {
  /** Seconds in the session; `b` is where its last note has rung out. */
  a: number;
  b: number;
  /** The last new note. */
  last: number;
  onsets: number;
  /** Times round without stopping, and seconds each (loops: 2 and up). */
  times: number;
  period: number;
}

export interface FoundIdea {
  phrases: Phrase[];
  /** How often it was played, loops counted. */
  times: number;
  /** The one to listen to first (index in phrases). */
  best: number;
  /** Only where it's clear: null means it isn't. */
  key: string | null;
  bpm: number | null;
}

export interface Found {
  /** Repeated ones first, the most played on top; then the rest as they came. */
  ideas: FoundIdea[];
  /** Bits too short to be listed. */
  short: number;
}

const quantile = (x: ArrayLike<number>, q: number) => {
  const s = Float32Array.from(x).sort();
  return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : 0;
};
const median = (l: number[]) => quantile(l, 0.5);

/** The level under which nothing's being played: above the room, well under the playing. */
export function quietLevel(rms: ArrayLike<number>): number {
  const loud = quantile(rms, 0.95);
  // All at one level: the room (or a hum), not playing.
  if (loud < quantile(rms, 0.05) * 1.6) return Infinity;
  return Math.max(loud * 0.025, Math.min(quantile(rms, 0.05) * 2.5, loud * 0.12), 1e-4);
}

export function onsetsOf(f: Features, quiet = quietLevel(f.rms)): number[] {
  const env = prepareEnvelope(f.flux, FPS);
  const peaks: { i: number; v: number }[] = [];
  for (let i = 1; i < env.length - 1; i++) {
    if (env[i] <= 0 || env[i] < env[i - 1] || env[i] <= env[i + 1]) continue;
    const loud = Math.max(f.rms[i], f.rms[i + 1] ?? 0, f.rms[i + 2] ?? 0);
    if (loud < quiet) continue;
    const p = peaks[peaks.length - 1];
    if (p && i - p.i < FPS * 0.07) {
      if (env[i] > p.v) peaks[peaks.length - 1] = { i, v: env[i] };
    } else peaks.push({ i, v: env[i] });
  }
  const min = quantile(
    peaks.map((p) => p.v),
    0.85,
  ) * 0.3;
  return peaks.filter((p) => p.v >= min).map((p) => p.i);
}

/** Quiet for this long is a pause; so is no new note for this long, or this many times what's usual here. */
const PAUSE = 1.1;
const NO_NOTE = 1.9;
const NO_NOTE_TIMES = 2.6;
/** Shorter, or with fewer notes, isn't a phrase. */
const MIN_SEC = 1.5;
const MIN_NOTES = 4;

export function splitPhrases(f: Features): { phrases: Phrase[]; short: number } {
  const quiet = quietLevel(f.rms);
  const on = onsetsOf(f, quiet);
  const runs: number[][] = [];
  for (const i of on) {
    const run = runs[runs.length - 1];
    if (run) {
      const prev = run[run.length - 1];
      const gap = (i - prev) / FPS;
      const near = run.slice(-9);
      const usual = near.length > 2 ? median(near.slice(1).map((x, k) => (x - near[k]) / FPS)) : 0;
      let still = 0;
      for (let k = prev; k < i; k++) still = f.rms[k] < quiet ? still + 1 : 0;
      if (gap < Math.max(NO_NOTE, usual * NO_NOTE_TIMES) && still / FPS < PAUSE) {
        run.push(i);
        continue;
      }
    }
    runs.push([i]);
  }
  const phrases: Phrase[] = [];
  let short = 0;
  runs.forEach((run, n) => {
    const last = run[run.length - 1];
    if ((last - run[0]) / FPS < MIN_SEC || run.length < MIN_NOTES) {
      short++;
      return;
    }
    const next = runs[n + 1]?.[0] ?? f.frames;
    let end = last;
    while (end < next && end < last + 4 * FPS && f.rms[end] >= quiet) end++;
    phrases.push({ a: Math.max(0, run[0] / FPS - 0.12), b: Math.max(last + 1, Math.min(end, next - 0.15 * FPS)) / FPS, last: last / FPS, onsets: run.length, times: 1, period: 0 });
  });
  return { phrases, short };
}

/**
 * Where the playing in [a, b) starts and where it's rung out: what "keep
 * that" keeps. Null when nothing was played.
 */
export function playedIn(f: Features, a: number, b: number): { a: number; b: number } | null {
  const quiet = quietLevel(f.rms);
  const on = onsetsOf(f, quiet).filter((i) => i / FPS >= a - 0.05 && i / FPS < b);
  if (on.length < 2) return null;
  let end = on[on.length - 1];
  while (end < Math.min(f.frames, b * FPS) && f.rms[end] >= quiet) end++;
  // (Playing right up to the end: all of it, to where the button was pressed.)
  return { a: Math.max(a, on[0] / FPS - 0.3), b: Math.min(b, Math.max(end, on[on.length - 1] + FPS) / FPS + 0.3) };
}

/** A phrase as compared: per frame, its notes less their average over the phrase, unit length. */
export interface Print {
  n: number;
  v: Float32Array;
}

export function printOf(f: Features, a: number, b: number): Print {
  const from = Math.max(0, Math.round(a * CFPS));
  const to = Math.min(f.chroma.length / DIM, Math.max(from + 1, Math.round(b * CFPS)));
  const n = to - from;
  const v = new Float32Array(n * DIM);
  const mean = new Float64Array(DIM);
  for (let i = 0; i < n; i++) {
    for (const [lo, hi, w] of [
      [0, 12, 1],
      [12, 24, 0.7],
    ]) {
      let e = 0;
      for (let k = lo; k < hi; k++) e += f.chroma[(from + i) * DIM + k] ** 2;
      const g = e > 0 ? w / Math.sqrt(e) : 0;
      for (let k = lo; k < hi; k++) mean[k] += v[i * DIM + k] = f.chroma[(from + i) * DIM + k] * g;
    }
  }
  for (let i = 0; i < n; i++) {
    let e = 0;
    for (let k = 0; k < DIM; k++) e += (v[i * DIM + k] -= mean[k] / n) ** 2;
    // (A frame close to the average says little: it isn't blown up to full size.)
    const g = 1 / Math.max(0.35, Math.sqrt(e));
    for (let k = 0; k < DIM; k++) v[i * DIM + k] *= g;
  }
  return { n, v };
}

const dot = (x: Print, i: number, y: Print, j: number) => {
  let s = 0;
  for (let k = 0; k < DIM; k++) s += x.v[i * DIM + k] * y.v[j * DIM + k];
  return s;
};

/** Finds all of `x` somewhere in `y`, up to a third faster or slower: how alike they are along the best way through (1: the same). */
export function find(x: Print, y: Print): { score: number; from: number; to: number } {
  const none = { score: -1, from: 0, to: 0 };
  const [n, m] = [x.n, y.n];
  if (n < 4 || m < n * 0.7) return none;
  // s[j]: the likeness summed so far ending at y's frame j; at[j]: where that
  // way began. An hour's playing is tens of thousands of these, so nothing is
  // made inside the loop.
  const rows = Array.from({ length: 3 }, () => ({ s: new Float32Array(m).fill(-1e9), at: new Int32Array(m) }));
  let sim = new Float32Array(m);
  let prevSim = new Float32Array(m);
  const [xv, yv] = [x.v, y.v];
  for (let i = 0; i < n; i++) {
    const { s: cs, at: cat } = rows[i % 3];
    const { s: s1, at: at1 } = rows[(i + 2) % 3];
    const { s: s2, at: at2 } = rows[(i + 1) % 3];
    const xo = i * DIM;
    for (let j = 0, yo = 0; j < m; j++, yo += DIM) {
      let d = 0;
      for (let k = 0; k < DIM; k += 4) d += xv[xo + k] * yv[yo + k] + xv[xo + k + 1] * yv[yo + k + 1] + xv[xo + k + 2] * yv[yo + k + 2] + xv[xo + k + 3] * yv[yo + k + 3];
      sim[j] = d;
      let s = -1e9;
      let at = j;
      if (i === 0) s = d;
      else if (j > 0) {
        // A step in both; two of y's; two of x's.
        s = s1[j - 1] + d;
        at = at1[j - 1];
        if (j > 1 && s1[j - 2] + d - 0.05 > s) {
          s = s1[j - 2] + d - 0.05;
          at = at1[j - 2];
        }
        if (i > 1 && s2[j - 1] + prevSim[j] + d - 0.05 > s) {
          s = s2[j - 1] + prevSim[j] + d - 0.05;
          at = at2[j - 1];
        }
      }
      cs[j] = s;
      cat[j] = at;
    }
    [sim, prevSim] = [prevSim, sim];
  }
  const end = rows[(n - 1) % 3];
  let best = none;
  for (let j = 0; j < m; j++) {
    const len = (j - end.at[j] + 1) / n;
    if (len < 0.72 || len > 1.4) continue;
    if (end.s[j] / n > best.score) best = { score: end.s[j] / n, from: end.at[j], to: j + 1 };
  }
  return best;
}

/** Alike enough to be the same idea. */
export const SAME = 0.68;
const LOOP = 0.68;
const MIN_PERIOD = 1.8;

/** How a phrase goes round, if it does: seconds a time and how many times. */
export function loopOf(p: Print): { period: number; times: number } {
  const once = { period: 0, times: 1 };
  const min = Math.round(MIN_PERIOD * CFPS);
  const scores: { lag: number; s: number }[] = [];
  for (let lag = min; lag <= p.n * 0.58; lag++) {
    let s = 0;
    for (let i = lag; i < p.n; i++) {
      // Uneven playing: a frame either side counts too.
      let d = dot(p, i, p, i - lag);
      if (i > lag) d = Math.max(d, dot(p, i, p, i - lag - 1));
      d = Math.max(d, dot(p, i, p, i - lag + 1));
      s += d;
    }
    scores.push({ lag, s: s / (p.n - lag) });
  }
  const top = scores.reduce((m, x) => (x.s > m.s ? x : m), { lag: 0, s: -1 });
  if (top.s < LOOP) return once;
  // The shortest that does nearly as well (twice round is a loop of a loop).
  const first = scores.find((x, i) => x.s > top.s - 0.08 && x.s >= (scores[i - 1]?.s ?? -1) && x.s >= (scores[i + 1]?.s ?? -1)) ?? top;
  const times = Math.max(2, Math.round(p.n / first.lag));
  return { period: first.lag / CFPS, times };
}

const NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const COMMON = [0, 2, 4, 5, 7, 9, 11];

/**
 * The key, when it's clear: its seven notes hold nearly everything; the one
 * that tells it from the next best key is really there, and the other key's
 * isn't (five notes can't tell: a pentatonic riff fits three keys); and one
 * of its two home notes, major or relative minor, is heard clearly more than
 * the other, and is in the bass where most of the phrases begin or end.
 */
export function clearKey(f: Features, spans: { a: number; b: number; last: number }[]): string | null {
  const h = new Float64Array(12);
  const bass = new Float64Array(12);
  for (const s of spans)
    for (let i = Math.round(s.a * CFPS); i < Math.min(f.chroma.length / DIM, s.b * CFPS); i++)
      for (let k = 0; k < 12; k++) {
        h[k] += f.chroma[i * DIM + k] ** 2;
        bass[k] += f.chroma[i * DIM + 12 + k] ** 2;
      }
  const sum = h.reduce((x, y) => x + y, 0);
  if (!sum) return null;
  const fits = Array.from({ length: 12 }, (_, pc) => ({ pc, v: COMMON.reduce((s, d) => s + h[(pc + d) % 12], 0) / sum })).sort((x, y) => y.v - x.v);
  if (fits[0].v < 0.85) return null;
  const notes = (pc: number) => COMMON.map((d) => (pc + d) % 12);
  const share = (l: number[]) => l.reduce((s, k) => s + h[k], 0) / sum;
  const [mine, theirs] = [notes(fits[0].pc), notes(fits[1].pc)];
  const tells = share(mine.filter((k) => !theirs.includes(k)));
  if (tells < 0.025 || tells < 2.5 * share(theirs.filter((k) => !mine.includes(k)))) return null;
  const [major, minor] = [fits[0].pc, (fits[0].pc + 9) % 12];
  const [x, y] = [major, minor].map((pc) => h[pc] + bass[pc]);
  if (Math.max(x, y) < 1.4 * Math.min(x, y)) return null;
  const home = x > y ? major : minor;
  const low = (a: number, b: number) => {
    const v = new Float64Array(12);
    for (let i = Math.max(0, Math.round(a * CFPS)); i < Math.min(f.chroma.length / DIM, b * CFPS); i++) for (let k = 0; k < 12; k++) v[k] += f.chroma[i * DIM + 12 + k] ** 2 + 0.2 * f.chroma[i * DIM + k] ** 2;
    return v.indexOf(Math.max(...v));
  };
  const there = spans.filter((s) => low(s.a, s.a + 1) === home || low(s.last - 0.2, s.last + 1) === home).length;
  if (there <= spans.length / 2) return null;
  return x > y ? NAMES[major] : `${NAMES[minor]}m`;
}

/** The tempo, when there's enough to go by and the notes sit on its half beats. */
export function clearTempo(f: Features, s: { a: number; last: number }): number | null {
  if (s.last - s.a < 5) return null;
  const from = Math.round(s.a * FPS);
  const env = f.flux.subarray(from, Math.round(s.last * FPS) + 2);
  const t = estimateTempo(env, FPS);
  if (!t) return null;
  const on = onsetsOf({ ...f, rms: f.rms.subarray(from, from + env.length), flux: env }, 0).map((i) => i / FPS);
  const half = 30 / t.bpm;
  // How many land near a half beat, wherever the first one is.
  let best = 0;
  for (let ph = 0; ph < 20; ph++) best = Math.max(best, on.filter((x) => Math.abs(((x / half + ph / 20 + 0.5) % 1) - 0.5) < 0.17).length);
  return on.length >= 8 && best >= on.length * 0.82 ? Math.round(t.bpm) : null;
}

export function findIdeas(f: Features): Found {
  const { phrases, short } = splitPhrases(f);
  const items = phrases.map((p) => {
    // (The last chord ringing on isn't part of what's compared.)
    const print = printOf(f, p.a, Math.min(p.b, p.last + 0.8));
    const loop = loopOf(print);
    Object.assign(p, loop);
    const unit = loop.times > 1 ? printOf(f, p.a, p.a + loop.period) : print;
    return { p, print, unit };
  });
  // Which phrases go together: a match joins two groups when it's good against most of both.
  const n = items.length;
  const score = Array.from({ length: n }, () => new Float32Array(n));
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) {
      const [x, y] = items[i].unit.n <= items[j].unit.n ? [items[i], items[j]] : [items[j], items[i]];
      score[i][j] = score[j][i] = alike(x, y);
    }
  let groups = items.map((_, i) => [i]);
  for (;;) {
    let best = { s: SAME, i: -1, j: -1 };
    for (let i = 0; i < groups.length; i++)
      for (let j = i + 1; j < groups.length; j++) {
        let s = 0;
        for (const a of groups[i]) for (const b of groups[j]) s += score[a][b];
        s /= groups[i].length * groups[j].length;
        if (s >= best.s) best = { s, i, j };
      }
    if (best.i < 0) break;
    groups[best.i] = [...groups[best.i], ...groups[best.j]].sort((a, b) => a - b);
    groups = groups.filter((_, k) => k !== best.j);
  }
  const ideas = groups.map((g): FoundIdea => {
    const list = g.map((i) => items[i].p);
    // The one most like the others; of two, or of loops, the longest.
    let best = 0;
    g.forEach((i, k) => {
      const mean = (x: number) => g.reduce((s, j) => s + (j === x ? 0 : score[x][j]), 0);
      if (g.length > 2 ? mean(i) > mean(g[best]) : list[k].b - list[k].a > list[best].b - list[best].a) best = k;
    });
    const tempos = list.map((p) => clearTempo(f, p)).filter((x): x is number => x !== null);
    const mid = tempos.length ? median(tempos) : 0;
    const agree = tempos.filter((t) => Math.abs(t - mid) < mid * 0.12).length;
    return {
      phrases: list,
      times: list.reduce((s, p) => s + p.times, 0),
      best,
      key: clearKey(f, list),
      bpm: tempos.length && agree >= tempos.length * 0.6 ? (clearTempo(f, list[best]) ?? Math.round(mid)) : null,
    };
  });
  ideas.sort((x, y) => (x.times > 1 || y.times > 1 ? y.times - x.times : 0) || x.phrases[0].a - y.phrases[0].a);
  return { ideas, short };
}

/** How alike two phrases are: the shorter one's unit, found in the other. */
export function alike(x: { unit: Print; print: Print }, y: { unit: Print; print: Print }): number {
  // Something much shorter turning up in something long is a coincidence as often as not.
  if (x.unit.n < y.unit.n * 0.45) return -1;
  return find(x.unit, y.print).score;
}
