// The bounce: the jam, the tracks and their effects through the same graph
// as live playback, rendered faster than it plays. The graph's own delay is
// measured (graph.ts) and cut off the front, so the file's first sample is
// the song's first moment, and what was recorded lands where it's heard.

import type { JamExtra, JamSource } from '../jam/engine.svelte';
import { renderFed, scheduleSong } from '../jam/engine.svelte';
import { partGains, PART_LABELS, tempoMapOf, timeline } from '../jam/plan';
import { type DraftStructure, type JamSettings, PARTS, type PartName, type Track } from '../types';
import { audible, MIX } from './fx';
import { type AudioOf, makeMaster, measureTracks, mixLate, TrackPlayer } from './graph';
import { audioEnd, placeOf, playPieces, trackName } from './place';
import { wavParts } from './wavout';

export const MAX_MIX_SECONDS = 12 * 60;

export interface MixJob {
  source: JamSource;
  jam: JamSettings | undefined;
  audio: AudioOf;
  rate: number;
  /** Timeline bars [from, to): a loop; else the whole song. */
  range?: [number, number];
  /** One thing by itself, ignoring mutes: a part of the jam or a track (stems). */
  only?: { part: PartName } | { track: string };
  /**
   * Without the master (its fader and limiter), to listen to rather than
   * keep. The limiter is a worklet, and a browser runs those of every
   * render on one thread: without it, parts render side by side.
   */
  bare?: boolean;
  /** 0..1 as it renders. */
  progress?: (x: number) => void;
  /** Seconds after the end for echoes. */
  tail?: number;
}

export interface Rendered {
  chans: Float32Array<ArrayBuffer>[];
  rate: number;
  seconds: number;
}

export async function renderMix(j: MixJob): Promise<Rendered> {
  const st: DraftStructure = j.source.structure;
  const tl = timeline(st, j.source.timeSig, j.source.bpm);
  if (!tl.length) throw new Error('There’s nothing to mix down yet.');
  const map = tempoMapOf(tl);
  const place = placeOf(tl, map);
  const { only } = j;
  // For a stem only what it needs is built: a strip costs the same silent or not.
  const all = (st.tracks ?? []).filter((t) => !only || ('track' in only && t.id === only.track));
  const { rate } = j;
  const [from, to0] = j.range ?? [0, tl.length];
  let to = to0;
  // Recordings that ring on past the last bar are heard out.
  if (!j.range) while (map.secondsAt(to) < audioEnd(st, place) - 0.01 && to < tl.length + 256) to++;
  const start = map.secondsAt(from);
  const seconds = map.secondsAt(to) - start + (j.tail ?? 2);
  if (seconds > MAX_MIX_SECONDS) throw new Error(`That’s over ${MAX_MIX_SECONDS / 60} minutes: loop a part of it and mix that down.`);
  await measureTracks(rate, all);
  const pad = 0.1;
  const skip = Math.round((pad + mixLate(rate, !j.bare)) * rate);
  const frames = Math.ceil(seconds * rate);
  const ctx = new OfflineAudioContext(2, skip + frames, rate);
  const master = j.bare ? null : await makeMaster(ctx);
  master?.output.connect(ctx.destination);
  const input = master?.input ?? ctx.destination;
  // A stem is before the master: its fader and limiter are for the whole.
  const mix = only ? { vol: 1, limiter: false } : (st.mix ?? MIX);
  master?.set(mix, 0);
  const player = new TrackPlayer(ctx, input, j.audio);
  const partSolo = Object.values(j.jam?.parts ?? {}).some((p) => p?.solo);
  const heard = only ? all.map(() => true) : audible(all, partSolo);
  player.setTracks(all, heard, 0, true);
  player.setPieces(new Map(all.map((t, i) => [t.id, heard[i] ? playPieces(t, place) : []])));
  const extra: JamExtra = {
    input,
    cell: (time, sec, dur, bpm) => {
      player.setTempo(bpm, time);
      player.cell(time, sec, dur);
    },
    soloed: () => !only && all.some((t) => t.solo),
    end: () => 0,
    stop: () => {},
  };
  const jam: JamSettings | undefined =
    only && 'part' in only && j.jam ? { ...j.jam, click: false, parts: { ...j.jam.parts, [only.part]: { ...j.jam.parts?.[only.part], mute: undefined, solo: undefined } } } : j.jam ? { ...j.jam, click: false } : undefined;
  const feed = scheduleSong(ctx, j.source, jam, { from, to, at: pad, extra, ...(only ? ('part' in only ? { only: only.part } : { parts: false }) : {}) });
  const length = (skip + frames) / rate;
  const timer = setInterval(() => j.progress?.(Math.min(1, ctx.currentTime / length)), 250);
  const buf = await renderFed(ctx, feed).finally(() => clearInterval(timer));
  const chans = [0, 1].map((c) => buf.getChannelData(c).slice(skip, skip + frames) as Float32Array<ArrayBuffer>);
  // The end faded over its last tenth, in case something still rings.
  const n = Math.min(frames, Math.round(rate * 0.1));
  for (const c of chans) for (let i = 0; i < n; i++) c[frames - 1 - i] *= i / n;
  return { chans, rate, seconds };
}

/** What stems there are: each part that plays, and each track with something on it. */
export function stemsOf(st: DraftStructure, jam: JamSettings | undefined): { name: string; only: NonNullable<MixJob['only']> }[] {
  const gains = partGains({ ...(jam ?? { count_in: 0, click: false, fills: true, parts: {} }) } as JamSettings);
  const riff = st.sections.some((s) => s.riffs?.some((r) => r.notes.length));
  const out: { name: string; only: NonNullable<MixJob['only']> }[] = [];
  (st.tracks ?? []).forEach((t: Track, i) => {
    if (t.regions.length && !t.mute) out.push({ name: trackName(t, i), only: { track: t.id } });
  });
  for (const p of PARTS) if (gains[p] > 0 && (p !== 'riff' || riff)) out.push({ name: `Jam ${PART_LABELS[p].toLowerCase()}`, only: { part: p } });
  return out;
}

export const peakOf = (chans: Float32Array[]) => {
  let top = 0;
  for (const c of chans) for (const v of c) top = Math.max(top, Math.abs(v));
  return top;
};

/** Every stem as WAV in one zip, one rendered at a time (they all start at the song's start, so they line up in any DAW). */
export async function stemsZip(job: MixJob, bits: 16 | 24, progress: (done: number, of: number, name: string) => void): Promise<Blob> {
  const { Zip, ZipPassThrough } = await import('fflate');
  const stems = stemsOf(job.source.structure, job.jam);
  if (!stems.length) throw new Error('Nothing to export: every part is muted.');
  const parts: BlobPart[] = [];
  let failed: Error | null = null;
  const zip = new Zip((e, data) => {
    if (e) failed = e;
    else parts.push(Uint8Array.from(data));
  });
  let n = 0;
  for (const [i, s] of stems.entries()) {
    progress(i, stems.length, s.name);
    const r = await renderMix({ ...job, only: s.only });
    // A part that never plays (its pattern's off) gets no file.
    if (peakOf(r.chans) < 1e-5) continue;
    const f = new ZipPassThrough(`${String(++n).padStart(2, '0')} ${fileName(s.name)}.wav`);
    zip.add(f);
    const wav = wavParts(r.chans, r.rate, bits);
    wav.forEach((p, k) => f.push(p, k === wav.length - 1));
  }
  zip.end();
  if (!n) throw new Error('Nothing to export: it’s all silent.');
  if (failed) throw failed;
  progress(stems.length, stems.length, '');
  return new Blob(parts, { type: 'application/zip' });
}

export const fileName = (s: string) => s.replace(/[\\/:*?"<>|]+/g, '').trim() || 'mix';
