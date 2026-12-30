// The practice player's state: one per open song. It finds the song's
// recording on the server (Navidrome, proxied), plays it through an <audio>
// element (streamed with Range requests, so it starts at once and seeks),
// and handles speed, the A–B loop with an optional count-in, the waveform,
// synced lyrics and the section map.
//
// Nothing is downloaded until the first press of play. The service worker
// never caches /api/, so audio isn't kept offline: offline, the player hides.
//
// When Navidrome has nothing (or isn't set up), the same player plays a
// YouTube video instead (youtube.ts, ytengine.ts): the IFrame API in an
// iframe the player bar holds, loaded only at the first press of play.
// Play/pause, seeking, speed, the A–B loop (the iframe's time is polled ten
// times a second and the loop wraps a hair early), count-in and the section
// map work the same; the waveform, synced lyrics and lock-screen controls
// need a Navidrome recording. Offline, a YouTube video says it needs a
// connection (the last answer per song is remembered in localStorage just
// for that: nothing of the video is kept).

import { media, NetworkError, type TrackInfo, type TrackLyrics, type TrackSectionMark, type TrackState, type VideoState } from '../api';
import { metronomeClickAt, outputDelay, unlockAudio } from '../audio/engine';
import { claimAudio, releaseAudio } from '../audio/exclusive';
import { metroSettings } from '../metronome/metronome.svelte';
import { validBpm } from '../tempo';
import {
  clampRate,
  computePeaks,
  countInBeats,
  countInSchedule,
  loopReady,
  MAX_WAVEFORM_BYTES,
  nudgeEnd,
  setA,
  setB,
  shouldWrap,
  type Loop,
} from './practice';
import { extrapolate, pickSource, POLL_MS, wrapDue, YT_STATE, ytErrorText, ytRate, type PlaySource } from './youtube';
import { YouTubeEngine } from './ytengine';

const VIDEO_CACHE_KEY = 'sg.yt.v1';
/** The last video answer per song (ids and titles only), for the offline note. */
function cachedVideo(songId: number): VideoState | null {
  try {
    return JSON.parse(localStorage.getItem(VIDEO_CACHE_KEY) || '{}')[songId] ?? null;
  } catch {
    return null;
  }
}
function cacheVideo(songId: number, v: VideoState | null) {
  try {
    const all: Record<string, VideoState> = JSON.parse(localStorage.getItem(VIDEO_CACHE_KEY) || '{}');
    delete all[songId];
    if (v?.video) all[songId] = v;
    const keys = Object.keys(all);
    for (const k of keys.slice(0, Math.max(0, keys.length - 100))) delete all[k];
    localStorage.setItem(VIDEO_CACHE_KEY, JSON.stringify(all));
  } catch {}
}

const PREFS_KEY = 'sg.player';
interface PlayerPrefs {
  rate: number;
  countIn: boolean;
  expanded: boolean;
}
function loadPrefs(): PlayerPrefs {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
    return { rate: clampRate(Number(p.rate) || 1), countIn: !!p.countIn, expanded: p.expanded !== false };
  } catch {
    return { rate: 1, countIn: false, expanded: true };
  }
}

/** Waveforms already worked out this visit, by track id. */
const peakCache = new Map<string, Float32Array>();
const PEAK_BUCKETS = 900;

export class PracticePlayer {
  private readonly audioId = Symbol('practice');
  readonly songId: number;
  /** Navidrome's answer (null: off, no access or offline). */
  state = $state<TrackState | null>(null);
  /** The YouTube answer (null: not loaded). */
  video = $state<VideoState | null>(null);
  /** The video answer is the remembered one (offline). */
  videoCached = $state(false);
  /** Looking for a video (the player was opened on a song with nothing). */
  finding = $state(false);
  /** The YouTube player is in the page (after the first press of play). */
  ytLoaded = $state(false);
  /** iPhones may want a tap on the video itself the first time. */
  needsTap = $state(false);
  /** Still asking the server which recording this is. */
  loading = $state(true);
  playing = $state(false);
  /** Waiting for data (start, seek). */
  buffering = $state(false);
  time = $state(0);
  duration = $state(0);
  rate = $state(1);
  loop = $state<Loop>({ a: null, b: null, on: false });
  countIn = $state(false);
  /** Count-in beats still to come (shown on the play button); 0 = not counting. */
  counting = $state(0);
  expanded = $state(true);
  peaks = $state<Float32Array | null>(null);
  peaksState = $state<'idle' | 'loading' | 'ready' | 'none'>('idle');
  lyrics = $state<TrackLyrics | null>(null);
  error = $state('');
  /** Map-sections mode, and the marks being made. */
  mapping = $state(false);
  draft = $state<TrackSectionMark[]>([]);
  saving = $state(false);

  private audio: HTMLAudioElement | null = null;
  private raf = 0;
  private countTimers: ReturnType<typeof setTimeout>[] = [];
  private clicks: (AudioBufferSourceNode | null)[] = [];
  private destroyed = false;
  private yt: YouTubeEngine | null = null;
  private ytHost: HTMLElement | null = null;
  private poll: ReturnType<typeof setInterval> | 0 = 0;
  private tapTimer: ReturnType<typeof setTimeout> | 0 = 0;
  private lastT = 0;
  private lastAt = 0;
  /** Where a YouTube video should start when the player is made. */
  private startAt = 0;
  /** The source and id now loaded (changes reset the player). */
  private loadedKey = '';
  private getBpm: () => number | null;
  private getTimeSig: () => string;

  constructor(songId: number, tempo: { bpm: () => number | null; timeSig: () => string }) {
    this.songId = songId;
    this.getBpm = tempo.bpm;
    this.getTimeSig = tempo.timeSig;
    const p = loadPrefs();
    this.rate = p.rate;
    this.countIn = p.countIn;
    this.expanded = p.expanded;
  }

  /** Which source plays: this person's preference, else the song's default (see youtube.ts). */
  get source(): PlaySource | null {
    return pickSource({
      navidrome: !!this.state?.track,
      youtube: !!this.video?.video,
      pref: this.video?.source_pref ?? '',
      def: this.video?.default_source ?? '',
    });
  }
  get isYouTube() {
    return this.source === 'youtube';
  }
  /** Navidrome has a recording (the source switcher shows). */
  get hasRecording() {
    return !!this.state?.track;
  }
  /** What's playing, either source (for YouTube: the channel as artist, no album or cover). */
  get track(): TrackInfo | null {
    const src = this.source;
    if (src === 'navidrome') return this.state?.track ?? null;
    const v = this.video?.video;
    if (src === 'youtube' && v) return { id: v.id, title: v.title || 'YouTube video', artist: v.channel, album: '', duration: v.duration, cover_id: '' };
    return null;
  }
  get canEdit() {
    return this.isYouTube ? !!this.video?.can_edit : !!this.state?.can_edit;
  }
  /** Section maps belong to the song's video, not someone's own pick. */
  get canMap() {
    return this.canEdit && (!this.isYouTube || !this.video?.personal);
  }
  get marks(): TrackSectionMark[] {
    return (this.isYouTube ? this.video?.sections : this.state?.sections) ?? [];
  }
  /** Seconds; the element's once known, else the server's. */
  get length() {
    return this.duration || this.track?.duration || 0;
  }
  /** The song has a tempo, so the count-in can click. */
  get canCountIn() {
    return validBpm(this.getBpm());
  }

  async load() {
    this.loading = true;
    const [s, v] = await Promise.all([
      // 404 (off, or no access), offline: no recording.
      media.track(this.songId).catch(() => null),
      media.video(this.songId).catch((e) => (e instanceof NetworkError ? 'offline' : null)),
    ]);
    if (this.destroyed) return;
    this.state = s;
    if (v === 'offline') {
      this.video = cachedVideo(this.songId);
      this.videoCached = !!this.video;
    } else {
      this.video = v;
      cacheVideo(this.songId, v);
    }
    this.changed();
    this.loading = false;
  }

  /** A new answer from the server (load, a different recording chosen…). */
  apply(s: TrackState) {
    this.state = s;
    this.changed();
  }

  /** A new YouTube answer (a video chosen, the source switched…). */
  applyVideo(v: VideoState) {
    this.video = v;
    this.videoCached = false;
    cacheVideo(this.songId, v);
    this.changed();
  }

  /** The source or what it plays changed: start over with it. */
  private changed() {
    const t = this.track;
    const key = t ? `${this.source}:${t.id}:${this.isYouTube ? (this.video?.video?.start ?? 0) : ''}` : '';
    if (key === this.loadedKey) return;
    this.loadedKey = key;
    this.reset();
    this.startAt = this.isYouTube ? (this.video?.video?.start ?? 0) : 0;
    this.time = this.startAt;
    if (t && this.source === 'navidrome') this.loadLyrics(t.id);
  }

  /** The player was opened on a song with nothing to play: look for a video (with a key on the server). */
  async findVideo(): Promise<VideoState | null> {
    this.finding = true;
    this.error = '';
    try {
      const v = await media.findVideo(this.songId);
      if (!this.destroyed) this.applyVideo(v);
      return v;
    } catch (e) {
      this.error = (e as Error).message;
      return null;
    } finally {
      this.finding = false;
    }
  }

  /** This person's preferred source for the song (the switcher). */
  async setSource(source: PlaySource) {
    this.error = '';
    try {
      this.applyVideo(await media.videoSource(this.songId, source));
    } catch (e) {
      this.error = (e as Error).message;
    }
  }

  // ---- The YouTube iframe ----

  /** The element the video lives in (the player bar's attachment). */
  videoHost = (el: HTMLElement) => {
    this.ytHost = el;
    return () => {
      if (this.ytHost === el) {
        this.dropYouTube();
        this.ytHost = null;
      }
    };
  };

  private makeYouTube(): YouTubeEngine | null {
    if (this.yt) return this.yt;
    const v = this.video?.video;
    if (!v || !this.ytHost) return null;
    this.buffering = true;
    this.ytLoaded = true;
    const start = this.startAt;
    this.yt = new YouTubeEngine(
      this.ytHost,
      v.id,
      start,
      {
        onReady: (d) => {
          if (d > 0) this.duration = d;
          this.yt?.setRate(this.rate);
          // The embed's start= is whole seconds; a loop point needs better.
          if (start % 1) this.yt?.seek(start);
        },
        onState: (st) => this.onYtState(st),
        onError: (code) => {
          this.playing = false;
          this.buffering = false;
          this.error = code === -1 ? "Couldn't load YouTube" : ytErrorText(code);
        },
      },
      `${v.title} on YouTube`,
    );
    // Autoplay that didn't start (iPhones want a tap on the video itself the first time).
    clearTimeout(this.tapTimer);
    this.tapTimer = setTimeout(() => {
      const st = this.yt?.state();
      if (this.yt && !this.playing && (st === YT_STATE.unstarted || st === YT_STATE.cued || st === undefined)) {
        this.needsTap = true;
        this.buffering = false;
      }
    }, 3500);
    return this.yt;
  }

  private onYtState(st: number) {
    const y = this.yt;
    if (!y) return;
    if (st === YT_STATE.playing) {
      this.needsTap = false;
      this.buffering = false;
      if (this.counting) {
        // Pressed play inside the video during a count-in: let it play.
        this.stopCount();
      }
      this.playing = true;
      const d = y.duration();
      if (d > 0) this.duration = d;
      this.startPoll();
    } else if (st === YT_STATE.buffering) {
      this.buffering = true;
    } else if (st === YT_STATE.paused) {
      this.buffering = false;
      if (!this.counting) this.playing = false;
      this.stopPoll();
      this.time = y.time();
    } else if (st === YT_STATE.ended) {
      this.playing = false;
      this.buffering = false;
      this.stopPoll();
      this.time = this.length;
    }
  }

  private startPoll() {
    this.stopPoll();
    this.lastT = this.yt?.time() ?? this.time;
    this.lastAt = performance.now();
    this.poll = setInterval(() => {
      const y = this.yt;
      if (!y) return;
      this.lastT = y.time();
      this.lastAt = performance.now();
      if (wrapDue(this.loop, this.lastT, this.rate) && !this.counting) this.loopBack();
    }, POLL_MS);
    const frame = () => {
      if (!this.poll) return;
      this.time = extrapolate(this.lastT, this.lastAt, performance.now(), this.rate, this.playing, this.length);
      this.raf = requestAnimationFrame(frame);
    };
    this.raf = requestAnimationFrame(frame);
  }

  private stopPoll() {
    if (this.poll) clearInterval(this.poll);
    this.poll = 0;
    cancelAnimationFrame(this.raf);
  }

  private dropYouTube() {
    this.stopPoll();
    clearTimeout(this.tapTimer);
    this.yt?.destroy();
    this.yt = null;
    this.ytLoaded = false;
    this.needsTap = false;
  }

  private reset() {
    this.stopCount();
    this.pause();
    this.dropYouTube();
    if (this.audio) {
      this.audio.removeAttribute('src');
      this.audio.load();
      this.audio = null;
    }
    this.time = 0;
    this.duration = 0;
    this.loop = { a: null, b: null, on: false };
    this.peaks = null;
    this.peaksState = 'idle';
    this.lyrics = null;
    this.error = '';
  }

  private async loadLyrics(id: string) {
    try {
      const l = await media.lyrics(id);
      if (this.track?.id === id && !this.destroyed) this.lyrics = l.synced && l.lines.length ? l : null;
    } catch {}
  }

  savePrefs() {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({ rate: this.rate, countIn: this.countIn, expanded: this.expanded }));
    } catch {}
  }

  // ---- Playback ----

  private element(): HTMLAudioElement | null {
    const t = this.track;
    if (!t || this.isYouTube) return null;
    if (this.audio) return this.audio;
    const a = new Audio();
    a.preload = 'auto';
    a.src = media.streamUrl(t.id);
    this.applyRate(a);
    a.addEventListener('loadedmetadata', () => {
      if (Number.isFinite(a.duration)) this.duration = a.duration;
    });
    a.addEventListener('durationchange', () => {
      if (Number.isFinite(a.duration)) this.duration = a.duration;
    });
    a.addEventListener('waiting', () => (this.buffering = true));
    a.addEventListener('playing', () => (this.buffering = false));
    a.addEventListener('canplay', () => (this.buffering = false));
    a.addEventListener('pause', () => {
      this.playing = false;
      cancelAnimationFrame(this.raf);
    });
    a.addEventListener('play', () => {
      this.playing = true;
      this.tick();
    });
    a.addEventListener('ended', () => {
      this.playing = false;
      this.time = this.length;
    });
    a.addEventListener('error', () => {
      if (!a.getAttribute('src')) return;
      this.playing = false;
      this.buffering = false;
      this.error = "Couldn't play the recording";
    });
    this.audio = a;
    this.mediaSession();
    return a;
  }

  // TODO: pitch-shift the recording to follow the sheet's transpose. An
  // <audio> element can only change speed (preservesPitch keeps the pitch),
  // so this needs a Web Audio pitch shifter (phase vocoder / granular
  // AudioWorklet) fed from the element: not cheap, left for later.
  private applyRate(a: HTMLAudioElement) {
    // Slower without the pitch dropping.
    const anyA = a as HTMLAudioElement & { webkitPreservesPitch?: boolean; mozPreservesPitch?: boolean };
    anyA.preservesPitch = true;
    anyA.webkitPreservesPitch = true;
    anyA.mozPreservesPitch = true;
    a.playbackRate = this.rate;
    a.defaultPlaybackRate = this.rate;
  }

  private tick = () => {
    const a = this.audio;
    if (!a || a.paused) return;
    this.time = a.currentTime;
    if (shouldWrap(this.loop, this.time) && !this.counting) {
      this.loopBack();
    }
    this.raf = requestAnimationFrame(this.tick);
  };

  private loopBack() {
    if (this.isYouTube) {
      const y = this.yt;
      if (!y || !loopReady(this.loop)) return;
      const start = this.loop.a;
      this.lastT = start;
      this.lastAt = performance.now();
      this.time = start;
      if (this.countIn && this.canCountIn) {
        y.pause();
        y.seek(start);
        this.countThen(() => this.yt?.play());
      } else y.seek(start);
      return;
    }
    const a = this.audio;
    if (!a || !loopReady(this.loop)) return;
    const start = this.loop.a;
    if (this.countIn && this.canCountIn) {
      a.pause();
      a.currentTime = start;
      this.time = start;
      this.countThen(() => this.audio?.play().catch(() => {}));
    } else {
      a.currentTime = start;
      this.time = start;
    }
  }

  /** Call from a tap or key press (browsers only start audio from one). */
  play() {
    // One player at a time: a Guitar Pro score or a tab line playing stops.
    claimAudio(this.audioId, () => this.pause());
    if (this.isYouTube) return this.playYouTube();
    const a = this.element();
    if (!a) return;
    this.error = '';
    unlockAudio(); // the count-in clicks use Web Audio
    // At the end, or outside the loop: start over (from A when looping).
    if (this.loop.on && loopReady(this.loop) && (a.currentTime < this.loop.a - 0.05 || a.currentTime >= this.loop.b)) {
      a.currentTime = this.loop.a;
      this.time = this.loop.a;
    } else if (a.ended) {
      a.currentTime = 0;
    }
    this.applyRate(a);
    this.loadPeaks();
    const go = () => {
      this.buffering = a.readyState < 3;
      a.play().catch((e: Error) => {
        this.buffering = false;
        if (e.name !== 'AbortError') this.error = "Couldn't play the recording";
      });
    };
    if (this.countIn && this.canCountIn && this.loop.on) this.countThen(go);
    else go();
  }

  private playYouTube() {
    this.error = '';
    unlockAudio(); // the count-in clicks use Web Audio
    const len = this.length;
    // At the end, or outside the loop: start over (from A when looping).
    if (this.loop.on && loopReady(this.loop) && (this.time < this.loop.a - 0.05 || this.time >= this.loop.b)) this.time = this.loop.a;
    else if (len && this.time >= len - 0.25) this.time = 0;
    const first = !this.yt;
    if (first) {
      // The first press makes the player, which starts by itself (autoplay).
      if (this.time > 0) this.startAt = this.time;
      this.makeYouTube();
      return;
    }
    const y = this.yt!;
    y.setRate(this.rate);
    y.seek(this.time);
    this.lastT = this.time;
    this.lastAt = performance.now();
    if (this.countIn && this.canCountIn && this.loop.on) {
      this.playing = true;
      this.countThen(() => this.yt?.play());
    } else y.play();
  }

  pause() {
    this.stopCount();
    this.yt?.pause();
    this.stopPoll();
    this.audio?.pause();
    this.playing = false;
    cancelAnimationFrame(this.raf);
  }

  toggle() {
    if (this.playing || this.counting) this.pause();
    else this.play();
  }

  seek(t: number) {
    const len = this.length;
    const to = Math.max(0, len ? Math.min(len - 0.05, t) : t);
    if (this.isYouTube) {
      this.time = to;
      this.lastT = to;
      this.lastAt = performance.now();
      if (this.yt) this.yt.seek(to);
      else this.startAt = to;
      return;
    }
    const a = this.element();
    if (!a) return;
    a.currentTime = to;
    this.time = to;
  }

  skip(d: number) {
    this.seek((this.audio?.currentTime ?? this.time) + d);
  }

  setRate(r: number) {
    this.rate = this.isYouTube ? ytRate(clampRate(r)) : clampRate(r);
    if (this.audio) this.applyRate(this.audio);
    this.yt?.setRate(this.rate);
    this.savePrefs();
  }

  // ---- Loop ----

  markA() {
    this.loop = setA(this.loop, this.time, this.length);
  }
  markB() {
    this.loop = setB(this.loop, this.time, this.length);
  }
  setLoop(a: number, b: number, on = true) {
    this.loop = { a, b, on };
  }
  /** Drag a loop end on the waveform. */
  moveEnd(which: 'a' | 'b', t: number) {
    const l = this.loop;
    if (which === 'a' && l.a !== null) this.loop = nudgeEnd(l, 'a', t - l.a, this.length);
    if (which === 'b' && l.b !== null) this.loop = nudgeEnd(l, 'b', t - l.b, this.length);
  }
  nudge(which: 'a' | 'b', d: number) {
    this.loop = nudgeEnd(this.loop, which, d, this.length);
  }
  toggleLoop() {
    if (loopReady(this.loop)) this.loop = { ...this.loop, on: !this.loop.on };
  }
  clearLoop() {
    this.loop = { a: null, b: null, on: false };
  }
  /** Loop a stretch and play it from the start. */
  loopSpan(a: number, b: number) {
    this.setLoop(a, b, true);
    this.seek(a);
    if (!this.playing) this.play();
  }
  setCountIn(on: boolean) {
    this.countIn = on;
    this.savePrefs();
  }

  // ---- Mapping sections ----

  startMapping(initial: TrackSectionMark[]) {
    this.draft = initial.map((m) => ({ ...m }));
    this.mapping = true;
    this.expanded = true;
  }
  /** Stamps a section's start at the current time (replacing an earlier stamp for it). */
  stamp(line: number, label: string) {
    const t = Math.round((this.isYouTube ? (this.yt?.time() ?? this.time) : (this.audio?.currentTime ?? this.time)) * 100) / 100;
    this.draft = [...this.draft.filter((m) => m.line !== line), { line, label, t }].sort((a, b) => a.t - b.t);
  }
  unstamp(line: number) {
    this.draft = this.draft.filter((m) => m.line !== line);
  }
  undoStamp() {
    // The most recent stamp is the latest in time while mapping along.
    this.draft = this.draft.slice(0, -1);
  }
  cancelMapping() {
    this.mapping = false;
    this.draft = [];
  }
  async saveMapping() {
    this.saving = true;
    try {
      if (this.isYouTube) this.applyVideo(await media.saveVideoSections(this.songId, this.draft));
      else this.apply(await media.saveSections(this.songId, this.draft));
      this.mapping = false;
      this.draft = [];
    } catch (e) {
      this.error = (e as Error).message;
    }
    this.saving = false;
  }

  // ---- Count-in ----

  private countThen(then: () => void) {
    this.stopCount();
    const bpm = this.getBpm();
    const ctx = unlockAudio();
    if (!validBpm(bpm) || !ctx) {
      then();
      return;
    }
    const beats = countInBeats(this.getTimeSig());
    const start = ctx.currentTime + 0.06;
    const { clicks, resume } = countInSchedule(bpm, beats, this.rate, start);
    const lag = outputDelay();
    this.counting = beats;
    clicks.forEach((t, i) => {
      this.clicks.push(metronomeClickAt(t, metroSettings.voice, i === 0 ? 'down' : 'beat', metroSettings.volume));
      this.countTimers.push(setTimeout(() => (this.counting = beats - i), Math.max(0, (t - ctx.currentTime + lag) * 1000)));
    });
    // The recording comes in on the next downbeat (the element has little latency of its own).
    this.countTimers.push(
      setTimeout(
        () => {
          this.counting = 0;
          this.countTimers = [];
          this.clicks = [];
          then();
        },
        Math.max(0, (resume - ctx.currentTime + lag) * 1000),
      ),
    );
  }

  private stopCount() {
    for (const t of this.countTimers) clearTimeout(t);
    this.countTimers = [];
    for (const c of this.clicks)
      try {
        c?.stop();
      } catch {}
    this.clicks = [];
    this.counting = 0;
  }

  // ---- Waveform ----

  /** Fetches the file once and works out its waveform (big files: a plain bar). */
  async loadPeaks() {
    const t = this.track;
    if (!t || this.isYouTube || this.peaksState !== 'idle') return;
    const cached = peakCache.get(t.id);
    if (cached) {
      this.peaks = cached;
      this.peaksState = 'ready';
      return;
    }
    const conn = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
    if (conn?.saveData) {
      this.peaksState = 'none';
      return;
    }
    this.peaksState = 'loading';
    try {
      const res = await fetch(media.streamUrl(t.id), { headers: { 'X-Requested-With': 'fetch' } });
      const size = Number(res.headers.get('Content-Length') || 0);
      if (!res.ok || size > MAX_WAVEFORM_BYTES) {
        res.body?.cancel().catch(() => {});
        throw new Error('skip');
      }
      const buf = await res.arrayBuffer();
      if (buf.byteLength > MAX_WAVEFORM_BYTES) throw new Error('skip');
      const ctx = unlockAudio() ?? new OfflineAudioContext(1, 1, 44100);
      const audio = await ctx.decodeAudioData(buf);
      const chans = Array.from({ length: Math.min(2, audio.numberOfChannels) }, (_, i) => audio.getChannelData(i));
      const peaks = computePeaks(chans, PEAK_BUCKETS);
      peakCache.set(t.id, peaks);
      if (this.track?.id !== t.id || this.destroyed) return;
      this.peaks = peaks;
      this.peaksState = 'ready';
      if (!this.duration && audio.duration) this.duration = audio.duration;
    } catch {
      if (this.track?.id === t.id) this.peaksState = 'none';
    }
  }

  // ---- Lock screen / headset buttons ----

  private mediaSession() {
    const ms = navigator.mediaSession;
    const t = this.track;
    if (!ms || !t) return;
    try {
      ms.metadata = new MediaMetadata({
        title: t.title,
        artist: t.artist,
        album: t.album,
        artwork: t.cover_id ? [{ src: media.coverUrl(t.cover_id, 512), sizes: '512x512' }] : [],
      });
      ms.setActionHandler('play', () => this.play());
      ms.setActionHandler('pause', () => this.pause());
      ms.setActionHandler('seekbackward', () => this.skip(-5));
      ms.setActionHandler('seekforward', () => this.skip(5));
      ms.setActionHandler('seekto', (d) => d.seekTime !== undefined && this.seek(d.seekTime));
    } catch {}
  }

  destroy() {
    this.destroyed = true;
    releaseAudio(this.audioId);
    this.reset();
    const ms = navigator.mediaSession;
    if (ms) {
      try {
        ms.metadata = null;
        for (const a of ['play', 'pause', 'seekbackward', 'seekforward', 'seekto'] as MediaSessionAction[]) ms.setActionHandler(a, null);
      } catch {}
    }
  }
}
