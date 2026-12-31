// The recorder for one open draft: its tracks playing with the jam, the
// mixer, recording (free, punching in, looping), and what's left of a
// recording a crash cut short. The pieces are in the files next to it; this
// ties them to the draft and to what's on screen.

import { personName } from '../../api';
import { unlockAudio } from '../../audio/engine';
import { auth } from '../../auth.svelte';
import type { DraftDoc } from '../editor.svelte';
import { jam, type JamExtra, type JamGraph, type JamSource, startJam, stopJam } from '../jam/engine.svelte';
import { defaultJam, tempoMapOf, timeline } from '../jam/plan';
import { newSectionId, type Clip, type DraftPart, type DraftStructure, type JamSettings, PARTS, type PartName, type Take, type TakeRec, type Track, type TrackKind } from '../types';
import { fetchPeaks, renameTake, restoreTake, takeFromClip, trashTake } from './api';
import { audible, MIX, TRACK_PRESETS } from './fx';
import { type Master, makeMaster, measureTracks, mixLate, TrackPlayer } from './graph';
import { input } from './input.svelte';
import { fromBase64, peaksOf } from './peaks';
import { addTrack, audioEnd, dropTake, findRegion, kindOf, layTakes, newTakeUid, type Piece, type Place, placeOf, playPieces, positionOf, rowKeys, secondsOf, slicePasses, takesUsed, tempoTrace, trackName } from './place';
import type { LocalTake, TakePlan } from './sync';
import { holdTake, onArrival, send, type Shelf, shelf, takes as openShelf } from './takes.svelte';

const PREFS = 'tbn-studio-rec';

export interface RecordPrefs {
  /** Where recording starts: at the cursor and on, only the loop region once, or round and round it. */
  mode: 'free' | 'punch' | 'loop';
  countIn: 0 | 1 | 2;
  /** Bars played before the recording starts (instead of counting in). */
  preRoll: 0 | 1 | 2;
  click: boolean;
}

export interface Recording {
  take: string;
  track: string;
  phase: 'ready' | 'wait' | 'on' | 'saving';
  /** Song seconds where it starts, and ends (Infinity: until stopped). */
  a: number;
  b: number;
  frames: number;
  /** The waveform so far (peaks.ts), and the file's second at song second `a` in the current pass. */
  peaks: number[];
  at: number;
  pass: number;
  /** The pass marked as the one to hear. */
  keep?: number;
}

/** The recording just made, to choose a pass of. */
export interface JustMade {
  take: string;
  track: string;
  passes: number;
  pick: number;
  a: number;
  b: number;
}

export interface RecordOptions {
  /** Instead of the recording settings' own. */
  mode?: RecordPrefs['mode'];
  /** Stopped in the count-in, it never happened: nothing's kept. */
  dropEarly?: boolean;
}

/** One take as the screens show it: on this device, on the server, or both. */
export interface TakeInfo {
  uid: string;
  name: string;
  seconds: number;
  rec: TakeRec;
  local?: LocalTake;
  remote?: Take;
  /** In the trash. */
  deleted: boolean;
}

/** A part being recorded for someone else's song: a track of its own, not in the draft. */
export interface MyPart {
  track: Track;
  /** The request it answers. */
  ask?: number;
  /** Goes at it, each with where it sits; the one that's heard and sent. */
  tries: { uid: string; regions: Track['regions'] }[];
  pick: number;
}

/** Somebody's part being listened to in the song, before it's in it. */
export interface Audition {
  id: number;
  track: Track;
  take: Take;
}

/** Decoded audio in memory: a phone can't hold as much. */
const memoryLimit = () => (matchMedia('(pointer: coarse)').matches || ((navigator as { deviceMemory?: number }).deviceMemory ?? 8) < 4 ? 200e6 : 1200e6);

export class Studio {
  /** A part of mine has arrived on the server. */
  onpart: (() => void) | null = null;
  prefs = $state<RecordPrefs>({ mode: 'free', countIn: 1, preRoll: 0, click: true });
  armed = $state<string | null>(null);
  rec = $state<Recording | null>(null);
  /** The recording just made. */
  made = $state<JustMade | null>(null);
  error = $state('');
  /** Takes whose audio is on its way or being decoded. */
  loading = $state(0);
  /** Takes with no audio to be had now (offline, or not uploaded by whoever recorded them yet). */
  missing = $state<Set<string>>(new Set());
  interrupted = $state<(LocalTake & { frames: number })[]>([]);
  /** Viewers can't change the draft's mutes and solos: these are theirs, for now. */
  mine = $state<Record<string, { mute?: boolean; solo?: boolean }>>({});
  part = $state<MyPart | null>(null);
  audition = $state.raw<Audition | null>(null);
  waves = $state.raw(new Map<string, Uint8Array>());

  private shelf: Shelf | null = null;
  private buffers = new Map<string, AudioBuffer>();
  private pending = new Map<string, Promise<void>>();
  private wavesAsked = new Set<string>();
  private ctx: AudioContext | null = null;
  private master: Master | null = null;
  private player: TrackPlayer | null = null;
  private jamMeters = new Map<PartName, AnalyserNode>();
  private last: { st: DraftStructure | null; tl: unknown; mine: unknown; heard: unknown; bufs: number } = { st: null, tl: null, mine: null, heard: null, bufs: -1 };
  private version = 0;
  private stopRec: (() => void) | null = null;
  private offs: (() => void)[] = [];
  private closed = false;

  constructor(
    readonly doc: DraftDoc,
    private o: { owner: number; source: () => JamSource },
  ) {
    try {
      Object.assign(this.prefs, JSON.parse(localStorage.getItem(PREFS) ?? '{}'));
    } catch {}
    this.offs.push(
      onArrival((t, take) => {
        if (t.draft !== doc.id) return;
        // A suggested part isn't in the song.
        if (t.part) return void this.onpart?.();
        if (take.kind === 'mix') doc.meta = { ...doc.meta, mix: take };
        else doc.meta = { ...doc.meta, takes: [...(doc.meta.takes ?? []).filter((x) => x.uid !== take.uid), take] };
      }),
    );
    openShelf()
      .then(async (s) => {
        if (this.closed) return;
        this.shelf = s;
        this.interrupted = (await s.sync.interrupted()).filter((t) => t.draft === doc.id);
        this.syncDoc();
        this.resumePart();
      })
      .catch((e) => (this.error = `Recordings can't be kept on this device: ${(e as Error).message}`));
  }

  setPrefs(p: Partial<RecordPrefs>) {
    Object.assign(this.prefs, p);
    try {
      localStorage.setItem(PREFS, JSON.stringify(this.prefs));
    } catch {}
  }

  dispose() {
    this.closed = true;
    this.cancel();
    if (jam.owner === this.o.owner) stopJam();
    for (const f of this.offs) f();
    input.setMonitor(false);
    input.stop();
    this.player?.disconnect();
    this.master?.disconnect();
    this.buffers.clear();
  }

  // ---- the draft ----

  get structure(): DraftStructure {
    return this.doc.fields.structure;
  }
  tracks = $derived.by((): Track[] => {
    const list = this.doc.fields.structure.tracks ?? [];
    return this.doc.readOnly ? list.map((t) => ({ ...t, ...this.mine[t.id] })) : list;
  });
  /** What's heard: the song's tracks, and one that isn't in it (yet). */
  heard = $derived.by((): Track[] => {
    const out = [...this.tracks];
    if (this.audition) out.push(this.audition.track);
    if (this.part) out.push({ ...this.part.track, regions: this.part.tries[this.part.pick]?.regions ?? [] });
    return out;
  });
  tl = $derived.by(() => {
    const s = this.o.source();
    return timeline(s.structure, s.timeSig, s.bpm);
  });
  place = $derived.by((): Place => placeOf(this.tl, tempoMapOf(this.tl)));

  /** Changes the draft's structure (one undo step; quick ones with the same group are one). */
  edit(change: (st: DraftStructure, p: Place) => void, group = '') {
    const p = this.place;
    this.doc.edit((f) => change(f.structure, p), group);
    this.syncDoc();
  }

  /** After an edit or an undo: takes deleted here but in use again come back. */
  syncDoc() {
    void this.shelf?.sync.reconcile(this.doc.id, takesUsed(this.structure));
  }

  takes = $derived.by((): Map<string, TakeInfo> => {
    const out = new Map<string, TakeInfo>();
    for (const r of this.doc.meta.takes ?? []) out.set(r.uid, { uid: r.uid, name: r.name, seconds: r.duration_ms / 1000, rec: r.rec, remote: r, deleted: !!r.deleted_at });
    const a = this.audition?.take;
    if (a && !out.has(a.uid)) out.set(a.uid, { uid: a.uid, name: a.name, seconds: a.duration_ms / 1000, rec: a.rec, remote: a, deleted: false });
    for (const l of shelf.takes) {
      if (l.draft !== this.doc.id || l.kind !== 'take' || l.state === 'recording') continue;
      const r = out.get(l.uid);
      if (r) r.local = l;
      // On the server once and not in its list any more: deleted for good.
      else if (l.state !== 'synced') out.set(l.uid, { uid: l.uid, name: l.name, seconds: l.enc ? l.enc.duration_ms / 1000 : l.bytes / 4 / l.channels / l.rate, rec: l.rec, local: l, deleted: !!l.deleted });
    }
    return out;
  });
  /** Takes on no region. */
  spare = $derived.by((): TakeInfo[] => {
    const used = takesUsed(this.doc.fields.structure);
    return [...this.takes.values()].filter((t) => !used.has(t.uid) && !t.local?.part && t.uid !== this.audition?.take.uid).sort((a, b) => this.madeAt(b) - this.madeAt(a));
  });
  madeAt = (t: TakeInfo) => Date.parse(t.remote?.recorded_at ?? '') || (t.local?.at ?? (Date.parse(t.remote?.created_at ?? '') || 0));
  waiting = $derived(shelf.takes.filter((t) => t.draft === this.doc.id && t.state !== 'synced' && t.state !== 'recording' && !t.deleted && !t.hold));

  retry = () => void this.shelf?.sync.retry();

  // ---- audio ----

  /** Everything the tracks play, decoded. Playing can start without what can't be had. */
  async prepare(ctx: AudioContext | null = unlockAudio()): Promise<void> {
    if (!ctx) return;
    await Promise.all([this.build(ctx), measureTracks(ctx.sampleRate, this.heard), this.fill(ctx)]);
  }

  private building: Promise<void> | null = null;
  private build(ctx: AudioContext): Promise<void> {
    return (this.building ??= (async () => {
      this.ctx = ctx;
      this.master = await makeMaster(ctx);
      this.master.output.connect(ctx.destination);
      this.player = new TrackPlayer(ctx, this.master.input, (t) => this.buffers.get(t));
      this.apply(true);
    })());
  }

  private needed(): Set<string> {
    return new Set(this.heard.flatMap((t) => playPieces(t, this.place).map((x) => x.take)));
  }

  private async fill(ctx: BaseAudioContext) {
    const need = this.needed();
    const secs = [...need].reduce((n, u) => n + (this.takes.get(u)?.seconds ?? 0) * (this.takes.get(u)?.remote?.channels ?? this.takes.get(u)?.local?.channels ?? 1), 0);
    const half = secs * ctx.sampleRate * 4 > memoryLimit();
    // Room for what's needed: the rest goes.
    if (half) for (const u of this.buffers.keys()) if (!need.has(u)) this.buffers.delete(u);
    await Promise.all([...need].map((u) => this.load(u, half ? ctx.sampleRate / 2 : ctx.sampleRate)));
  }

  private load(uid: string, rate: number): Promise<void> {
    if (this.buffers.has(uid)) return Promise.resolve();
    let p = this.pending.get(uid);
    if (p) return p;
    this.loading++;
    p = (async () => {
      try {
        const buf = await this.decode(uid, rate);
        if (!buf) throw new Error('missing');
        this.buffers.set(uid, buf);
        this.version++;
        if (this.missing.has(uid)) this.missing = new Set([...this.missing].filter((x) => x !== uid));
      } catch {
        this.missing = new Set([...this.missing, uid]);
      } finally {
        this.pending.delete(uid);
        this.loading--;
      }
    })();
    this.pending.set(uid, p);
    return p;
  }

  private async decode(uid: string, rate: number): Promise<AudioBuffer | null> {
    const s = (this.shelf ??= await openShelf());
    const blob = await s.sync.audio(uid, this.takes.get(uid)?.remote);
    if (!blob) return null;
    return new OfflineAudioContext(1, 1, rate).decodeAudioData(await blob.arrayBuffer());
  }

  /** The audio for a bounce: at the bounce's rate, whatever's in memory for playing. */
  async buffersAt(rate: number): Promise<{ get: (uid: string) => AudioBuffer | undefined; missing: string[] }> {
    const out = new Map<string, AudioBuffer>();
    const missing: string[] = [];
    for (const u of this.needed()) {
      const have = this.buffers.get(u);
      const b = have?.sampleRate === rate ? have : await this.decode(u, rate).catch(() => null);
      if (b) out.set(u, b);
      else missing.push(u);
    }
    return { get: (u) => out.get(u), missing };
  }

  /** One take's audio at the rate it was recorded, for listening to it closely; not kept in memory. */
  async asRecorded(uid: string): Promise<AudioBuffer | null> {
    const t = this.takes.get(uid);
    const rate = t?.remote?.sample_rate || t?.local?.rate || 48000;
    const have = this.buffers.get(uid);
    return have?.sampleRate === rate ? have : this.decode(uid, rate);
  }

  /** The waveform of a take, when it's here (asks for it otherwise). */
  wave(uid: string): Uint8Array | undefined {
    const w = this.waves.get(uid);
    if (w || this.wavesAsked.has(uid)) return w;
    const t = this.takes.get(uid);
    if (!t) return undefined;
    const set = (b: Uint8Array) => (this.waves = new Map(this.waves).set(uid, b));
    if (t.local?.enc?.peaks) {
      this.wavesAsked.add(uid);
      const p = fromBase64(t.local.enc.peaks);
      queueMicrotask(() => set(p));
    } else if (t.remote?.has_peaks) {
      this.wavesAsked.add(uid);
      fetchPeaks(t.remote.id).then(set, () => setTimeout(() => this.wavesAsked.delete(uid), 10_000));
    } else if (t.remote) {
      // Made from a section recording: no waveform came with it.
      this.wavesAsked.add(uid);
      this.decode(uid, 22050).then(
        (b) => b && set(peaksOf(Array.from({ length: b.numberOfChannels }, (_, c) => b.getChannelData(c)), b.sampleRate)),
        () => {},
      );
    }
    return undefined;
  }

  /** What the player plays: all of it, except under what's being recorded on that track. */
  private pieces(): Map<string, Piece[]> {
    const r = this.rec;
    return new Map(
      this.heard.map((t) => {
        const list = playPieces(t, this.place);
        if (!r || r.track !== t.id || r.phase === 'saving') return [t.id, list];
        return [
          t.id,
          list.flatMap((x) => {
            const out: Piece[] = [];
            if (x.t0 < r.a) out.push({ ...x, t1: Math.min(x.t1, r.a) });
            if (x.t1 > r.b) out.push({ ...x, t0: Math.max(x.t0, r.b), at: x.at + Math.max(x.t0, r.b) - x.t0 });
            return out;
          }),
        ];
      }),
    );
  }

  /** Hands the draft's mixer and regions to the player, if they've changed. */
  private apply(now = false) {
    const { ctx, player, master } = this;
    if (!ctx || !player || !master) return;
    const st = this.structure;
    const { last } = this;
    if (!now && last.st === st && last.tl === this.tl && last.mine === this.mine && last.heard === this.heard && last.bufs === this.version) return;
    const at = ctx.currentTime;
    const keys = this.heard.map((t) => JSON.stringify(t.fx ?? {})).join();
    if (last.st !== st || last.mine !== this.mine || last.heard !== this.heard || now) {
      player.setTracks(this.heard, audible(this.heard, this.partSolo()), at, now);
      master.set(st.mix ?? MIX, at);
      if (keys !== this.fxKey) {
        this.fxKey = keys;
        // A new chain's delay, for what starts from here on.
        void measureTracks(ctx.sampleRate, this.heard);
      }
      if (input.monitor) input.route();
    }
    // Only when what plays has changed: restarting sound for a volume move would be heard.
    const pieces = this.pieces();
    const key = JSON.stringify([...pieces]) + this.version;
    if (key !== this.pieceKey) {
      this.pieceKey = key;
      player.setPieces(pieces, now ? undefined : at + 0.03);
      void this.fill(ctx);
    }
    this.last = { st, tl: this.tl, mine: this.mine, heard: this.heard, bufs: this.version };
  }
  private fxKey = '';
  private pieceKey = '';

  partSolo = () => Object.values(this.structure.jam?.parts ?? {}).some((p) => p?.solo);

  /** What the jam needs to have the tracks along. */
  extra(): JamExtra | null {
    const { ctx, master, player } = this;
    if (!ctx || !master || !player) return null;
    this.apply(true);
    this.jamMeters.clear();
    return {
      input: master.input,
      cell: (time, sec, dur, bpm) => {
        player.setTempo(bpm, time);
        this.oncell?.(time, sec, dur);
        player.cell(time, sec, dur);
      },
      pump: () => this.apply(),
      soloed: () => this.heard.some((t) => t.solo),
      end: () => audioEnd({ ...this.structure, tracks: this.heard }, this.place),
      stop: (at) => player.stop(at),
      graph: (g: JamGraph) => {
        for (const p of PARTS) {
          const a = ctx.createAnalyser();
          a.fftSize = 1024;
          g.bus(p).connect(a);
          this.jamMeters.set(p, a);
        }
      },
    };
  }
  private oncell: ((time: number, sec: number, dur: number) => void) | null = null;

  private scratch = new Float32Array(2048);
  /** Peak level now: a track's, a part's or the master's. */
  meter(what: { track: string } | { part: PartName } | 'master'): number {
    const a = what === 'master' ? this.master?.meter : 'track' in what ? this.player?.strip(what.track)?.meter : this.jamMeters.get(what.part);
    if (!a) return 0;
    const n = this.scratch.subarray(0, a.fftSize);
    a.getFloatTimeDomainData(n);
    let top = 0;
    for (const v of n) top = Math.max(top, Math.abs(v));
    return top;
  }

  // ---- the mixer ----

  setTrack(id: string, change: (t: Track) => void, group = '') {
    if (this.doc.readOnly) {
      const cur = this.tracks.find((t) => t.id === id);
      if (!cur) return;
      const t = { ...cur };
      change(t);
      this.mine = { ...this.mine, [id]: { mute: t.mute, solo: t.solo } };
      return;
    }
    this.edit((st) => {
      const t = st.tracks?.find((x) => x.id === id);
      if (t) change(t);
    }, group ? `trk:${id}:${group}` : '');
  }

  addTrack(kind: TrackKind): string | null {
    let id: string | null = null;
    const preset = TRACK_PRESETS.find((p) => p.kind === kind && kind !== 'other');
    this.edit((st) => {
      const t = addTrack(st, kind, preset && Object.keys(preset.fx).length ? { fx: structuredClone(preset.fx) } : {});
      id = t?.id ?? null;
    });
    if (id) this.arm(id);
    return id;
  }

  removeTrack(id: string) {
    if (this.armed === id) this.arm(null);
    this.edit((st) => {
      st.tracks = st.tracks?.filter((t) => t.id !== id);
    });
  }

  private lastArmed: string | null = null;
  arm(id: string | null) {
    this.armed = id;
    if (id) this.lastArmed = id;
    if (!id) {
      input.setMonitor(false);
      input.stop();
    } else input.route();
  }

  setMonitor(on: boolean) {
    void this.prepare().then(() => input.setMonitor(on, () => (this.armed ? (this.player?.strip(this.armed)?.input ?? null) : null)));
  }

  // ---- parts for someone else's song ----

  startPart(kind: TrackKind, ask?: number) {
    this.audition = null;
    const preset = TRACK_PRESETS.find((p) => p.kind === kind && kind !== 'other');
    const id = newSectionId((this.structure.tracks ?? []).map((t) => t.id));
    this.part = { track: { id, name: '', kind, vol: 1, pan: 0, regions: [], ...(preset && Object.keys(preset.fx).length ? { fx: structuredClone(preset.fx) } : {}) }, ask, tries: [], pick: 0 };
    this.arm(id);
  }

  /** What plays it can change until it's sent. */
  setPartKind(kind: TrackKind) {
    const p = this.part;
    if (!p || p.track.kind === kind) return;
    const { tries, pick, ask } = p;
    this.startPart(kind, ask);
    this.part = { ...this.part!, tries, pick };
  }

  /** Takes played before the page was left, still waiting to be listened to and sent. */
  private resumePart() {
    const mine = (this.shelf?.sync.of(this.doc.id) ?? []).filter((t) => t.hold && t.part && t.state !== 'recording' && !t.deleted && t.part.track.regions.length);
    if (!mine.length || this.part) return;
    const { track, ask } = mine[mine.length - 1].part!;
    this.part = { track: { ...track, regions: [] }, ask, tries: mine.map((t) => ({ uid: t.uid, regions: t.part!.track.regions })), pick: mine.length - 1 };
    // Another go comes in where the last one did.
    const at = secondsOf(this.place, mine[mine.length - 1].part!.track.regions[0]);
    if (at !== null && !jam.playing) jam.cursor = this.place.map.positionAt(at).bar;
  }

  setPartTrack(change: (t: Track) => void) {
    if (!this.part) return;
    const track = { ...this.part.track };
    change(track);
    this.part = { ...this.part, track };
  }

  pickTry(i: number) {
    if (this.part) this.part = { ...this.part, pick: i };
  }

  /** Sends the picked go; the others are thrown away. */
  async sendPart(note: string) {
    const [p, s] = [this.part, this.shelf];
    const t = p?.tries[p.pick];
    if (!p || !s || !t) return;
    const { mute: _m, solo: _s, ...track } = $state.snapshot(p.track) as Track;
    await s.sync.release(t.uid, { track: { ...track, regions: $state.snapshot(t.regions) as Track['regions'] }, note: note.trim(), ...(p.ask ? { ask: p.ask } : {}) });
    for (const x of p.tries) if (x.uid !== t.uid) await s.sync.forget(x.uid);
    this.endPart();
    send(s.sync);
  }

  async dropPart() {
    const p = this.part;
    this.endPart();
    for (const x of p?.tries ?? []) await this.shelf?.sync.forget(x.uid);
  }

  private endPart() {
    this.part = null;
    this.arm(null);
  }

  /** Parts sent and still on their way. */
  sending = $derived(shelf.takes.filter((t) => t.draft === this.doc.id && t.part && !t.hold && t.state !== 'synced' && !t.deleted));

  async cancelSending(uid: string) {
    await this.shelf?.sync.forget(uid);
  }

  /** Listen to somebody's part in the song (null: enough). */
  async listen(p: DraftPart | null) {
    if (!p?.take) {
      this.audition = null;
      return;
    }
    this.audition = { id: p.id, take: p.take, track: { ...p.track, id: `part-${p.id}` } };
    await this.prepare();
  }
  setAudition(change: (t: Track) => void) {
    if (!this.audition) return;
    const track = { ...this.audition.track };
    change(track);
    this.audition = { ...this.audition, track };
  }

  /** Song second a part starts at; null when what it was played over is gone. */
  partStart(p: DraftPart): number | null {
    const at = p.track.regions.map((r) => secondsOf(this.place, r)).filter((x): x is number => x !== null);
    return at.length ? Math.min(...at) : null;
  }

  /** Puts a part in the song: on a track (as one more take of what's there), or a new one. False when there's no room. */
  addPart(p: DraftPart, to: string | null, name: string, cursor: number): boolean {
    if (!p.take) return false;
    if (takesUsed(this.structure).has(p.take.uid)) return true; // it's there: only the answer is missing
    const take = p.take;
    this.doc.meta = { ...this.doc.meta, takes: [...(this.doc.meta.takes ?? []).filter((x) => x.uid !== take.uid), { ...take, deleted_at: undefined }] };
    let ok = false;
    this.edit((st, place) => {
      const { regions, id: _, mute: _m, solo: _s, ...track } = p.track;
      const t = to ? st.tracks?.find((x) => x.id === to) : addTrack(st, p.track.kind, { ...track, name: track.name || name });
      if (!t) return;
      // Bits over a section that's gone go at the cursor, after one another.
      let next = cursor;
      for (const r of regions) {
        let a = secondsOf(place, r);
        if (a === null) {
          a = next;
          next += r.dur;
        }
        const made = layTakes(st, place, t.id, a, a + r.dur, r.takes, r.pick);
        ok ||= made.length > 0;
        // As it was cut and faded, where it's a region of its own.
        const own = made.length === 1 ? t.regions.find((x) => x.id === made[0]) : undefined;
        if (own && own.takes.length === r.takes.length) Object.assign(own, { gain: r.gain, fade_in: r.fade_in, fade_out: r.fade_out });
      }
    });
    return ok;
  }

  // ---- recording ----

  /** Records on the armed track. Call from a click or key. */
  async record(cursor: number, o: RecordOptions = {}): Promise<void> {
    const mine = this.part;
    if (this.rec || (this.doc.readOnly && !mine)) return;
    this.error = '';
    this.made = null;
    const ctx = unlockAudio();
    if (mine) this.armed = mine.track.id;
    else if (!this.tracks.length) this.addTrack('other');
    if (!mine && (!this.armed || !this.tracks.some((t) => t.id === this.armed))) this.armed = (this.tracks.find((t) => t.id === this.lastArmed) ?? this.tracks[0])?.id ?? null;
    const track = this.armed;
    if (!ctx || !track) return;
    if (!this.tl.length) {
      this.error = 'Add a section first: recordings sit on the song’s bars.';
      return;
    }
    if (!(await input.start())) {
      this.error = input.error;
      return;
    }
    const uid = newTakeUid();
    const { map } = this.place;
    const wanted = o.mode ?? this.prefs.mode;
    const loop = jam.loop && wanted !== 'free' ? jam.loop : null;
    const mode = loop ? wanted : 'free';
    const from = loop ? loop[0] : Math.max(0, Math.min(this.tl.length, cursor));
    const a = map.secondsAt(from);
    const b = loop ? map.secondsAt(loop[1]) : Infinity;
    const channels = input.ch === 2 ? 2 : 1;
    const rate = ctx.sampleRate;
    const r: Recording = { take: uid, track, phase: 'ready', a, b, frames: 0, peaks: [], at: 0, pass: 0 };
    this.rec = r;
    let release = () => {};
    let node: AudioWorkletNode | null = null;
    try {
      await this.prepare(ctx);
      const s = (this.shelf ??= await openShelf());
      release = holdTake(uid);
      const mixDelay = mixLate(rate);
      input.updateReported();
      const latency = () => Math.max(0, input.latency.ms / 1000) + mixDelay;
      const plan: TakePlan = { track, a, b: Number.isFinite(b) ? b : a + 3600, loop: mode === 'loop', latency: latency(), fileStart: 0, passes: [] };
      const name = mine
        ? `${kindOf(mine.track.kind).label}, ${personName(auth.user ?? { id: 0, username: 'someone', display_name: '' })}`
        : `${trackName(this.tracks.find((t) => t.id === track)!, this.tracks.findIndex((t) => t.id === track))} take ${[...this.takes.values()].filter((t) => t.rec.track === track).length + 1}`;
      await s.sync.begin({ uid, draft: this.doc.id, name, channels, rate, rec: { track }, plan, ...(mine ? { hold: true, part: { track: $state.snapshot(mine.track) as Track, note: '', ask: mine.ask } } : {}) });
      const file = await s.files.record(uid, channels, rate, {
        progress: (frames, peaks) => {
          if (this.rec?.take !== uid) return;
          this.rec.frames = frames;
          this.rec.peaks.push(...peaks);
        },
        error: (m) => {
          this.error = `${m}: the recording stopped. What was recorded is kept.`;
          this.stop();
        },
      });
      node = input.node;
      if (!node || this.rec?.take !== uid) throw new Error('The input closed');
      let stopped!: (m: { start: number; frames: number }) => void;
      const ended = new Promise<{ start: number; frames: number }>((ok) => (stopped = ok));
      const note = () => void s.sync.note(uid, { plan: { ...plan, passes: [...plan.passes] } });
      input.onmessage = (m) => {
        if (m.type === 'started') {
          plan.fileStart = m.frame! / rate;
          note();
        } else if (m.type === 'stopped') stopped({ start: m.start!, frames: m.frames! });
      };
      node.port.postMessage({ type: 'sink', port: file.port }, [file.port]);
      node.port.postMessage({ type: 'start', frame: 0 });

      // Where the song is on the clock: a pass begins when it starts, and each time the loop comes round.
      let next = NaN;
      this.onkeep = (pass) => {
        plan.keep = pass;
        note();
      };
      const punchOut = mode === 'punch';
      const stopAt = { t: 0 };
      this.oncell = (time, sec, dur) => {
        if (!(Math.abs(sec - next) < 1e-4)) {
          plan.passes.push({ t: time, sec });
          note();
          if (this.rec) {
            const n = plan.passes.length - 1;
            setTimeout(() => {
              if (this.rec?.take !== uid) return;
              this.rec.pass = n;
              this.rec.at = time + (a - sec) + plan.latency - plan.fileStart;
            }, Math.max(0, (time - ctx.currentTime) * 1000));
          }
        }
        next = sec + dur;
        if (punchOut && !stopAt.t && next >= b + 0.15) stopAt.t = time + (b - sec);
      };
      const pre = this.prefs.preRoll;
      const start = Math.max(0, from - pre);
      this.rec.phase = 'wait';
      const ex = this.extra()!;
      const ok = startJam({
        owner: this.o.owner,
        source: this.o.source,
        settings: (): JamSettings => {
          const j = this.structure.jam ?? defaultJam();
          return this.prefs.click ? { ...j, click: true } : j;
        },
        countIn: pre && start < from ? 0 : this.prefs.countIn,
        from: start,
        ignoreLoop: mode !== 'loop',
        openEnd: true,
        extra: {
          ...ex,
          pump: (now) => {
            ex.pump?.(now);
            const p = plan.passes[0];
            if (this.rec?.phase === 'wait' && p && now >= p.t + (a - p.sec)) this.rec.phase = 'on';
            if (stopAt.t && now >= stopAt.t) queueMicrotask(() => this.stop());
          },
          stop: (at) => {
            ex.stop(at);
            this.stop();
          },
        },
      });
      if (!ok) throw new Error('The song couldn’t be played');
      const pressed = await new Promise<number>((done) => {
        this.stopRec = () => {
          this.stopRec = null;
          done(ctx.currentTime);
        };
      });
      // The sound still on its way round, then a little more.
      plan.latency = latency();
      node.port.postMessage({ type: 'stop', frame: Math.round((pressed + plan.latency + 0.25) * rate) });
      if (jam.playing && jam.owner === this.o.owner) stopJam();
      this.oncell = null;
      const lost = new Promise<null>((ok2) => setTimeout(() => ok2(null), 4000));
      const early = o.dropEarly && this.rec?.phase === 'wait';
      const end = await Promise.race([ended, lost]);
      const frames = end ? await file.done : (this.rec?.frames ?? 0);
      if (this.rec) this.rec.phase = 'saving';
      if (early) return void (await s.sync.forget(uid));
      await this.finish(s, uid, { ...plan, fileStart: end ? end.start / rate : plan.fileStart }, frames, pressed, channels, rate);
    } catch (e) {
      this.error = micErrorOr(e);
      if (jam.playing && jam.owner === this.o.owner) stopJam();
    } finally {
      input.onmessage = null;
      this.oncell = null;
      this.onkeep = null;
      this.stopRec = null;
      release();
      this.rec = null;
      this.apply();
    }
  }

  private onkeep: ((pass: number) => void) | null = null;
  /** Marks a pass, while recording, as the one to hear. */
  markPass(pass: number) {
    if (!this.rec) return;
    this.rec.keep = pass;
    this.onkeep?.(pass);
  }
  /** Hears another pass of a recording, wherever it's on the track. */
  pickPass(take: string, track: string, pass: number) {
    this.edit((st) => {
      for (const r of st.tracks?.find((t) => t.id === track)?.regions ?? []) {
        const i = rowKeys(r).indexOf(`${take}#${pass}`);
        if (i >= 0) r.pick = i;
      }
    }, `pass:${take}`);
    if (this.made?.take === take) this.made = { ...this.made, pick: pass };
  }

  /** Plays the song from a bar as it is, with no count-in (round the loop, if one's set). */
  async hear(from: number): Promise<boolean> {
    unlockAudio();
    await this.prepare();
    if (this.closed || this.rec) return false;
    return startJam({ owner: this.o.owner, source: this.o.source, settings: () => this.structure.jam, countIn: 0, from, extra: this.extra() ?? undefined });
  }

  /** Ends the recording; it's kept. */
  stop() {
    this.stopRec?.();
  }
  /** Leaving the page mid-recording: what's there is kept, like after a crash. */
  private cancel() {
    this.stop();
  }

  private async finish(s: Shelf, uid: string, plan: TakePlan, frames: number, pressed: number | null, channels: number, rate: number) {
    if (frames < rate * 0.1) {
      await s.sync.forget(uid);
      if (!this.error) this.error = 'Nothing was recorded.';
      return;
    }
    const fileEnd = plan.fileStart + frames / rate;
    const cut = slicePasses({
      take: uid,
      fileStart: plan.fileStart,
      stop: pressed === null ? fileEnd : Math.min(fileEnd, pressed + plan.latency),
      latency: plan.latency,
      passes: plan.passes,
      a: plan.a,
      b: plan.b,
      loop: plan.loop,
    });
    if (plan.keep !== undefined && plan.keep < cut.lanes.length) cut.pick = plan.keep;
    if (!cut.lanes.length && s.sync.get(uid)?.part) {
      await s.sync.forget(uid);
      this.error = 'Stopped before the recording’s first bar.';
      return;
    }
    if (!cut.lanes.length) {
      // Stopped before the first bar: nothing to place, but the audio isn't thrown away without asking.
      await s.sync.recorded(uid, frames, { plan: undefined });
      this.error = 'Stopped before the recording’s first bar. What came in is under “Not on the timeline”.';
      return;
    }
    const at = cut.lanes[0].at;
    const pos = positionOf(this.place, plan.a);
    const { map } = this.place;
    const dur = cut.b - plan.a;
    const rec: TakeRec = {
      track: plan.track,
      ...(pos ? { item: pos.item, bar: pos.bar, tick: pos.tick, ...(pos.ms ? { ms: pos.ms } : {}) } : {}),
      at,
      dur: Math.round(dur * 1e6) / 1e6,
      ...(plan.loop && cut.lanes.length > 1 ? { loop: Math.round((cut.lanes[1].at - at) * 1e6) / 1e6 } : {}),
      latency_ms: Math.round(plan.latency * 1e5) / 100,
      latency: input.latency.source,
      tempo: tempoTrace(map, plan.a, dur, at),
    };
    // Heard at once: from the samples as they came, before they're packed.
    const pcm = await s.files.pcm(uid, channels).catch(() => []);
    if (pcm.length && pcm[0].length) {
      const buf = new AudioBuffer({ length: pcm[0].length, numberOfChannels: channels, sampleRate: rate });
      pcm.forEach((c, i) => buf.copyToChannel(c, i));
      this.buffers.set(uid, buf);
      this.version++;
      this.waves = new Map(this.waves).set(uid, peaksOf(pcm, rate));
      this.wavesAsked.add(uid);
    }
    const part = s.sync.get(uid)?.part;
    if (part) {
      // For someone else's song: on its own track, to be listened to first.
      const st: DraftStructure = { ...this.structure, tracks: [{ ...part.track, id: plan.track, regions: [] }] };
      layTakes(st, this.place, plan.track, plan.a, cut.b, cut.lanes, cut.pick);
      const { regions } = st.tracks![0];
      await s.sync.note(uid, { part: { ...part, track: { ...part.track, regions } } });
      await s.sync.recorded(uid, frames, { rec, plan: undefined });
      if (this.part?.track.id === plan.track) this.part = { ...this.part, tries: [...this.part.tries, { uid, regions }], pick: this.part.tries.length };
      else this.resumePart();
      send(s.sync);
      return;
    }
    await s.sync.recorded(uid, frames, { rec, plan: undefined });
    this.made = { take: uid, track: plan.track, passes: cut.lanes.length, pick: cut.pick, a: plan.a, b: cut.b };
    this.edit((st, p) => {
      let t = st.tracks?.find((x) => x.id === plan.track);
      // The track's gone (undone, or deleted by someone since a crash): a new one, or it stays with the spare takes.
      t ??= addTrack(st, 'other') ?? undefined;
      if (!t) return;
      delete t.unused;
      layTakes(st, p, t.id, plan.a, cut.b, cut.lanes, cut.pick);
    });
    send(s.sync);
  }

  /** Puts a recording a crash cut short where it was being made. */
  async recover(t: LocalTake & { frames: number }) {
    const s = this.shelf;
    if (!s) return;
    this.interrupted = this.interrupted.filter((x) => x.uid !== t.uid);
    if (t.part && !t.plan?.passes.length) {
      await s.sync.forget(t.uid);
      this.error = 'It stopped before the first bar: there was nothing to keep.';
    } else if (t.plan?.passes.length) await this.finish(s, t.uid, t.plan, t.frames, null, t.channels, t.rate);
    else {
      await s.sync.recorded(t.uid, t.frames, { plan: undefined });
      this.error = 'It stopped before the first bar: it’s under “Not on the timeline”.';
    }
  }
  async discard(t: LocalTake) {
    this.interrupted = this.interrupted.filter((x) => x.uid !== t.uid);
    await this.shelf?.sync.forget(t.uid);
  }

  // ---- takes ----

  async rename(t: TakeInfo, name: string) {
    if (t.remote) this.setRemote(await renameTake(t.remote.id, name));
    else await this.shelf?.sync.note(t.uid, { name });
  }

  private setRemote(x: Take) {
    this.doc.meta = { ...this.doc.meta, takes: (this.doc.meta.takes ?? []).map((k) => (k.id === x.id ? x : k)) };
  }

  /**
   * Deletes a recording: off every region (undo brings those back, and with
   * them the recording: the server keeps it for two weeks), then to the trash.
   */
  async trash(t: TakeInfo) {
    if (takesUsed(this.structure).has(t.uid)) {
      this.edit((st) => dropTake(st, t.uid));
      await this.doc.flush();
    }
    if (t.remote) {
      await trashTake(t.remote.id);
      this.setRemote({ ...t.remote, deleted_at: new Date().toISOString() });
    } else await this.shelf?.sync.trash(t.uid, true);
  }
  async untrash(t: TakeInfo) {
    if (t.remote) this.setRemote(await restoreTake(t.remote.id));
    else await this.shelf?.sync.trash(t.uid, false);
  }
  async deleteForever(t: TakeInfo) {
    if (t.remote) {
      await trashTake(t.remote.id, true);
      this.doc.meta = { ...this.doc.meta, takes: (this.doc.meta.takes ?? []).filter((x) => x.id !== t.remote!.id) };
    }
    await this.shelf?.sync.forget(t.uid);
    this.buffers.delete(t.uid);
  }

  /** Puts a recording on a track: where it was made, else at `sec`. */
  putOn(t: TakeInfo, track: string, sec: number) {
    const { rec } = t;
    const was = rec.item !== undefined && rec.at !== undefined ? this.place.items.get(rec.item) : undefined;
    const a = was ? this.place.map.secondsAt(was.from + (rec.bar ?? 0), rec.tick ?? 0) + (rec.ms ?? 0) / 1000 : sec;
    const at = was ? rec.at! : 0;
    const dur = Math.min(was && rec.dur ? rec.dur : Infinity, t.seconds - at);
    this.edit((st, p) => layTakes(st, p, track, a, a + dur, [{ take: t.uid, at }], 0));
  }

  /** A section's recording (made with the simple recorder) as a take, on a track at `sec`. */
  async placeClip(c: Clip, track: string, sec: number) {
    const take = await takeFromClip(this.doc.id, c.id, newTakeUid());
    this.doc.meta = { ...this.doc.meta, takes: [...(this.doc.meta.takes ?? []).filter((x) => x.uid !== take.uid), take] };
    const dur = (take.duration_ms || c.duration_ms) / 1000;
    if (dur > 0) this.edit((st, p) => layTakes(st, p, track, sec, sec + dur, [{ take: take.uid, at: 0 }], 0));
  }

  /** A take's audio, to send to Listen or to download. */
  async audio(t: TakeInfo): Promise<Blob | null> {
    const s = (this.shelf ??= await openShelf());
    return s.sync.audio(t.uid, t.remote);
  }

  /** Seconds of a take's audio (trimming stops there). */
  length = (uid: string) => this.takes.get(uid)?.seconds ?? this.buffers.get(uid)?.duration;

  /** Hands a finished mixdown over to be sent and attached. `print`: what it was made from (album/print.ts). */
  async attachMix(uid: string, name: string, channels: number, rate: number, enc: import('./sync').EncodedTake, print: string) {
    const s = (this.shelf ??= await openShelf());
    await s.sync.add({ uid, draft: this.doc.id, kind: 'mix', name, channels, rate, rec: {}, print }, enc);
    send(s.sync);
  }
  files = async () => (this.shelf ??= await openShelf()).files;
  mixState = $derived(shelf.takes.find((t) => t.draft === this.doc.id && t.kind === 'mix' && t.state !== 'synced'));

  regionOf = (id: string) => findRegion(this.structure, id);
}

const micErrorOr = (e: unknown) => (e as Error)?.message || 'Recording failed.';

