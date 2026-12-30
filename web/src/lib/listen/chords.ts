// Chord names from heard notes: a chroma (how much of each pitch class) per
// beat, from the transcribed notes (and, a little, from the audio's own
// spectrum, which hears what the transcription missed), matched against
// chord templates, then smoothed over the beats with Viterbi: a chord
// change costs something (less on a bar line), and chords that belong in
// the key (estimated from the notes, Krumhansl–Schmuckler) get a nudge. The
// lowest note names a slash bass when it's a chord tone other than the root.

import { accidentalsForKey } from '../music';
import { keyName, type Key } from '../keys';
import type { RiffNote } from '../write/types';

export interface Quality {
  id: string;
  suffix: string;
  iv: number[];
  w: number[];
  /** Taken off the match: plainer chords win a tie. */
  penalty: number;
  simple: boolean;
}

export const QUALITIES: Quality[] = [
  { id: 'maj', suffix: '', iv: [0, 4, 7], w: [1, 0.9, 0.8], penalty: 0, simple: true },
  { id: 'min', suffix: 'm', iv: [0, 3, 7], w: [1, 0.9, 0.8], penalty: 0, simple: true },
  { id: '5', suffix: '5', iv: [0, 7], w: [1, 0.85], penalty: 0.02, simple: true },
  { id: '7', suffix: '7', iv: [0, 4, 7, 10], w: [1, 0.9, 0.75, 0.75], penalty: 0.045, simple: false },
  { id: 'maj7', suffix: 'maj7', iv: [0, 4, 7, 11], w: [1, 0.9, 0.75, 0.75], penalty: 0.05, simple: false },
  { id: 'm7', suffix: 'm7', iv: [0, 3, 7, 10], w: [1, 0.9, 0.75, 0.75], penalty: 0.045, simple: false },
  { id: 'sus2', suffix: 'sus2', iv: [0, 2, 7], w: [1, 0.85, 0.8], penalty: 0.05, simple: false },
  { id: 'sus4', suffix: 'sus4', iv: [0, 5, 7], w: [1, 0.85, 0.8], penalty: 0.05, simple: false },
  { id: 'dim', suffix: 'dim', iv: [0, 3, 6], w: [1, 0.9, 0.85], penalty: 0.07, simple: false },
  { id: 'aug', suffix: 'aug', iv: [0, 4, 8], w: [1, 0.9, 0.85], penalty: 0.09, simple: false },
  { id: 'add9', suffix: 'add9', iv: [0, 2, 4, 7], w: [1, 0.7, 0.9, 0.8], penalty: 0.055, simple: false },
];

const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const mod12 = (n: number) => ((n % 12) + 12) % 12;

export interface BeatChroma {
  chroma: Float64Array;
  /** Pitch class of the lowest clear note, or -1. */
  bass: number;
  energy: number;
}

/**
 * Chroma per beat from notes (ticks). A note counts for the beats it
 * sounds in, most where it's struck, fading as it rings on (a strum dies
 * away). The lowest clearly sounding note is the bass.
 */
export function beatChromas(notes: RiffNote[], beats: number, beatTicks: number): BeatChroma[] {
  const out: BeatChroma[] = [];
  for (let b = 0; b < beats; b++) {
    const a = b * beatTicks;
    const z = a + beatTicks;
    const c = new Float64Array(12);
    let energy = 0;
    const low: { midi: number; w: number }[] = [];
    for (const n of notes) {
      const e = n.start + n.dur;
      const ov = Math.min(e, z) - Math.max(n.start, a);
      if (ov <= 0) continue;
      const age = Math.max(0, a - n.start) / beatTicks;
      const w = (n.vel / 127) * (ov / beatTicks) * Math.exp(-age * 0.35) * (n.start >= a ? 1.3 : 1);
      c[mod12(n.midi)] += w;
      energy += w;
      low.push({ midi: n.midi, w });
    }
    let bass = -1;
    if (low.length) {
      const top = Math.max(...low.map((x) => x.w));
      const clear = low.filter((x) => x.w >= top * 0.25);
      bass = mod12(Math.min(...clear.map((x) => x.midi)));
    }
    out.push({ chroma: c, bass, energy });
  }
  return out;
}

/** Audio chroma (frames × 12) averaged over each beat; `beatSec(b)` gives a beat's start in seconds. */
export function audioBeatChroma(chroma: Float32Array, fps: number, beats: number, beatSec: (b: number) => number): Float64Array[] {
  const frames = Math.floor(chroma.length / 12);
  const out: Float64Array[] = [];
  for (let b = 0; b < beats; b++) {
    const c = new Float64Array(12);
    const f0 = Math.max(0, Math.floor(beatSec(b) * fps));
    const f1 = Math.min(frames, Math.max(f0 + 1, Math.floor(beatSec(b + 1) * fps)));
    for (let f = f0; f < f1; f++) for (let k = 0; k < 12; k++) c[k] += chroma[f * 12 + k];
    // Keep only what stands out (a spectrum's chroma has a floor everywhere).
    const max = Math.max(...c);
    if (max > 0) for (let k = 0; k < 12; k++) c[k] = Math.max(0, c[k] / max - 0.35) / 0.65;
    out.push(c);
  }
  return out;
}

const norm = (c: ArrayLike<number>) => Math.sqrt(Array.from(c).reduce((s, v) => s + v * v, 0));

export interface ChordState {
  root: number;
  q: number; // index in QUALITIES, -1 = no chord
}

/** How well a chroma matches each root and quality (cosine, less the quality's penalty, plus a bass that agrees). */
export function templateScore(c: ArrayLike<number>, bass: number, root: number, q: Quality): number {
  const cn = norm(c);
  if (cn === 0) return 0;
  let dot = 0;
  let tn = 0;
  for (let i = 0; i < q.iv.length; i++) {
    dot += c[mod12(root + q.iv[i])] * q.w[i];
    tn += q.w[i] * q.w[i];
  }
  let s = dot / (cn * Math.sqrt(tn)) - q.penalty;
  if (bass >= 0) {
    if (bass === root) s += 0.06;
    else if (q.iv.some((iv) => mod12(root + iv) === bass)) s += 0.01;
    else s -= 0.04;
  }
  return s;
}

// ---- key ----

const KS_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KS_MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

function corr(a: number[], b: number[]): number {
  const ma = a.reduce((s, v) => s + v, 0) / a.length;
  const mb = b.reduce((s, v) => s + v, 0) / b.length;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < a.length; i++) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return da && db ? num / Math.sqrt(da * db) : 0;
}

/** The key whose profile best matches a pitch-class histogram (Krumhansl–Schmuckler). */
export function keyFromChroma(hist: ArrayLike<number>): Key | null {
  const h = Array.from(hist);
  if (!h.some((v) => v > 0)) return null;
  let best: { key: Key; r: number } | null = null;
  for (let pc = 0; pc < 12; pc++) {
    for (const minor of [false, true]) {
      const prof = (minor ? KS_MINOR : KS_MAJOR).map((_, i) => (minor ? KS_MINOR : KS_MAJOR)[mod12(i - pc)]);
      const r = corr(h, prof);
      if (!best || r > best.r) best = { key: { pc, minor }, r };
    }
  }
  return best?.key ?? null;
}

// How well a chord (degree above the tonic, quality family) fits a key.
const FIT_MAJOR: Record<string, number> = { '0maj': 1, '2min': 0.7, '4min': 0.55, '5maj': 0.9, '7maj': 0.95, '9min': 0.75, '11dim': 0.35, '10maj': 0.35, '2maj': 0.25, '4maj': 0.2, '5min': 0.25 };
const FIT_MINOR: Record<string, number> = { '0min': 1, '2dim': 0.35, '3maj': 0.75, '5min': 0.75, '7min': 0.5, '7maj': 0.8, '8maj': 0.75, '10maj': 0.75, '5maj': 0.3 };

function family(q: Quality): 'maj' | 'min' | 'dim' | 'pow' {
  if (q.id === '5' || q.id === 'sus2' || q.id === 'sus4') return 'pow';
  if (q.id === 'dim') return 'dim';
  if (q.id === 'min' || q.id === 'm7') return 'min';
  return 'maj';
}

export function keyFit(key: Key, root: number, q: Quality): number {
  const deg = mod12(root - key.pc);
  const t = key.minor ? FIT_MINOR : FIT_MAJOR;
  const f = family(q);
  if (f === 'pow') return Math.max(t[deg + 'maj'] ?? -0.3, t[deg + 'min'] ?? -0.3) * 0.9;
  return t[deg + f] ?? -0.3;
}

// ---- smoothing ----

export type ChordRate = 'bar' | 'half' | 'beat';

export interface RecognizeOptions {
  /** Counted beats in a bar. */
  beatsPerBar: number;
  /** Where chords may change. */
  rate?: ChordRate;
  /** Only major, minor and power chords. */
  simple?: boolean;
  /** The key, if known (else estimated from the notes). */
  key?: Key | null;
  /** Audio chroma per beat (mixed in a little), same length as the beats. */
  audio?: Float64Array[];
  audioWeight?: number;
}

export interface RecognizedChords {
  /** A chord name per beat ('' = no chord). */
  beats: string[];
  key: Key | null;
}

/** Chord states, scores and the Viterbi path over beats. */
export function recognize(frames: BeatChroma[], o: RecognizeOptions): RecognizedChords {
  const T = frames.length;
  const quals = QUALITIES.map((q, i) => ({ q, i })).filter((x) => !o.simple || x.q.simple);
  // The key: given, or from the notes' pitch classes.
  const hist = new Float64Array(12);
  for (const f of frames) for (let k = 0; k < 12; k++) hist[k] += f.chroma[k];
  const key = o.key ?? keyFromChroma(hist);
  const states: ChordState[] = [{ root: -1, q: -1 }];
  for (let r = 0; r < 12; r++) for (const { i } of quals) states.push({ root: r, q: i });
  const S = states.length;
  const maxE = Math.max(1e-9, ...frames.map((f) => f.energy));
  const beta = 14;
  const gamma = key ? 0.9 : 0;
  const aw = o.audio ? (o.audioWeight ?? 0.3) : 0;
  const emit = new Float64Array(T * S);
  for (let t = 0; t < T; t++) {
    const f = frames[t];
    let c: Float64Array = f.chroma;
    if (aw && o.audio?.[t]) {
      const a = o.audio[t];
      const na = norm(a);
      const nc = norm(c);
      c = new Float64Array(12);
      for (let k = 0; k < 12; k++) c[k] = (nc ? f.chroma[k] / nc : 0) * (1 - aw) + (na ? a[k] / na : 0) * aw;
    }
    const quiet = f.energy < maxE * 0.06;
    for (let s = 0; s < S; s++) {
      const st = states[s];
      if (st.q < 0) {
        emit[t * S + s] = beta * (quiet ? 1 : 0.35);
        continue;
      }
      const q = QUALITIES[st.q];
      const sc = quiet ? 0 : templateScore(c, f.bass, st.root, q);
      emit[t * S + s] = beta * sc + (key ? gamma * keyFit(key, st.root, q) : 0);
    }
  }
  const rate = o.rate ?? 'half';
  const per = Math.max(1, o.beatsPerBar);
  const changeCost = (t: number) => {
    const pos = t % per;
    if (pos === 0) return 1.2;
    const half = per % 2 === 0 && pos === per / 2;
    if (rate === 'bar') return Infinity;
    if (half) return 2.4;
    return rate === 'beat' ? 3.6 : Infinity;
  };
  // Viterbi.
  let score = new Float64Array(S);
  const back = new Int16Array(T * S);
  for (let s = 0; s < S; s++) score[s] = emit[s];
  for (let t = 1; t < T; t++) {
    const next = new Float64Array(S);
    const cost = changeCost(t);
    let bestPrev = 0;
    for (let s = 1; s < S; s++) if (score[s] > score[bestPrev]) bestPrev = s;
    for (let s = 0; s < S; s++) {
      // Stay, or come from the best other state, paying for the change.
      let v = score[s];
      let from = s;
      if (cost !== Infinity) {
        let b = bestPrev;
        if (b === s) {
          // the best is this state: the best other one
          b = -1;
          for (let k = 0; k < S; k++) if (k !== s && (b < 0 || score[k] > score[b])) b = k;
        }
        if (b >= 0 && score[b] - cost > v) {
          v = score[b] - cost;
          from = b;
        }
      }
      next[s] = v + emit[t * S + s];
      back[t * S + s] = from;
    }
    score = next;
  }
  let s = 0;
  for (let k = 1; k < S; k++) if (score[k] > score[s]) s = k;
  const path = new Array<number>(T);
  for (let t = T - 1; t >= 0; t--) {
    path[t] = s;
    s = back[t * S + s];
  }
  // Names, with a slash bass when a run's bass is mostly one other chord tone.
  const acc = key ? accidentalsForKey(keyName(key)) : null;
  const names = acc === 'flat' ? FLAT_NAMES : SHARP_NAMES;
  const beats = new Array<string>(T).fill('');
  for (let a = 0; a < T; ) {
    let b = a;
    while (b + 1 < T && path[b + 1] === path[a]) b++;
    const st = states[path[a]];
    if (st.q >= 0) {
      const q = QUALITIES[st.q];
      const basses = new Map<number, number>();
      for (let t = a; t <= b; t++) if (frames[t].bass >= 0) basses.set(frames[t].bass, (basses.get(frames[t].bass) ?? 0) + 1);
      let slash = '';
      let topBass = -1;
      let topN = 0;
      for (const [pc, n] of basses) if (n > topN) [topBass, topN] = [pc, n];
      if (topBass >= 0 && topBass !== st.root && topN >= (b - a + 1) * 0.6 && q.id !== '5') {
        const iv = mod12(topBass - st.root);
        if (q.iv.includes(iv) || iv === 10 || iv === 11) slash = '/' + names[topBass];
      }
      const name = names[st.root] + q.suffix + slash;
      for (let t = a; t <= b; t++) beats[t] = name;
    }
    a = b + 1;
  }
  return { beats, key };
}

/**
 * Chords per beat to a chord grid (bars × cells), written where they
 * change (the grid's '' = the chord before rings on); the first bar always
 * says its chord.
 */
export function toGrid(beats: string[], cells: number, cellsPerBeat: number, bars: number): string[][] {
  const grid: string[][] = [];
  const perBar = Math.max(1, Math.round(cells / cellsPerBeat));
  let prev: string | null = null;
  for (let b = 0; b < bars; b++) {
    const bar = Array.from({ length: cells }, () => '');
    for (let k = 0; k < perBar; k++) {
      const c = beats[b * perBar + k] ?? '';
      const name = c || 'N.C.';
      if (name !== prev) {
        if (!(prev === null && name === 'N.C.')) bar[k * cellsPerBeat] = name;
        prev = name;
      }
    }
    grid.push(bar);
  }
  // A grid that never had a chord: empty.
  return grid.every((bar) => bar.every((c) => c === '' || c === 'N.C.')) ? grid.map((bar) => bar.map(() => '')) : grid;
}
