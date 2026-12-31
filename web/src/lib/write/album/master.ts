// Mastering: what makes an album's songs belong together. Every song's
// latest mixdown is listened to, then given a level, a nudge of tone where
// it's far from the rest, and a limiter, all by rule. What's kept is the
// recipe (a few numbers on the album's track), never another audio file:
// the mixdown stays as it is, and the master is made from both whenever
// it's played or exported, the same every time. Pure; sound.worker.ts runs
// the audio half off the page.

import { biquad } from '../studio/fx';
import { fromDb, limit, loudnessOf, toDb, truePeak } from '../studio/loudness';
import { clipping, octaves } from '../studio/sound';
import type { Album, AlbumFinish, AlbumTrack, Heard, MasterResult, TrackFinish } from './types';

export type LoudChoice = AlbumFinish['loudness'];

/** How loud the album is. The number is plain in the app; the words come first. */
export const LOUDNESS: { id: LoudChoice; label: string; lufs: number | null; note: string }[] = [
  { id: 'gentle', label: 'Gentle', lufs: -16, note: 'Room to breathe. Suits quiet, acoustic records.' },
  { id: 'even', label: 'Even', lufs: -14, note: 'What streaming services play everything at. Nothing gets squashed to get there.' },
  { id: 'loud', label: 'Loud', lufs: -11, note: 'Closer to a loud rock record. Peaks are held down more, so it’s less punchy.' },
  { id: 'asis', label: 'As mixed', lufs: null, note: 'Your mixdowns as they are. Only peaks that would distort are brought down.' },
];
export const FINISH: AlbumFinish = { loudness: 'even', quiet: true, tone: true };
/** True peak: some room for what an MP3 or a streaming service adds. */
export const CEILING = -1;
/** The most a limiter takes off before it's heard working. */
export const MOST_LIMITING = 5;
/** Seconds of quiet after a song, unless the person says. */
export const GAP = 2;

const round = (v: number, k = 100) => Math.round(v * k) / k;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export const albumFinish = (a: Pick<Album, 'finish'>): AlbumFinish => ({ ...FINISH, ...(a.finish ?? {}) });
export const trackFinish = (t: Pick<AlbumTrack, 'finish'>): TrackFinish => t.finish ?? {};

// ---- listening ----

/** What's in a mixdown. */
export function hear(chans: ArrayLike<number>[], rate: number): Heard {
  const len = chans[0].length;
  const lufs = loudnessOf(chans, rate);
  const out: Heard = { lufs: -99, peak: -99, low: 0, high: 0, seconds: round(len / rate, 1000), start: 0, end: round(len / rate, 1000), cut: false, clips: 0 };
  if (!Number.isFinite(lufs)) return out;
  out.lufs = round(lufs);
  out.peak = round(toDb(truePeak(chans)));
  const b = octaves(chans, rate);
  const mean = (...k: number[]) => 10 * Math.log10(k.reduce((n, i) => n + 10 ** (b[i] / 10), 0) / k.length);
  const mid = mean(3, 4, 5);
  out.low = round(mean(0, 1) - mid);
  out.high = round(mean(6, 7) - mid);
  // Where the sound starts and stops: a hundredth of a second at a time, 55 under how loud it is.
  const step = Math.round(rate / 100);
  const floor = fromDb(lufs - 45);
  const loud = (k: number) => {
    const to = Math.min(len, (k + 1) * step);
    for (const c of chans) for (let i = k * step; i < to; i++) if (Math.abs(c[i]) > floor) return true;
    return false;
  };
  const n = Math.ceil(len / step);
  let a = 0;
  while (a < n && !loud(a)) a++;
  let z = n - 1;
  while (z > a && !loud(z)) z--;
  out.start = round((a * step) / rate, 1000);
  out.end = round(Math.min(len, (z + 1) * step) / rate, 1000);
  // Still going strong when it stops: cut off, not ended.
  let last = 0;
  for (const c of chans) for (let i = Math.max(0, (z - 4) * step); i < Math.min(len, (z + 1) * step); i++) last = Math.max(last, Math.abs(c[i]));
  out.cut = toDb(last) > lufs - 6;
  out.clips = Math.min(9999, clipping(chans, rate).times);
  return out;
}

// ---- deciding ----

export interface Recipe {
  /** Aimed at, LUFS; null: as mixed. */
  target: number | null;
  /** Shelves, dB. */
  low: number;
  high: number;
}

/** How full a song is meant to be, 1 (sparse) to 5: planned on the album, else from its arrangement. */
export const energyOf = (t: AlbumTrack): number | null => t.energy ?? t.song?.facts?.energy ?? null;

/** LU under the album's level for a song meant to be quiet. */
export const quieter = (energy: number | null) => (energy === null ? 0 : round(clamp((3 - energy) * 1.5, 0, 3), 10));

export const targetOf = (f: AlbumFinish, t: AlbumTrack): number | null => {
  const all = LOUDNESS.find((l) => l.id === f.loudness)!.lufs;
  return all === null ? null : round(all - (f.quiet ? quieter(energyOf(t)) : 0) + (trackFinish(t).nudge ?? 0));
};

const median = (l: number[]) => {
  const s = [...l].sort((a, b) => a - b);
  const h = s.length >> 1;
  return !s.length ? 0 : s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
};

/** Half of what a song's tone is off the album's middle by, once it's past 2 dB, and never more than 2. */
export const toneFix = (mine: number, all: number[]): number => {
  if (all.length < 3) return 0;
  const off = mine - median(all);
  return Math.abs(off) <= 2 ? 0 : round(clamp(-off / 2, -2, 2), 10);
};

export function recipeFor(f: AlbumFinish, t: AlbumTrack, heard: Heard, all: Heard[]): Recipe {
  const tone = f.tone && f.loudness !== 'asis';
  return { target: targetOf(f, t), low: tone ? toneFix(heard.low, all.map((h) => h.low)) : 0, high: tone ? toneFix(heard.high, all.map((h) => h.high)) : 0 };
}

/** The settings a master was made with: when these or the mixdown change, it's out of date. */
export const settingsKey = (f: AlbumFinish, t: AlbumTrack) => `${targetOf(f, t) ?? 'asis'}|${f.tone && f.loudness !== 'asis' ? 'tone' : ''}`;

export type MasterState = 'none' | 'no-mix' | 'old-mix' | 'old-settings' | 'ok';
export function masterState(f: AlbumFinish, t: AlbumTrack): MasterState {
  const mix = t.song?.mix;
  if (!mix) return 'no-mix';
  const m = t.master;
  if (!m?.result) return 'none';
  if (m.mix !== mix.uid) return 'old-mix';
  return m.result.key === settingsKey(f, t) ? 'ok' : 'old-settings';
}

// ---- making it ----

/** The level, tone and limiter on a whole mixdown, in place. */
export function makeMaster(chans: Float32Array[], rate: number, r: Recipe): Omit<MasterResult, 'key' | 'at'> {
  const all = (g: number) => {
    if (g !== 1) for (const c of chans) for (let i = 0; i < c.length; i++) c[i] *= g;
  };
  const ceiling = fromDb(CEILING);
  let gain = 0;
  let most = 0;
  let share = 0;
  if (r.target === null) {
    const over = toDb(truePeak(chans)) - CEILING;
    if (over > 0) all(fromDb((gain = -over)));
  } else {
    for (const c of chans) {
      if (r.low) biquad(c, rate, 'low', 150, 0.7, r.low);
      if (r.high) biquad(c, rate, 'high', 4500, 0.7, r.high);
    }
    // Up to the target, as far as the limiter can go unheard; then what limiting took off the loudness, once or twice more.
    let room = Infinity;
    for (let n = 0; n < 3; n++) {
      const now = loudnessOf(chans, rate);
      if (!Number.isFinite(now)) break;
      if (!n) room = CEILING - toDb(truePeak(chans)) + MOST_LIMITING;
      const g = Math.min(r.target - now, room - gain);
      if (n && g < 0.15) break;
      gain += g;
      all(fromDb(g));
      const l = limit(chans, rate, ceiling);
      most += l.most;
      share = Math.max(share, l.share);
    }
  }
  const lufs = loudnessOf(chans, rate);
  return { gain: round(gain), low: r.low, high: r.high, lufs: Number.isFinite(lufs) ? round(lufs) : -99, peak: round(Math.max(-99, toDb(truePeak(chans)))), limited: round(most, 10), share: round(share, 1000) };
}

/** A piece of a song as its master has it, near enough to hear how it sits: the numbers kept, without measuring the whole again. */
export function edge(chans: Float32Array[], rate: number, r: Pick<MasterResult, 'gain' | 'low' | 'high'>): void {
  for (const c of chans) {
    if (r.low) biquad(c, rate, 'low', 150, 0.7, r.low);
    if (r.high) biquad(c, rate, 'high', 4500, 0.7, r.high);
    for (let i = 0, g = fromDb(r.gain); i < c.length; i++) c[i] *= g;
  }
  limit(chans, rate, fromDb(CEILING));
}

/** Where a song starts and stops in its mixdown, and its fades, seconds. */
export interface Shape {
  from: number;
  to: number;
  fadeIn: number;
  fadeOut: number;
  /** Quiet after it. */
  gap: number;
}
export function shapeOf(t: Pick<AlbumTrack, 'finish'>, h: Pick<Heard, 'seconds' | 'start' | 'end' | 'cut'>, last = false): Shape {
  const f = trackFinish(t);
  const to = clamp(f.end ?? h.end + 0.15, 0.1, h.seconds);
  const from = clamp(f.start ?? h.start - 0.05, 0, Math.max(0, to - 0.1));
  const len = to - from;
  const fadeOut = Math.min(len, f.fade_out ?? (h.cut || f.end !== undefined ? 0.4 : 0.05));
  return { from: round(from, 1000), to: round(to, 1000), fadeIn: Math.min(len - fadeOut, f.fade_in ?? 0.01), fadeOut, gap: last ? 0 : (f.gap ?? GAP) };
}
/** Seconds it runs for in the exported file, the quiet after it counted. */
export const lengthOf = (s: Shape) => s.to - s.from + s.gap;

/** Cut to its shape: new arrays, with the quiet after it on the end. */
export function shaped(chans: ArrayLike<number>[], rate: number, s: Shape): Float32Array<ArrayBuffer>[] {
  const at = Math.round(s.from * rate);
  const n = Math.max(1, Math.round(s.to * rate) - at);
  const fi = Math.min(n, Math.round(s.fadeIn * rate));
  const fo = Math.min(n, Math.round(s.fadeOut * rate));
  return chans.map((c) => {
    const out = new Float32Array(n + Math.round(s.gap * rate));
    for (let i = 0; i < n; i++) {
      let g = 1;
      if (i < fi) g = Math.sin((Math.PI / 2) * ((i + 0.5) / fi)) ** 2;
      if (n - i <= fo) g *= Math.sin((Math.PI / 2) * ((n - i - 0.5) / fo)) ** 2;
      out[i] = (c[at + i] ?? 0) * g;
    }
    return out;
  });
}

// ---- which ones stick out ----

/** Plain reasons a song doesn't sit with the rest, the clearest first. */
export function sticksOut(f: AlbumFinish, t: AlbumTrack, all: AlbumTrack[]): string[] {
  const h = t.master?.heard;
  const r = t.master?.result;
  if (!h) return [];
  const out: string[] = [];
  const dB = (v: number) => `${Math.round(Math.abs(v))} dB`;
  if (h.lufs <= -99) return ['There’s nothing to hear in its mixdown'];
  if (h.clips > 20) out.push('Its mixdown is distorted: the tops of its waves are cut off. Turn the master down in its mix, or put the limiter on, and mix it down again');
  if (r) {
    const target = targetOf(f, t);
    if (target !== null && r.lufs < target - 0.7) out.push(`${dB(target - r.lufs)} quieter than it should be: a few loud peaks stop it going higher. Evening out its loudest part in the mix would help`);
    else if (r.limited > 3.5) out.push('Its peaks are held down a lot. If it sounds flat, turn the loudest part down in its mix');
  }
  const others = all.filter((x) => x !== t && x.master?.heard && x.master.heard.lufs > -99).map((x) => x.master!.heard!);
  if (others.length >= 2) {
    // What's left once it's been nudged.
    const low = h.low + (r?.low ?? 0) - median(others.map((o) => o.low));
    const high = h.high + (r?.high ?? 0) - median(others.map((o) => o.high));
    if (low > 4) out.push(`Boomier than the rest: ${dB(low)} more low end`);
    else if (low < -5) out.push(`Thinner than the rest: ${dB(low)} less low end`);
    if (high > 4) out.push(`Brighter than the rest: ${dB(high)} more top end`);
    else if (high < -5) out.push(`Duller than the rest: ${dB(high)} less top end`);
    if (f.loudness === 'asis') {
      const loud = h.lufs - median(others.map((o) => o.lufs));
      if (Math.abs(loud) > 2.5) out.push(`${dB(loud)} ${loud > 0 ? 'louder' : 'quieter'} than the rest`);
    }
  }
  if (h.cut && trackFinish(t).fade_out === undefined) out.push('It stops suddenly. A fade has been added; give it a longer one if that’s not enough');
  return out;
}

/** What was done to a song, in a few plain words. */
export function didText(r: MasterResult): string {
  const out: string[] = [];
  const d = (v: number) => `${Math.abs(v).toFixed(1).replace(/\.0$/, '')} dB`;
  if (Math.abs(r.gain) >= 0.2) out.push(`${r.gain > 0 ? 'up' : 'down'} ${d(r.gain)}`);
  if (r.low) out.push(`${r.low > 0 ? 'more' : 'less'} low end`);
  if (r.high) out.push(`${r.high > 0 ? 'more' : 'less'} top end`);
  if (r.limited >= 0.5) out.push(`peaks held down up to ${d(r.limited)}`);
  return out.join(', ') || 'left as it was';
}
