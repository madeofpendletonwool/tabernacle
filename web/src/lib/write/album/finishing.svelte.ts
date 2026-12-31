// Finishing an album, one song at a time: mastering it (master.ts), hearing
// the joins, and making its files (export.ts). Only one song's audio is in
// memory at once. Whatever's done is kept as it goes: a master's numbers on
// the server, encoded files on this device. So stopping, or closing the
// tab, costs the song it was on and no more, and carrying on is the same
// button again. It goes on while other pages of the app are open.

import { write } from '../../api';
import { auth } from '../../auth.svelte';
import { TakeFiles } from '../studio/files';
import { Cancelled, Listener } from '../studio/listener';
import { wavParts } from '../studio/wavout';
import { download } from '../export/files';
import { albumApi } from './api';
import { albums } from './albums.svelte';
import { audioKey, fileNameOf, type Format, going, lyricsOf, MOST_BYTES, ratesThatFit, safeName, sheet } from './export';
import { trackTitle } from './goal';
import { albumFinish, lengthOf, masterState, recipeFor, settingsKey, type Shape, shaped, shapeOf, targetOf } from './master';
import { flacTagged, id3, type Tags, wavHead, wavTail } from './tags';
import type { Album, AlbumTrack } from './types';
import { crcOf, type ZipEntry, zipOf } from './zip';

export const RATE = 48000;
const FOLDER = 'finish';
/** Made files are kept this long in case they're wanted again. */
const KEEP = 3 * 86_400_000;
type Chans = Float32Array<ArrayBuffer>[];

export interface Job {
  what: 'master' | 'export' | 'pick';
  text: string;
  /** 0..1 */
  share: number;
}
export interface Wants {
  formats: Format[];
  sheet: boolean;
}
export interface Made {
  name: string;
  size: number;
  seconds: number;
  /** The pick: its rate. */
  kbps?: number;
  left?: string[];
}

const flag = (uid: number) => `tbn-finish-${uid}`;
const jobKey = (album: number) => `tbn-finish-job-${auth.user?.id ?? 0}-${album}`;
let store: { user: number; files: TakeFiles } | null = null;
/** `again`: with a new worker. */
function files(again = false): TakeFiles {
  const user = auth.user!.id;
  if (store?.user !== user || again) {
    store?.files.close();
    store = { user, files: new TakeFiles(user, FOLDER) };
  }
  localStorage.setItem(flag(user), String(Date.now()));
  return store.files;
}
/** Signed out: nothing of theirs stays (it can all be made again). */
export async function leaveFinish(uid: number) {
  for (const f of open.values()) f.stop();
  open.clear();
  const f = store?.user === uid ? store.files : new TakeFiles(uid, FOLDER);
  store = null;
  await f.wipe().catch(() => {});
  f.close();
  localStorage.removeItem(flag(uid));
  for (const k of Object.keys(localStorage)) if (k.startsWith(`tbn-finish-job-${uid}-`)) localStorage.removeItem(k);
}

const open = new Map<number, Finishing>();
export function finishing(album: number): Finishing {
  let f = open.get(album);
  if (!f) open.set(album, (f = new Finishing(album)));
  return f;
}

async function fetchMix(t: AlbumTrack, signal?: AbortSignal): Promise<Chans> {
  const res = await fetch(t.song!.mix!.url, { signal });
  if (!res.ok) throw new Error(`The mixdown of ${trackTitle(t)} couldn’t be fetched.`);
  const raw = await res.arrayBuffer();
  const buf = await new OfflineAudioContext(2, 1, RATE).decodeAudioData(raw).catch(() => {
    throw new Error(`The mixdown of ${trackTitle(t)} can’t be played here.`);
  });
  if (signal?.aborted) throw new Cancelled();
  // The decoder's own arrays, not copies: they're handed on to a worker, and gone from here.
  const left = buf.getChannelData(0);
  return [left, buf.numberOfChannels > 1 ? buf.getChannelData(1) : left.slice()];
}

export class Finishing {
  job = $state.raw<Job | null>(null);
  error = $state('');
  made = $state.raw<Made | null>(null);
  /** Bytes of made files on this device. */
  kept = $state(0);
  /** An export that was cut short. */
  halted = $state.raw<Wants | null>(null);
  private abort: AbortController | null = null;
  private listener: Listener | null = null;
  readonly id: number;

  constructor(id: number) {
    this.id = id;
    try {
      this.halted = JSON.parse(localStorage.getItem(jobKey(id)) ?? 'null');
    } catch {}
    const at = Number(localStorage.getItem(flag(auth.user?.id ?? 0)));
    if (at && Date.now() - at > KEEP) void this.clear();
    else if (at) void this.weigh();
  }

  private get album(): Album {
    const a = albums.get(this.id);
    if (!a) throw new Error('This album isn’t here any more.');
    return a;
  }
  private async weigh() {
    const f = files();
    const names = await f.list().catch(() => []);
    this.kept = (await Promise.all(names.map((n) => f.size(n)))).reduce((n, s) => n + s, 0);
  }
  async clear() {
    if (this.job) return;
    await files().wipe();
    this.kept = 0;
    this.drop();
  }
  private drop() {
    this.halted = null;
    localStorage.removeItem(jobKey(this.id));
  }
  stop() {
    this.abort?.abort();
    this.listener?.close();
  }

  /** One job at a time, in one tab. */
  private async run(what: Job['what'], f: (step: (text: string, share: number) => void, signal: AbortSignal) => Promise<void>) {
    if (this.job) return;
    this.error = '';
    this.made = null;
    const abort = (this.abort = new AbortController());
    this.listener = new Listener();
    this.job = { what, text: 'Getting ready', share: 0 };
    const step = (text: string, share: number) => {
      if (abort.signal.aborted) throw new Cancelled();
      this.job = { what, text, share };
    };
    const work = async () => f(step, abort.signal);
    try {
      if (!navigator.locks) await work();
      else
        await navigator.locks.request(`tbn-finish-${this.id}`, { ifAvailable: true }, async (l) => {
          if (!l) throw new Error('This album is being finished in another tab.');
          await work();
        });
    } catch (e) {
      if (!abort.signal.aborted && !(e instanceof Cancelled)) this.error = (e as Error).message;
    }
    this.listener.close();
    this.listener = null;
    this.job = null;
  }

  /**
   * A new worker for every song: ending one gives its memory back at once,
   * where waiting for it to be tidied up would add a song's worth each time.
   */
  private fresh(): Listener {
    this.listener?.close();
    return (this.listener = new Listener());
  }

  // ---- mastering ----

  /** The ones that need it; `all`: every one, from how the album stands now. */
  master = (all = false) => this.run('master', (step, signal) => this.masters(step, signal, all));

  private async masters(step: (text: string, share: number) => void, signal: AbortSignal, all = false, upto = 1) {
    const has = (a: Album) => a.tracks.filter((t) => t.song?.mix);
    const f = albumFinish(this.album);
    const deaf = has(this.album).filter((t) => t.master?.mix !== t.song!.mix!.uid);
    const todo = has(this.album)
      .filter((t) => all || masterState(f, t) !== 'ok')
      .map((t) => t.id);
    const steps = deaf.length + todo.length;
    let done = 0;
    // Every song is heard before any is changed: each is set against the rest.
    for (const { id } of deaf) {
      const t = this.album.tracks.find((x) => x.id === id);
      if (!t?.song?.mix) continue;
      step(`Listening to ${trackTitle(t)}`, (done++ / steps) * upto);
      const heard = await this.fresh().ask({ type: 'hear', chans: await fetchMix(t, signal), rate: RATE });
      if (signal.aborted) throw new Cancelled();
      albums.put(await albumApi.patchTrack(this.id, id, { master: { mix: t.song.mix.uid, heard } }));
    }
    for (const id of todo) {
      const a = this.album;
      const t = a.tracks.find((x) => x.id === id);
      const heard = t?.master?.heard;
      if (!t?.song?.mix || !heard || t.master!.mix !== t.song.mix.uid) continue;
      step(`Mastering ${trackTitle(t)}`, (done++ / steps) * upto);
      const now = albumFinish(a);
      const key = settingsKey(now, t);
      const others = has(a).flatMap((x) => (x.master && x.master.heard.lufs > -99 ? [x.master.heard] : []));
      const { result } = await this.fresh().ask({ type: 'master', chans: await fetchMix(t, signal), rate: RATE, recipe: recipeFor(now, t, heard, others) });
      if (signal.aborted) throw new Cancelled();
      albums.put(await albumApi.patchTrack(this.id, id, { master: { mix: t.song.mix.uid, heard, result: { ...result, key, at: new Date().toISOString() } } }));
    }
  }

  /** A song's whole master: the same every time, from its mixdown and the numbers kept. */
  private async audio(t: AlbumTrack, l: Listener, signal?: AbortSignal): Promise<Chans> {
    const r = t.master!.result!;
    const { chans } = await l.ask({ type: 'master', chans: await fetchMix(t, signal), rate: RATE, recipe: { target: targetOf(albumFinish(this.album), t), low: r.low, high: r.high } });
    return chans;
  }

  // ---- files ----

  private async tags(a: Album, t: AlbumTrack, n: number, of: number): Promise<Tags> {
    return { title: trackTitle(t), artist: a.artist || t.song!.artist, album: a.title, track: n, of, year: albumFinish(a).year, ...(await this.cover(a)) };
  }
  private art: { url: string; cover: Uint8Array<ArrayBuffer>; coverSize: [number, number] } | null = null;
  private async cover(a: Album) {
    if (!a.cover) return {};
    if (this.art?.url !== a.cover.url) {
      const res = await fetch(a.cover.url);
      if (!res.ok) throw new Error('The cover couldn’t be fetched.');
      const blob = await res.blob();
      const pic = await createImageBitmap(blob);
      this.art = { url: a.cover.url, cover: new Uint8Array(await blob.arrayBuffer()), coverSize: [pic.width, pic.height] };
      pic.close();
    }
    return { cover: this.art.cover, coverSize: this.art.coverSize };
  }

  export = (w: Wants) =>
    this.run('export', async (step, signal) => {
      localStorage.setItem(jobKey(this.id), JSON.stringify(w));
      this.halted = w;
      let f = files();
      await f.ready;
      await this.masters(step, signal, false, 0.45);
      const a = this.album;
      const list = going(a);
      if (!list.length) throw new Error('No song has a mixdown yet.');
      const shapes = list.map(({ t }, i) => shapeOf(t, t.master!.heard, i === list.length - 1));
      const named = list.map(({ t }, i) => w.formats.map((k) => ({ k, name: `${this.id}-${audioKey(t.song!.mix!.uid, t.master!.result!, shapes[i], k)}` })));
      // What an earlier export of this album left, and this one doesn't use.
      const use = new Set(named.flat().map((x) => x.name));
      for (const n of await f.list()) if (n.startsWith(`${this.id}-`) && !use.has(n)) await f.del(n);
      for (const [i, { t }] of list.entries()) {
        const need = [];
        for (const x of named[i]) if (!(await f.size(x.name))) need.push(x);
        if (!need.length) continue;
        step(`Making the files of ${trackTitle(t)}`, 0.45 + (0.45 * i) / list.length);
        const chans = shaped(await this.audio(t, this.fresh(), signal), RATE, shapes[i]);
        this.fresh();
        await f.finish(chans, RATE, need.map((x) => ({ name: x.name, as: x.k })));
        f = files(true);
        await f.ready;
      }
      const entries: ZipEntry[] = [];
      const folder = safeName(a.artist ? `${a.artist} - ${a.title}` : a.title, 'Album');
      const many = w.formats.length > 1;
      const add = async (name: string, blob: Blob) => {
        entries.push({ name: `${folder}/${name}`, blob, crc: await crcOf(blob, () => signal.aborted && this.gone()) });
      };
      for (const [i, { t, n }] of list.entries()) {
        step('Putting them in one file', 0.9 + (0.1 * i) / list.length);
        const tags = await this.tags(a, t, n, list.length);
        for (const x of named[i]) {
          const body = await f.get(x.name);
          if (!body) throw new Error('A finished file has gone from this device. Try again.');
          await add((many ? `${x.k.toUpperCase()}/` : '') + fileNameOf(n, list.length, tags.title, x.k), await labelled(body, x.k, tags));
        }
      }
      const art = await this.cover(a);
      if (art.cover) await add('cover.jpg', new Blob([art.cover], { type: 'image/jpeg' }));
      const seconds = shapes.map(lengthOf);
      if (w.sheet) {
        const songs = [];
        for (const [i, { t, n }] of list.entries()) {
          step('Writing the track list', 0.99);
          songs.push({ n, title: trackTitle(t), seconds: seconds[i], lyrics: t.song!.written ? lyricsOf((await write.getDraft(t.song!.id)).structure) : '' });
        }
        await add('Track list and lyrics.txt', new Blob([sheet(a, albumFinish(a).year, songs)], { type: 'text/plain' }));
      }
      const zip = zipOf(entries, new Date());
      step('Done', 1);
      download(zip, `${folder}.zip`);
      this.drop();
      this.made = { name: `${folder}.zip`, size: zip.size, seconds: seconds.reduce((n, s) => n + s, 0), left: a.tracks.filter((t) => !list.some((x) => x.t === t)).map(trackTitle) };
      await this.weigh();
    });

  /** The one MP3 to send: the best that fits, checked once it's made. */
  pick = (id: number) =>
    this.run('pick', async (step, signal) => {
      await files().ready;
      await this.masters(step, signal, false, 0.5);
      const a = this.album;
      const list = going(a);
      const x = list.find((o) => o.t.id === id);
      if (!x) throw new Error('That song has no mixdown yet.');
      const tag = id3(await this.tags(a, x.t, x.n, list.length));
      step(`Making the MP3 of ${trackTitle(x.t)}`, 0.6);
      const shape: Shape = shapeOf(x.t, x.t.master!.heard, true);
      const chans = shaped(await this.audio(x.t, this.fresh(), signal), RATE, shape);
      const seconds = chans[0].length / RATE;
      for (const kbps of ratesThatFit(seconds, tag.length)) {
        step(`Making the MP3 of ${trackTitle(x.t)}`, 0.7);
        const blob = new Blob([tag, await files().mp3(chans, RATE, kbps)], { type: 'audio/mpeg' });
        if (blob.size > MOST_BYTES) continue;
        const name = `${safeName(a.artist ? `${a.artist} - ${trackTitle(x.t)}` : trackTitle(x.t))}.mp3`;
        step('Done', 1);
        download(blob, name);
        this.made = { name, size: blob.size, seconds, kbps };
        return;
      }
      throw new Error('That song is too long for a 10 MB MP3.');
    });

  private gone(): never {
    throw new Cancelled();
  }

  // ---- listening ----

  /** Mastered ends of songs, the latest few: about 8 MB each. */
  private ends = new Map<string, { head: Chans; tail: Chans; at: number; upto: number }>();
  private async edge(t: AlbumTrack, l: Listener, signal: AbortSignal) {
    const { heard, result: r, mix } = t.master!;
    const s = shapeOf(t, heard);
    const upto = Math.min(heard.seconds, s.from + 11);
    const at = Math.max(0, s.to - Math.max(9, s.fadeOut + 4));
    const key = `${mix}|${r!.key}|${r!.gain}|${r!.low}|${r!.high}`;
    const had = this.ends.get(key);
    if (had && had.at <= at && had.upto >= Math.min(heard.seconds, s.from + 8)) return had;
    const all = await fetchMix(t, signal);
    const cut = async (a: number, b: number) => (await l.ask({ type: 'edge', chans: all.map((c) => c.slice(Math.round(a * RATE), Math.round(b * RATE))), rate: RATE, low: r!.low, high: r!.high, gain: r!.gain })).chans;
    const e = { head: await cut(0, upto), tail: await cut(at, heard.seconds), at, upto };
    this.ends.delete(key);
    this.ends.set(key, e);
    for (const k of this.ends.keys()) if (this.ends.size > 6) this.ends.delete(k);
    return e;
  }

  /** The end of one song, the quiet, and the start of the next: about 15 seconds. */
  async join(a: AlbumTrack, b: AlbumTrack, signal: AbortSignal): Promise<{ chans: Chans; next: number }> {
    const l = new Listener();
    try {
      const [ea, eb] = [await this.edge(a, l, signal), await this.edge(b, l, signal)];
      const [sa, sb] = [shapeOf(a, a.master!.heard), shapeOf(b, b.master!.heard)];
      const long = Math.min(sa.to - sa.from, Math.max(7, sa.fadeOut + 3));
      const out = shaped(ea.tail, RATE, { ...sa, from: sa.to - long - ea.at, to: sa.to - ea.at, fadeIn: 0.02 });
      const end = Math.min(sb.to, sb.from + 8);
      const into = shaped(eb.head, RATE, { ...sb, to: end, fadeOut: 0.4, gap: 0 });
      return { chans: out.map((c, i) => joinUp(c, into[i])), next: long + sa.gap };
    } finally {
      l.close();
    }
  }

  /** A whole master, as it'll be in the files. */
  async whole(t: AlbumTrack, signal: AbortSignal): Promise<Blob> {
    const l = new Listener();
    try {
      return new Blob(wavParts(shaped(await this.audio(t, l, signal), RATE, { ...shapeOf(t, t.master!.heard), gap: 0 }), RATE, 16), { type: 'audio/wav' });
    } finally {
      l.close();
    }
  }
}

function joinUp(a: Float32Array, b: Float32Array): Float32Array<ArrayBuffer> {
  const out = new Float32Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

/** A finished file with its labels on: the audio stays on disk. */
async function labelled(body: Blob, k: Format, t: Tags): Promise<Blob> {
  if (k === 'mp3') return new Blob([id3(t), body], { type: 'audio/mpeg' });
  const at = k === 'flac' ? 42 : 44;
  const head = new Uint8Array(await body.slice(0, at).arrayBuffer());
  if (k === 'flac') return new Blob([flacTagged(head, t), body.slice(at)], { type: 'audio/flac' });
  const tail = wavTail(t);
  return new Blob([wavHead(head, tail.length), body.slice(at), tail], { type: 'audio/wav' });
}
