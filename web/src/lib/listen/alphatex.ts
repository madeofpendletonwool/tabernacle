// A riff as alphaTex, alphaTab's text format: for drawing it as tab (and
// exporting Guitar Pro 7 through alphaTab). Each bar is cut at every note
// start: a beat lasts until the next one, and what can't be written as one
// note value is filled with rests (no ties of its own making: this is a
// sketch, not an engraving; ties written in the riff are kept). Triplet
// positions get {tu 3}. Techniques: h/p {h}, slides {sl}, bend {b (0 4)},
// release {b (4 0)}, vibrato {v}, dead {x}, palm mute {pm}, harmonic {nh};
// a tie is "-.string".

import { TPC } from '../write/jam/plan';
import type { Riff, RiffNote } from '../write/types';
import { riffPlace } from '../write/content';

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/** "E4" for MIDI 64. */
export const texPitch = (m: number) => NAMES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);

export interface Value {
  ticks: number;
  dur: number;
  dot?: boolean;
  tuplet?: boolean;
}

/** Note values that fit a bar of this grid, longest first: plain, dotted, triplet. */
export function values(den: number): Value[] {
  const whole = TPC * den;
  const out: Value[] = [];
  for (const d of [1, 2, 4, 8, 16, 32]) {
    const t = whole / d;
    if (Number.isInteger(t)) out.push({ ticks: t, dur: d });
    if (Number.isInteger(t * 1.5) && d < 32) out.push({ ticks: t * 1.5, dur: d, dot: true });
    if (Number.isInteger((t * 2) / 3)) out.push({ ticks: (t * 2) / 3, dur: d, tuplet: true });
  }
  return out.sort((a, b) => b.ticks - a.ticks || (a.tuplet ? 1 : 0) - (b.tuplet ? 1 : 0));
}

/** The gap as note values, the longest that fits first (triplet values only in a bar on the triplet grid). */
export function split(gap: number, vals: Value[], tri: boolean): Value[] {
  const out: Value[] = [];
  let left = gap;
  while (left > 0) {
    const v = vals.find((x) => x.ticks <= left && (tri || !x.tuplet));
    if (!v) break;
    out.push(v);
    left -= v.ticks;
  }
  return out;
}

const texDur = (v: Value) => `:${v.dur}`;
const valueFx = (v: Value) => (v.dot ? ['d'] : v.tuplet ? ['tu 3'] : []);

/** The grid a bar's beats are written on: sixteenths (ticks), or triplet sixteenths when the starts sit closer to those. */
export function barGrid(starts: number[], den: number): number {
  const whole = TPC * den;
  const bin = Number.isInteger(whole / 16) ? whole / 16 : whole / 8;
  const tri = Number.isInteger(whole / 24) ? whole / 24 : whole / 12;
  const err = (st: number) => starts.reduce((e, t) => e + Math.abs(t - Math.round(t / st) * st), 0);
  return err(tri) < err(bin) - 1e-9 ? tri : bin;
}

/** alphaTex effects for a note's techniques ("h v", "b (0 4)"). */
export function texNoteFx(n: RiffNote): string {
  const t = n.tech ?? [];
  const fx: string[] = [];
  if (t.includes('h') || t.includes('p')) fx.push('h');
  if (t.includes('/') || t.includes('\\')) fx.push('sl');
  const q = (n.bend || 2) * 2; // quarter tones
  if (t.includes('b')) fx.push(`b (0 ${q})`);
  else if (t.includes('r')) fx.push(`b (${q} 0)`);
  if (t.includes('~')) fx.push('v');
  if (t.includes('x')) fx.push('x');
  if (t.includes('pm')) fx.push('pm');
  if (t.includes('<>')) fx.push('nh');
  return fx.join(' ');
}

/** One note as alphaTex: "5.3", "5.3{h}", or a tie "-.3". */
export function texNote(n: RiffNote, p: { string: number; fret: number }): string {
  const base = n.tie ? `-.${p.string}` : `${p.fret}.${p.string}`;
  const fx = n.tie ? '' : texNoteFx(n);
  return fx ? `${base}{${fx}}` : base;
}

export interface TexOptions {
  title?: string;
  bpm?: number;
  /** Beats in a bar and the beat's value (the time signature). */
  num?: number;
}

/** A note with its place on the neck. */
export interface Placed {
  n: RiffNote;
  p: { string: number; fret: number };
}

/** One beat of a bar as written: where, its note value, its notes (none: a rest). */
export interface Seg {
  at: number;
  v: Value;
  notes: Placed[];
}

/**
 * A bar cut into beats: one at every note start (on a writable grid:
 * sixteenths, or triplet sixteenths if they fit better), each as long as
 * its notes ring (to the grid), rests filling the gaps. Notes' starts are
 * ticks from the bar's start; one note a string a beat.
 */
export function segmentBar(inBar: Placed[], barTicks: number, den: number): Seg[] {
  const vals = values(den);
  const step = barGrid(
    inBar.map(({ n }) => n.start),
    den,
  );
  const tri = step !== barGrid([], den);
  const groups = new Map<number, Map<number, Placed>>();
  const longest = new Map<number, number>();
  for (const x of inBar) {
    const t = Math.max(0, Math.min(barTicks - step, Math.round(x.n.start / step) * step));
    const on = groups.get(t) ?? new Map<number, Placed>();
    if (!on.has(x.p.string)) on.set(x.p.string, x);
    groups.set(t, on);
    longest.set(t, Math.max(longest.get(t) ?? 0, x.n.dur));
  }
  const starts = [...groups.keys()].sort((x, y) => x - y);
  const out: Seg[] = [];
  const rest = (from: number, len: number) => {
    let at = from;
    for (const v of split(len, vals, tri)) {
      out.push({ at, v, notes: [] });
      at += v.ticks;
    }
  };
  let pos = 0;
  for (const [i, s] of starts.entries()) {
    if (s > pos) rest(pos, s - pos);
    const until = (starts[i + 1] ?? barTicks) - s;
    // As long as it rings (to the grid), then rests until the next beat.
    const rings = Math.max(step, Math.ceil((longest.get(s) ?? until) / step) * step);
    const pieces = split(Math.min(until, rings), vals, tri);
    // Shorter than anything writable: the shortest value (it runs a little long).
    const v = pieces[0] ?? vals[vals.length - 1];
    out.push({ at: s, v, notes: [...groups.get(s)!.values()] });
    pos = s + v.ticks;
  }
  if (pos < barTicks) rest(pos, barTicks - pos);
  return out;
}

/**
 * A bar's beats as alphaTex. `beatFx` adds beat effects (a chord name,
 * lyrics, a tempo change) to the beat at an index.
 */
export function segsToTex(segs: Seg[], beatFx?: (seg: Seg, i: number) => string[], note: (x: Placed) => string = (x) => texNote(x.n, x.p)): string {
  const parts: string[] = [];
  let cur = '';
  segs.forEach((seg, i) => {
    const d = texDur(seg.v);
    const notes = seg.notes.map(note);
    const beat = notes.length === 0 ? 'r' : notes.length === 1 ? notes[0] : `(${notes.join(' ')})`;
    const fx = [...valueFx(seg.v), ...(beatFx?.(seg, i) ?? [])];
    parts.push((d !== cur ? d + ' ' : '') + beat + (fx.length ? ` {${fx.join(' ')}}` : ''));
    cur = d;
  });
  return parts.join(' ');
}

/** A string for alphaTex's quotes. */
export const texString = (s: string) => '"' + s.replace(/["\\]/g, '').replace(/\s+/g, ' ') + '"';

export function riffToAlphaTex(r: Riff, o: TexOptions = {}): string {
  const barTicks = r.cells * TPC;
  const head: string[] = [];
  if (o.title) head.push(`\\title "${o.title.replace(/["\\]/g, '')}"`);
  if (o.bpm) head.push(`\\tempo ${Math.round(o.bpm)}`);
  head.push('.');
  head.push(`\\track "${r.inst === 'bass' ? 'Bass' : 'Guitar'}"`);
  head.push('\\staff {tabs}');
  head.push(`\\tuning (${[...r.tuning].reverse().map(texPitch).join(' ')})`);
  if (r.capo) head.push(`\\capo ${r.capo}`);
  head.push(`\\ts ${o.num ?? r.cells} ${r.den}`);
  const placed = r.notes.map((n) => ({ n, p: riffPlace(r, n) })).filter((x): x is Placed => !!x.p);
  const bars: string[] = [];
  for (let b = 0; b < Math.max(1, r.bars); b++) {
    const a = b * barTicks;
    const z = a + barTicks;
    const inBar = placed.filter(({ n }) => n.start >= a && n.start < z).map((x) => ({ ...x, n: { ...x.n, start: x.n.start - a } }));
    bars.push(segsToTex(segmentBar(inBar, barTicks, r.den)));
  }
  return head.join('\n') + '\n' + bars.join(' |\n');
}
