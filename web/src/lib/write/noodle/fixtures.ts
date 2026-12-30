// Made-up noodling sessions for measuring and testing Noodle: ideas in one
// key (riffs, strummed progressions, picked patterns, bass lines) played by
// the app's own voices, some once and some several times, never twice the
// same: another tempo, uneven timing and touch, a wrong or missing note.
// Seeded, so a session is always the same.

import { renderNotes, SR, strum, type PlayedNote } from '../../listen/eval/render';
import { RATE } from './features';

export type Rand = () => number;
export function seeded(seed: number): Rand {
  let s = seed * 2654435761 + 1;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pickOf = <T>(r: Rand, l: readonly T[]) => l[Math.floor(r() * l.length)];

export type Kind = 'riff' | 'strum' | 'pick' | 'bass';
export interface Idea {
  id: string;
  kind: Kind;
  bpm: number;
  /** Beats and what's played at each: pitches (several: a strum). */
  notes: { b: number; d: number; midi: number[]; up?: boolean }[];
  beats: number;
}

const MAJOR = [0, 2, 4, 5, 7, 9, 11];
const PENTA = [0, 2, 4, 7, 9];
/** A chord on a degree of the major key, as six strings might have it. */
function chordOn(key: number, deg: number): number[] {
  const n = (k: number) => key + MAJOR[k % 7] + 12 * Math.floor(k / 7);
  let root = 40 + ((((n(deg) - 40) % 12) + 12) % 12);
  if (root > 48) root -= 12;
  if (root < 40) root += 12;
  const third = (((n(deg + 2) - n(deg)) % 12) + 12) % 12;
  const fifth = (((n(deg + 4) - n(deg)) % 12) + 12) % 12;
  return [root, root + fifth, root + 12, root + 12 + third, root + 12 + fifth, root + 24].filter((m) => m <= 72);
}

/** Tells progressions apart that are the same going round from another chord. */
const turned = (a: number[], b: number[]) => a.length === b.length && a.some((_, i) => a.every((x, j) => x === b[(i + j) % b.length]));

/** Progressions people do play, as degrees, and the one that's home (5: the relative minor). */
export const COMMON_PROGS: { prog: number[]; home: 0 | 5 }[] = [
  { prog: [0, 4, 5, 3], home: 0 },
  { prog: [0, 3, 4, 0], home: 0 },
  { prog: [0, 5, 3, 4], home: 0 },
  { prog: [0, 3, 0, 4], home: 0 },
  { prog: [5, 3, 4, 5], home: 5 },
  { prog: [5, 4, 3, 4], home: 5 },
  { prog: [5, 1, 2, 5], home: 5 },
];
/** One of them strummed in `key`. */
export const strummed = (key: number, prog: number[], bpm: number): Idea => ({
  id: 'prog', kind: 'strum', bpm, beats: prog.length * 4,
  notes: prog.flatMap((c, bar) => [0, 1, 1.5, 2.5, 3, 3.5].map((p, k, pat) => ({ b: bar * 4 + p, d: (pat[k + 1] ?? 4) - p, midi: chordOn(key, c), up: p % 1 !== 0 }))),
});

/** `n` different ideas in one key (a pitch class). */
export function ideasIn(key: number, n: number, r: Rand, kinds: Kind[] = ['riff', 'strum', 'pick', 'bass']): Idea[] {
  const progs: number[][] = [];
  return Array.from({ length: n }, (_, i): Idea => {
    const kind = kinds[i % kinds.length];
    const bpm = 76 + Math.round(r() * 60);
    const id = `${kind}${i}`;
    const notes: Idea['notes'] = [];
    if (kind === 'riff' || kind === 'bass') {
      const base = (kind === 'bass' ? 28 : 40) + ((key - 28 + 120) % 12);
      const scale = PENTA.flatMap((x) => [x, x + 12]).sort((a, b) => a - b);
      const beats = pickOf(r, [8, 8, 16]);
      let at = Math.floor(r() * 5);
      for (let b = 0; b < beats - 0.75; ) {
        const d = pickOf(r, kind === 'bass' ? [0.5, 1, 1, 1.5] : [0.5, 0.5, 0.5, 1, 1, 1.5]);
        at = Math.max(0, Math.min(scale.length - 1, at + pickOf(r, [-3, -2, -1, -1, 0, 1, 1, 2, 3])));
        notes.push({ b, d, midi: [base + scale[at]] });
        b += d;
      }
      return { id, kind, bpm, notes, beats };
    }
    let prog: number[];
    do prog = Array.from({ length: 4 }, () => pickOf(r, [0, 0, 1, 2, 3, 4, 5]));
    while (new Set(prog).size < 3 || progs.some((p) => turned(p, prog)));
    progs.push(prog);
    if (kind === 'strum') {
      const pat = pickOf(r, [
        [0, 1, 2, 3],
        [0, 1, 1.5, 2.5, 3, 3.5],
        [0, 1.5, 2, 3],
        [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5],
      ]);
      prog.forEach((c, bar) => pat.forEach((p, k) => notes.push({ b: bar * 4 + p, d: (pat[k + 1] ?? 4) - p, midi: chordOn(key, c), up: p % 1 !== 0 })));
    } else {
      const order = pickOf(r, [
        [0, 2, 3, 4, 3, 2, 3, 4],
        [0, 3, 2, 4, 1, 3, 2, 4],
        [0, 1, 2, 3, 4, 3, 2, 1],
      ]);
      prog.forEach((c, bar) => {
        const sh = chordOn(key, c);
        order.forEach((o, k) => notes.push({ b: bar * 4 + k / 2, d: Math.min(1.5, 4 - k / 2), midi: [sh[o % sh.length]] }));
      });
    }
    return { id, kind, bpm, notes, beats: 16 };
  });
}

export interface Loose {
  /** Tempo relative to the idea's. */
  tempo?: number;
  /** Seconds a note may be early or late. */
  jitter?: number;
  /** Chance of each note going wrong. */
  slips?: number;
  /** Times round without stopping. */
  times?: number;
}

/** One playing of an idea, from `t`: its notes, and when the last one's beat is over. */
export function play(idea: Idea, t: number, r: Rand, o: Loose = {}): { notes: PlayedNote[]; end: number } {
  const beat = 60 / (idea.bpm * (o.tempo ?? 1));
  const out: PlayedNote[] = [];
  const times = o.times ?? 1;
  for (let k = 0; k < times; k++)
    for (const n of idea.notes) {
      const slip = r() < (o.slips ?? 0);
      if (slip && r() < 0.5) continue;
      const at = t + (k * idea.beats + n.b) * beat + (r() - 0.5) * 2 * (o.jitter ?? 0);
      const vel = 0.55 + r() * 0.4;
      const until = at + n.d * beat;
      if (n.midi.length > 1) out.push(...strum(n.midi, Math.max(0, at), until, vel, !!n.up));
      else out.push({ t: Math.max(0, at), d: n.d * beat, midi: n.midi[0] + (slip ? pickOf(r, [-1, 1, 2]) : 0), vel });
    }
  return { notes: out, end: t + times * idea.beats * beat };
}

export interface Session {
  /** At RATE. */
  x: Float32Array;
  /** What's really in it. */
  truth: { idea: string; a: number; b: number; times: number }[];
}

/** Ideas played one after another with pauses, in the order given. */
export function session(list: { idea: Idea; o?: Loose }[], r: Rand, o: { gap?: [number, number]; noise?: number } = {}): Session {
  const [g0, g1] = o.gap ?? [2.2, 6];
  const truth: Session['truth'] = [];
  const by: Record<'guitar' | 'bass', PlayedNote[]> = { guitar: [], bass: [] };
  let t = 1 + r();
  for (const { idea, o: loose } of list) {
    const p = play(idea, t, r, loose);
    by[idea.kind === 'bass' ? 'bass' : 'guitar'].push(...p.notes);
    truth.push({ idea: idea.id, a: t, b: p.end, times: loose?.times ?? 1 });
    t = p.end + g0 + r() * (g1 - g0);
  }
  const noise = o.noise ?? 0.0015;
  const [g, b] = [renderNotes(by.guitar, 'guitar', t, { noise }), by.bass.length ? renderNotes(by.bass, 'bass', t, { noise: 0 }) : null];
  return { x: halve(b ? g.map((v, i) => v * 0.6 + b[i] * 0.6) : g), truth };
}

/** From the renderer's rate to RATE, with a short low-pass. */
function halve(x: Float32Array): Float32Array {
  if (SR !== 2 * RATE) throw new Error('rates');
  const h = [-0.0315, 0, 0.2816, 0.4998, 0.2816, 0, -0.0315];
  return Float32Array.from({ length: x.length >> 1 }, (_, i) => h.reduce((s, c, k) => s + c * (x[2 * i + k - 3] ?? 0), 0));
}
