// Tempo and beat grid from an onset-strength envelope: the envelope's
// autocorrelation, read at each candidate beat period and its multiples (a
// steady beat repeats at 1, 2, 3, 4 beats), weighted by a prior around the
// draft's tempo (or a moderate 100 BPM); then the phase, where beats line
// up with the most onset energy. When a recording was made to the click,
// the click's tempo is used as is and only the phase is nudged (latency, and
// people play a little ahead or behind).

import type { GridHint, TempoEstimate } from './types';

export interface TempoOptions {
  minBpm?: number;
  maxBpm?: number;
  /** Prefer tempos near this (the draft's). */
  prior?: number;
  /** How strongly (octaves of spread: smaller = stronger). */
  priorWidth?: number;
}

/** The envelope with its local mean taken away (half a second), rectified, normalised. */
export function prepareEnvelope(env: ArrayLike<number>, fps: number): Float32Array {
  const n = env.length;
  const out = new Float32Array(n);
  const w = Math.max(1, Math.round(fps * 0.25));
  let sum = 0;
  const pre: number[] = [];
  for (let i = 0; i <= n; i++) {
    pre.push(sum);
    if (i < n) sum += env[i];
  }
  let max = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - w);
    const b = Math.min(n, i + w + 1);
    const mean = (pre[b] - pre[a]) / (b - a);
    const v = Math.max(0, env[i] - mean);
    out[i] = v;
    if (v > max) max = v;
  }
  if (max > 0) for (let i = 0; i < n; i++) out[i] /= max;
  return out;
}

function autocorr(x: Float32Array, maxLag: number): Float64Array {
  const r = new Float64Array(maxLag + 2);
  const n = x.length;
  for (let lag = 0; lag <= maxLag + 1; lag++) {
    let s = 0;
    for (let i = lag; i < n; i++) s += x[i] * x[i - lag];
    r[lag] = s / Math.max(1, n - lag);
  }
  return r;
}

const interp = (r: Float64Array, l: number) => {
  const a = Math.floor(l);
  if (a < 0 || a + 1 >= r.length) return 0;
  const f = l - a;
  return r[a] * (1 - f) + r[a + 1] * f;
};

/** Where beats a `period` apart (frames) line up with the most onset energy: the phase in frames. */
export function bestPhase(env: Float32Array, period: number, around?: { phase: number; within: number }): { phase: number; score: number } {
  let best = { phase: 0, score: -1 };
  const steps = Math.max(8, Math.ceil(period * 2));
  for (let s = 0; s < steps; s++) {
    let ph = (s / steps) * period;
    if (around) {
      ph = around.phase - around.within + (s / (steps - 1)) * 2 * around.within;
    }
    let sc = 0;
    let cnt = 0;
    const first = ph - Math.floor(ph / period) * period;
    for (let t = first; t < env.length - 1; t += period) {
      // A little tolerance either side: the best of three neighbouring frames.
      const i = Math.round(t);
      sc += Math.max(env[i] ?? 0, 0.8 * (env[i - 1] ?? 0), 0.8 * (env[i + 1] ?? 0));
      cnt++;
    }
    sc = cnt ? sc / cnt : 0;
    if (sc > best.score) best = { phase: ph, score: sc };
  }
  return best;
}

/** Tempo (BPM) and a beat position from an onset envelope at `fps` frames a second. */
export function estimateTempo(rawEnv: ArrayLike<number>, fps: number, o: TempoOptions = {}): TempoEstimate {
  const env = prepareEnvelope(rawEnv, fps);
  const minBpm = o.minBpm ?? 50;
  const maxBpm = o.maxBpm ?? 220;
  const center = o.prior ?? 100;
  const width = o.priorWidth ?? (o.prior ? 0.6 : 1.0);
  const maxLag = Math.ceil((fps * 60 * 4) / minBpm);
  if (env.length < fps * 1.5) return { bpm: o.prior ?? 100, phase: 0, confidence: 0, source: o.prior ? 'draft' : 'estimate' };
  const r = autocorr(env, Math.min(env.length - 2, maxLag));
  const scores: { bpm: number; s: number }[] = [];
  let total = 0;
  for (let bpm = minBpm; bpm <= maxBpm; bpm += 0.5) {
    const lag = (fps * 60) / bpm;
    let s = 0;
    // A real beat repeats: its multiples count, and half-beats a little (subdivisions).
    s += interp(r, lag) + 0.6 * interp(r, 2 * lag) + 0.4 * interp(r, 3 * lag) + 0.35 * interp(r, 4 * lag);
    s += 0.2 * interp(r, lag / 2);
    const oct = Math.log2(bpm / center);
    const prior = Math.exp(-(oct * oct) / (2 * width * width));
    scores.push({ bpm, s: s * prior });
    total += s * prior;
  }
  let best = scores[0];
  for (const c of scores) if (c.s > best.s) best = c;
  // Refine between the neighbours.
  const i = scores.indexOf(best);
  let bpm = best.bpm;
  if (i > 0 && i < scores.length - 1) {
    const a = scores[i - 1].s;
    const b = best.s;
    const c = scores[i + 1].s;
    const den = a - 2 * b + c;
    if (den < 0) bpm += 0.5 * Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / den));
  }
  const mean = total / scores.length;
  const confidence = Math.max(0, Math.min(1, (best.s / Math.max(1e-9, mean) - 1) / 3));
  const period = (fps * 60) / bpm;
  const ph = bestPhase(env, period);
  return { bpm: Math.round(bpm * 10) / 10, phase: ph.phase / fps, confidence, source: 'estimate' };
}

/** The click's grid, with its first downbeat nudged (±80 ms) onto where the playing actually lands. */
export function clickTempo(rawEnv: ArrayLike<number>, fps: number, g: GridHint): TempoEstimate {
  const env = prepareEnvelope(rawEnv, fps);
  const period = (fps * 60) / g.bpm;
  const ph = bestPhase(env, period, { phase: g.offset * fps, within: 0.08 * fps });
  // Only move when the playing clearly agrees better somewhere else.
  const atClick = bestPhase(env, period, { phase: g.offset * fps, within: 0.001 * fps });
  const phase = ph.score > atClick.score * 1.15 ? ph.phase : g.offset * fps;
  return { bpm: g.bpm, phase: phase / fps, confidence: 1, source: 'click' };
}

/** A given tempo (the draft's, or typed/tapped), with the phase from the playing. */
export function tempoAt(rawEnv: ArrayLike<number>, fps: number, bpm: number, source: TempoEstimate['source']): TempoEstimate {
  const env = prepareEnvelope(rawEnv, fps);
  const ph = bestPhase(env, (fps * 60) / Math.max(20, bpm));
  return { bpm, phase: ph.phase / fps, confidence: 1, source };
}
