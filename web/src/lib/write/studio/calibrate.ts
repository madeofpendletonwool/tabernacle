// The loopback test: how long sound takes out through the speakers (or
// headphones held to the microphone, or a cable) and back in. A run of
// chirps plays at known times on the audio clock; each is looked for in the
// recording by matched filter (correlating with the chirp itself, which
// picks it out of hiss and room noise), and the median of what's found is
// the round trip. Pure: tests feed it made-up recordings.
//
// Results are kept per pair of devices (and sample rate) on this device; a
// nudge by hand goes on top.

export const CHIRPS = 8;
/** Seconds between chirps: uneven, so an echo or a steady tick can't line up with all of them. */
const GAPS = [0.5, 0.57, 0.53, 0.61, 0.5, 0.59, 0.55, 0.52];
export const MAX_LATENCY = 0.45;
export const CHIRP_SEC = 0.02;

/** When each chirp starts, from the first one. */
export const chirpTimes = (): number[] => GAPS.slice(0, CHIRPS).map((_, i) => GAPS.slice(0, i).reduce((a, b) => a + b, 0));

/** 20 ms from 800 Hz to 5 kHz: through any laptop speaker, sharp when correlated. */
export function chirp(sr: number): Float32Array {
  const n = Math.round(sr * CHIRP_SEC);
  return Float32Array.from({ length: n }, (_, i) => {
    const t = i / sr;
    const w = Math.sin((Math.PI * i) / (n - 1)) ** 2;
    return 0.8 * w * Math.sin(2 * Math.PI * (800 * t + ((5000 - 800) / (2 * CHIRP_SEC)) * t * t));
  });
}

export interface LatencyResult {
  /** The round trip in ms. */
  ms: number;
  /** How far the chirps that were found disagree (ms, median deviation). */
  spread: number;
  found: number;
  of: number;
  confidence: 'good' | 'fair' | 'poor';
}

/**
 * Finds the chirps in a recording. `first` is when the first chirp was
 * played, in seconds from the recording's first sample. Null when too few
 * are heard to say anything.
 */
export function detectLatency(rec: Float32Array, sr: number, first: number): LatencyResult | null {
  const c = chirp(sr);
  const norm = Math.sqrt(c.reduce((s, v) => s + v * v, 0));
  const span = Math.floor(MAX_LATENCY * sr);
  const hits: number[] = [];
  for (const at of chirpTimes()) {
    const from = Math.round((first + at) * sr);
    if (from < 0 || from + c.length >= rec.length) continue;
    const n = Math.min(span, rec.length - from - c.length);
    // Normalised correlation: 1 = exactly the chirp, whatever its level.
    let energy = 0;
    for (let k = 0; k < c.length; k++) energy += rec[from + k] ** 2;
    const score = new Float32Array(n);
    let top = 0;
    let best = -1;
    for (let i = 0; i < n; i++) {
      let s = 0;
      for (let k = 0; k < c.length; k++) s += rec[from + i + k] * c[k];
      const v = Math.abs(s) / (norm * Math.sqrt(Math.max(1e-12, energy)));
      score[i] = v;
      if (v > top) {
        top = v;
        best = i;
      }
      energy += rec[from + i + c.length] ** 2 - rec[from + i] ** 2;
    }
    if (best < 0 || top < 0.35) continue;
    // The direct sound comes first; a louder reflection can come after it.
    const early = score.findIndex((v) => v > 0.8 * top);
    // (Its correlation has smaller humps either side: the tallest within a millisecond is it.)
    let peak = early;
    for (let i = early; i < Math.min(n, early + sr / 1000); i++) if (score[i] > score[peak]) peak = i;
    // Between samples: a parabola through the peak.
    const [y0, y1, y2] = [score[peak - 1] ?? 0, score[peak], score[peak + 1] ?? 0];
    const d = y0 - 2 * y1 + y2;
    const frac = d < 0 ? Math.max(-0.5, Math.min(0.5, (y0 - y2) / (2 * d))) : 0;
    // from was rounded: count from when the chirp really started.
    hits.push(((from + peak + frac) / sr - (first + at)) * 1000);
  }
  if (hits.length < 3) return null;
  const mid = median(hits);
  const good = hits.filter((h) => Math.abs(h - mid) < 3);
  if (good.length < 3) return { ms: mid, spread: median(hits.map((h) => Math.abs(h - mid))), found: good.length, of: CHIRPS, confidence: 'poor' };
  const ms = median(good);
  const spread = median(good.map((h) => Math.abs(h - ms)));
  const confidence = good.length >= CHIRPS - 1 && spread < 0.5 ? 'good' : good.length >= CHIRPS / 2 && spread < 1.5 ? 'fair' : 'poor';
  return { ms: Math.round(ms * 100) / 100, spread: Math.round(spread * 100) / 100, found: good.length, of: CHIRPS, confidence };
}

const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

// ---- what's kept ----

export interface SavedLatency {
  ms: number;
  confidence: LatencyResult['confidence'];
  at: number;
}

/** Above this the sound isn't "together" any more: Bluetooth headphones are 150–300 ms. */
export const HIGH_LATENCY_MS = 110;

export const pairKey = (input: string, output: string, rate: number) => `${input || 'default'} → ${output || 'default'} @${rate}`;

export interface LatencyBook {
  pairs: Record<string, SavedLatency>;
  /** ms on top, by hand, per pair. */
  nudge: Record<string, number>;
}

/**
 * The latency to take off a recording, in ms, and where it's from: measured
 * for these devices, or what the browser says its output (and input, when
 * it tells) take. The nudge goes on either.
 */
export function latencyFor(book: LatencyBook, key: string, reported: { base?: number; output?: number; input?: number }): { ms: number; source: 'measured' | 'reported' | 'manual'; nudge: number } {
  const nudge = book.nudge[key] ?? 0;
  const m = book.pairs[key];
  if (m) return { ms: m.ms + nudge, source: 'measured', nudge };
  const ok = (x?: number) => (x !== undefined && Number.isFinite(x) && x > 0 ? x * 1000 : 0);
  return { ms: ok(reported.base) + ok(reported.output) + ok(reported.input) + nudge, source: nudge ? 'manual' : 'reported', nudge };
}
