// The metronome player: one app-wide metronome. Clicks are scheduled a
// little ahead on the audio clock (see rhythm.ts), and the beat shown on
// screen follows what's actually heard, output latency included.
//
// It belongs to whoever started it: a song (the reader's metronome sheet)
// stops it when you leave the song; started from the Metronome page it keeps
// going while you browse, with the floating pill to stop it.

import { audioTime, metronomeClickAt, outputDelay, unlockAudio } from '../audio/engine';
import type { ClickVoice } from '../audio/synth';
import { clampBpm, MAX_BPM, MIN_BPM } from '../tempo';
import { holdWakeLock, releaseWakeLock } from '../wakelock';
import {
  clicksUntil,
  cycleAccent,
  DEFAULT_TRAINER,
  fitAccents,
  isMeter,
  meterLayout,
  startCursor,
  trainerBpm,
  type Accent,
  type Click,
  type Cursor,
  type Feel,
  type MeterId,
  type Rhythm,
  type Subdivision,
  type Trainer,
} from './rhythm';

export interface MetroSettings {
  bpm: number;
  meter: MeterId;
  feel: Feel;
  subdivision: Subdivision;
  /** Accents per meter (and feel), so each keeps its own. */
  accents: Record<string, Accent[]>;
  voice: ClickVoice;
  volume: number;
  /** Off: visual only (on stage). */
  sound: boolean;
  /** Bars of count-in. */
  countIn: 0 | 1 | 2;
  trainer: Trainer;
}

const KEY = 'sg.metronome';
const DEFAULTS: MetroSettings = {
  bpm: 100,
  meter: '4/4',
  feel: 'dotted',
  subdivision: 1,
  accents: {},
  voice: 'wood',
  volume: 0.8,
  sound: true,
  countIn: 0,
  trainer: DEFAULT_TRAINER,
};

function load(): MetroSettings {
  try {
    const s = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') } as MetroSettings;
    s.bpm = clampBpm(Number(s.bpm) || DEFAULTS.bpm);
    if (!isMeter(s.meter)) s.meter = DEFAULTS.meter;
    if (s.feel !== 'eighth') s.feel = 'dotted';
    if (![1, 2, 3, 4].includes(s.subdivision)) s.subdivision = 1;
    if (!['wood', 'soft', 'beep'].includes(s.voice)) s.voice = 'wood';
    if (!(s.volume >= 0 && s.volume <= 1)) s.volume = DEFAULTS.volume;
    if (![0, 1, 2].includes(s.countIn)) s.countIn = 0;
    s.trainer = { ...DEFAULT_TRAINER, ...(typeof s.trainer === 'object' ? s.trainer : {}) };
    if (typeof s.accents !== 'object' || !s.accents) s.accents = {};
    s.sound = s.sound !== false;
    return s;
  } catch {
    return { ...DEFAULTS, accents: {} };
  }
}

export const metroSettings = $state<MetroSettings>(load());

/** What's playing and where it is, for the display. */
export const metro = $state({
  running: false,
  /** Who started it: a song's sheet, or the Metronome page. */
  owner: null as 'song' | 'page' | null,
  /** Which song (the reader's key), when a song owns it. */
  songKey: '',
  bar: 0,
  beat: -1,
  sub: 0,
  countIn: false,
  /** Goes up on every beat heard (restarts pulse animations). */
  pulse: 0,
  /** Goes up on every bar's first beat. */
  downbeat: 0,
  /** The tempo being played (the speed trainer changes it). */
  bpm: 0,
});

/** Where settings come from: the page's own (saved), or a song's tempo (not saved over the page's). */
let songTempo = false;
let savedTempo = { bpm: metroSettings.bpm, meter: metroSettings.meter, feel: metroSettings.feel };

export function saveMetro() {
  if (!songTempo) savedTempo = { bpm: metroSettings.bpm, meter: metroSettings.meter, feel: metroSettings.feel };
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...$state.snapshot(metroSettings), ...savedTempo }));
  } catch {}
}

const accentKey = (s: Pick<MetroSettings, 'meter' | 'feel'>) => `${s.meter}|${s.feel}`;

/** The beats and their accents for the current meter. */
export function currentAccents(): Accent[] {
  const layout = meterLayout(metroSettings.meter, metroSettings.feel);
  return fitAccents(metroSettings.accents[accentKey(metroSettings)], layout.accents);
}

export function setAccent(i: number) {
  const a = currentAccents();
  if (i < 0 || i >= a.length) return;
  a[i] = cycleAccent(a[i]);
  metroSettings.accents[accentKey(metroSettings)] = a;
  saveMetro();
}

export function resetAccents() {
  delete metroSettings.accents[accentKey(metroSettings)];
  saveMetro();
}

/** Change meter or feel; the subdivision goes to what suits it (triplets for 6/8 in two). */
export function setMeter(meter: MeterId, feel: Feel = metroSettings.feel) {
  metroSettings.meter = meter;
  metroSettings.feel = feel;
  metroSettings.subdivision = meterLayout(meter, feel).subdivision;
  saveMetro();
}

export function setBpm(v: number) {
  const b = Math.round(clampBpm(v));
  if (b === metroSettings.bpm) return;
  metroSettings.bpm = b;
  if (!metro.running || !metroSettings.trainer.on) metro.bpm = b;
  saveMetro();
}

/** Use a song's tempo and time signature (not saved over the Metronome page's own). */
export function loadSongTempo(bpm: number | null, meter: MeterId) {
  songTempo = true;
  if (bpm !== null) metroSettings.bpm = Math.round(clampBpm(bpm));
  if (meter !== metroSettings.meter) {
    metroSettings.meter = meter;
    metroSettings.subdivision = meterLayout(meter, metroSettings.feel).subdivision;
  }
  metro.bpm = metroSettings.bpm;
}

/** Back to the Metronome page's own tempo. */
export function loadPageTempo() {
  if (!songTempo) return;
  songTempo = false;
  metroSettings.bpm = savedTempo.bpm;
  if (metroSettings.meter !== savedTempo.meter || metroSettings.feel !== savedTempo.feel) setMeter(savedTempo.meter, savedTempo.feel);
  metro.bpm = metroSettings.bpm;
}

export { MIN_BPM, MAX_BPM };

// ---- playing ----

const LOOKAHEAD = 0.2; // seconds of clicks scheduled ahead
const TICK_MS = 25;

let timer: ReturnType<typeof setInterval> | null = null;
let frame = 0;
let cursor: Cursor | null = null;
let useAudio = false;
let queue: Click[] = [];
let pending: { src: AudioBufferSourceNode; time: number }[] = [];

const clock = () => (useAudio ? (audioTime() ?? performance.now() / 1000) : performance.now() / 1000);

function rhythmFor(bar: number): Rhythm {
  const s = metroSettings;
  const layout = meterLayout(s.meter, s.feel);
  return {
    bpm: trainerBpm(s.bpm, s.trainer, bar),
    beats: layout.beats,
    subdivision: s.subdivision,
    accents: currentAccents(),
  };
}

function schedule() {
  if (!cursor) return;
  const now = clock();
  // Back from a long stall (a hidden tab): skip ahead rather than rattle off the missed clicks.
  if (cursor.time < now - 0.05) {
    const r = rhythmFor(cursor.bar);
    const step = 60 / r.bpm / Math.max(1, r.subdivision);
    cursor = { ...cursor, time: cursor.time + Math.ceil((now - cursor.time) / step) * step };
  }
  const { clicks, cursor: next } = clicksUntil(cursor, rhythmFor, now + LOOKAHEAD);
  cursor = next;
  const s = metroSettings;
  for (const c of clicks) {
    queue.push(c);
    if (useAudio && s.sound && c.sound && s.volume > 0) {
      const src = metronomeClickAt(c.time, s.voice, c.sound, s.volume);
      if (src) pending.push({ src, time: c.time });
    }
  }
  pending = pending.filter((p) => p.time > now - 0.5);
  if (queue.length > 256) queue = queue.slice(-64);
}

function follow() {
  const heard = clock() - (useAudio ? outputDelay() : 0);
  let last: Click | null = null;
  while (queue.length && queue[0].time <= heard) last = queue.shift()!;
  if (last) {
    metro.bar = last.bar;
    metro.countIn = last.countIn;
    if (last.sub === 0 || last.beat !== metro.beat) {
      metro.beat = last.beat;
      metro.pulse++;
      if (last.beat === 0) metro.downbeat++;
    }
    metro.sub = last.sub;
    metro.bpm = rhythmFor(last.bar).bpm;
  }
  frame = requestAnimationFrame(follow);
}

/**
 * Start the metronome. Call from a tap/click (it starts the audio). With
 * sound off, or without Web Audio, it still runs, silently, on the screen.
 */
export function startMetronome(owner: 'song' | 'page', songKey = '') {
  stopMetronome();
  useAudio = !!unlockAudio();
  metro.running = true;
  metro.owner = owner;
  metro.songKey = songKey;
  metro.bar = 0;
  metro.beat = -1;
  metro.sub = 0;
  metro.bpm = metroSettings.bpm;
  queue = [];
  // A moment's grace so the first click isn't clipped while the audio wakes up.
  cursor = startCursor(clock() + 0.12, metroSettings.countIn);
  metro.countIn = metroSettings.countIn > 0;
  schedule();
  timer = setInterval(schedule, TICK_MS);
  frame = requestAnimationFrame(follow);
  holdWakeLock('metronome');
}

export function stopMetronome() {
  if (timer) clearInterval(timer);
  timer = null;
  cancelAnimationFrame(frame);
  const now = clock();
  for (const p of pending) {
    if (p.time > now - 0.01) {
      try {
        p.src.stop();
      } catch {}
    }
  }
  pending = [];
  queue = [];
  cursor = null;
  metro.running = false;
  metro.owner = null;
  metro.songKey = '';
  metro.beat = -1;
  metro.countIn = false;
  releaseWakeLock('metronome');
}

export function toggleMetronome(owner: 'song' | 'page', songKey = '') {
  if (metro.running) stopMetronome();
  else startMetronome(owner, songKey);
}

/** A song going away stops the metronome it started. */
export function stopIfSong(songKey: string) {
  if (metro.running && metro.owner === 'song' && metro.songKey === songKey) stopMetronome();
}
