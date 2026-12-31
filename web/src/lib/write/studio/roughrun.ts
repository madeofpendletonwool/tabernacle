// Making a rough mix (roughmix.ts decides): each part is rendered by itself
// through the studio's own graph and listened to in a worker, one at a time,
// so the song's recordings are never all in memory. Then half a minute of
// it, as it was and as it would be, to compare at the same loudness.

import type { JamSource } from '../jam/engine.svelte';
import { partSettings } from '../jam/plan';
import type { DraftStructure, MixSettings, PartName } from '../types';
import type { SoundSetup } from '../album/types';
import { audible, faderGain, gainDb, MIX } from './fx';
import { Cancelled, Listener } from './listener';
import { fromDb } from './loudness';
import { type MixJob, renderMix, stemsOf } from './mixdown';
import { type Place, playPieces, trackName } from './place';
import { busiest, decide, firstPass, type PartIn, type Result, type TrackIn } from './roughmix';
import type { Clipping, Sound } from './sound';

const RATE = 48000;

export interface RoughJob {
  source: JamSource;
  place: Place;
  /** A take's audio at the rate it was recorded; null: it can't be had. */
  audio: (take: string) => Promise<AudioBuffer | null>;
  templates: SoundSetup[];
  all?: boolean;
  signal: AbortSignal;
  progress: (what: string, share: number) => void;
}

export interface Rough {
  result: Result;
  /** The same stretch both ways, equally loud. */
  compare: { before: Float32Array<ArrayBuffer>[]; after: Float32Array<ArrayBuffer>[]; rate: number; from: number } | null;
}

/** Parts rendered side by side: rendering is most of the wait, and each has a thread of its own. One on a phone, for its memory. */
function lanes(): number {
  const { hardwareConcurrency: cores = 1, deviceMemory: gb } = navigator as Navigator & { deviceMemory?: number };
  return cores < 8 || (gb ?? 8) < 4 ? 1 : gb && gb >= 8 ? 3 : 2;
}
/** Every one, `n` at a time, answers in order. */
async function each<T, R>(list: T[], n: number, f: (x: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  let next = 0;
  const lane = async () => {
    while (next < list.length) {
      const i = next++;
      out[i] = await f(list[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, lane));
  return out;
}

/** Decoded audio kept from one pass for the next, as long as there isn't too much of it. */
class Kept {
  private map = new Map<string, AudioBuffer>();
  private size = 0;
  constructor(
    private get: RoughJob['audio'],
    private most = 250e6,
  ) {}
  async of(takes: Set<string>) {
    const out = new Map<string, AudioBuffer>();
    let missing = 0;
    for (const u of takes) {
      const b = this.map.get(u) ?? (await this.get(u).catch(() => null));
      if (!b) {
        missing++;
        continue;
      }
      out.set(u, b);
      const bytes = b.length * b.numberOfChannels * 4;
      if (!this.map.has(u) && this.size + bytes < this.most) {
        this.map.set(u, b);
        this.size += bytes;
      }
    }
    return { audio: (u: string) => out.get(u), buffers: out, missing };
  }
}

export async function roughMix(j: RoughJob): Promise<Rough> {
  const listener = new Listener();
  const wide = lanes();
  const stop = () => listener.close();
  j.signal.addEventListener('abort', stop);
  const check = () => {
    if (j.signal.aborted) throw new Cancelled();
  };
  try {
    const st = j.source.structure;
    const kept = new Kept(j.audio);
    const tracks = st.tracks ?? [];
    const jobs = tracks.filter((t) => !t.mute && playPieces(t, j.place).length);
    const parts = stemsOf(st, withoutSolo(st).jam).flatMap((s) => ('part' in s.only ? [s.only.part] : []));
    let done = 0;
    const steps = jobs.length * 3 + parts.length + 2;
    const step = (what: string) => {
      check();
      j.progress(what, done++ / steps);
    };
    const render = async (s: DraftStructure, only: MixJob['only'], audio: MixJob['audio'], range?: [number, number]) => {
      const r = await renderMix({ source: { ...j.source, structure: s }, jam: s.jam, audio, rate: RATE, only, range, bare: true });
      check();
      return r.chans;
    };
    const with1 = (t: NonNullable<DraftStructure['tracks']>[number]): DraftStructure => ({ ...st, tracks: tracks.map((x) => (x.id === t.id ? t : x)) });

    // ---- each part as it was recorded ----
    const heard = await each(tracks, wide, async (t, i): Promise<TrackIn> => {
      if (!jobs.includes(t)) return { id: t.id, dry: null };
      step(`Listening to ${trackName(t, i)}`);
      const pieces = playPieces(t, j.place);
      const k = await kept.of(new Set(pieces.map((p) => p.take)));
      check();
      let clip: Clipping = { times: 0, first: Infinity };
      let stereo = false;
      for (const [u, b] of k.buffers) {
        const mine = pieces.filter((p) => p.take === u);
        const chans = Array.from({ length: b.numberOfChannels }, (_, c) => b.getChannelData(c).slice());
        stereo ||= chans.length > 1 && chans[0].some((v, n) => Math.abs(v - chans[1][n]) > 1e-4);
        const found = await listener.ask({ type: 'clipping', chans, rate: b.sampleRate, spans: mine.map((p): [number, number] => [p.at, p.at + p.t1 - p.t0]) });
        found.forEach((c, n) => {
          if (!c.times) return;
          clip = { times: clip.times + c.times, first: Math.min(clip.first, mine[n].t0 + c.first - mine[n].at) };
        });
      }
      const { mute: _m, solo: _s, ...bare } = t;
      const dry = { ...bare, vol: 1, pan: 0, fx: t.fx?.amp?.on ? { amp: t.fx.amp } : undefined };
      const sound = k.buffers.size ? await listener.ask({ type: 'sound', chans: await render(with1(dry), { track: t.id }, k.audio), rate: RATE }) : null;
      return { id: t.id, dry: sound, clip: clip.times ? clip : undefined, stereo, missing: k.missing };
    });
    const band: PartIn[] = (await each(parts, wide, async (p) => {
      step('Listening to the backing band');
      const s: DraftStructure = { ...st, tracks: [], jam: { ...st.jam!, parts: { ...st.jam?.parts, [p]: { ...partSettings(st.jam, p), vol: 1 } } } };
      return { part: p, sound: await listener.ask({ type: 'sound', chans: await render(s, { part: p }, () => undefined), rate: RATE }) };
    })).filter((p) => Number.isFinite(p.sound.lufs));

    // ---- again, through what it's going to have ----
    const o = { all: j.all, templates: j.templates };
    const first = firstPass(st, heard, band, o);
    const wet = new Map<string, Sound>();
    await each(first.tracks, wide, async (t) => {
      step(`Setting up ${trackName(t, tracks.findIndex((x) => x.id === t.id))}`);
      const k = await kept.of(new Set(playPieces(t, j.place).map((p) => p.take)));
      wet.set(t.id, await listener.ask({ type: 'sound', chans: await render(with1(t), { track: t.id }, k.audio), rate: RATE }));
    });
    const result = decide(st, first, heard, wet, band, o);
    if (result.nothing) return { result, compare: null };

    // ---- the fullest half minute, both ways ----
    const next = structuredClone(st);
    result.apply(next);
    const [a, b] = busiest([...wet.values(), ...band.map((p) => p.sound)]);
    const { map } = j.place;
    const from = Math.min(map.length - 1, map.positionAt(a).bar);
    let to = from + 1;
    while (to < map.length && map.secondsAt(to) < b) to++;
    const n = Math.ceil((map.secondsAt(to) - map.secondsAt(from) + 0.3) * RATE);
    const both = [st, next].map((s) => ({ s, heard: heardIn(s), sum: [new Float32Array(n), new Float32Array(n)] }));
    const add = (sum: Float32Array[], chans: Float32Array[]) => sum.forEach((c, i) => chans[i].forEach((v, k) => k < c.length && (c[k] += v)));
    await each(tracks, wide, async (t) => {
      if (!both.some((x) => x.heard.tracks.has(t.id))) return;
      step('Mixing a bit of it, before and after');
      const k = await kept.of(new Set(playPieces(t, j.place).map((p) => p.take)));
      for (const x of both) if (x.heard.tracks.has(t.id)) add(x.sum, await renderBit(x.s, { track: t.id }, k.audio));
    });
    async function renderBit(s: DraftStructure, only: MixJob['only'], audio: MixJob['audio']) {
      const r = await renderMix({ source: { ...j.source, structure: s }, jam: s.jam, audio, rate: RATE, only, range: [from, to], tail: 0.3, bare: true });
      check();
      return r.chans;
    }
    step('Mixing a bit of it, before and after');
    const out: { chans: Float32Array<ArrayBuffer>[]; lufs: number }[] = [];
    for (const x of both) {
      if (x.heard.band) add(x.sum, await renderBit({ ...x.s, tracks: [] }, undefined, () => undefined));
      const m: MixSettings = x.s.mix ?? MIX;
      out.push(await listener.ask({ type: 'master-bus', chans: x.sum, rate: RATE, gain: Math.max(-120, gainDb(faderGain(m.vol))), limiter: m.limiter }));
    }
    // The louder one down to the other: louder always sounds better.
    const low = Math.min(...out.map((x) => x.lufs));
    if (Number.isFinite(low)) for (const x of out) for (const c of x.chans) for (let i = 0, g = fromDb(low - x.lufs); i < c.length; i++) c[i] *= g;
    j.progress('', 1);
    return { result, compare: Number.isFinite(low) ? { before: out[0].chans, after: out[1].chans, rate: RATE, from: map.secondsAt(from) } : null };
  } finally {
    j.signal.removeEventListener('abort', stop);
    listener.close();
  }
}

const withoutSolo = (st: DraftStructure): DraftStructure => {
  if (!st.jam?.parts) return st;
  return { ...st, jam: { ...st.jam, parts: Object.fromEntries(Object.entries(st.jam.parts).map(([k, p]) => [k as PartName, { ...p, solo: undefined }])) } };
};

/** What's heard with the mixer as it is. */
function heardIn(st: DraftStructure): { tracks: Set<string>; band: boolean } {
  const partSolo = Object.values(st.jam?.parts ?? {}).some((p) => p?.solo);
  const on = audible(st.tracks ?? [], partSolo);
  return { tracks: new Set((st.tracks ?? []).filter((_, i) => on[i]).map((t) => t.id)), band: partSolo || !(st.tracks ?? []).some((t) => t.solo) };
}
