// The Web Audio side: one AudioContext, created lazily inside a user
// gesture (iOS and Chrome only allow audio to start from one), a small
// guitar-body EQ and room per timbre, and voices that strum.

import { renderClick, renderNote, roomImpulse, type ClickKind, type ClickVoice, type Timbre } from './synth';

export type StrumStyle = 'strum' | 'arpeggio';

interface Chain {
  input: GainNode;
}

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let failed = false;
const chains = new Map<Timbre, Chain>();
const buffers = new Map<string, AudioBuffer>();
let voices: { src: AudioBufferSourceNode; gain: GainNode }[] = [];

type AudioCtor = typeof AudioContext;

/**
 * Create or wake the AudioContext. Call it synchronously from a tap/click
 * handler. Returns null where Web Audio isn't available; never throws.
 */
export function unlockAudio(): AudioContext | null {
  if (failed) return null;
  try {
    if (!ctx) {
      const Ctor: AudioCtor | undefined =
        window.AudioContext ?? (window as unknown as { webkitAudioContext?: AudioCtor }).webkitAudioContext;
      if (!Ctor) {
        failed = true;
        return null;
      }
      ctx = new Ctor({ latencyHint: 'interactive' });
      master = ctx.createGain();
      // Several strings at once: a gentle compressor keeps the sum from clipping.
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.knee.value = 12;
      comp.ratio.value = 3;
      comp.attack.value = 0.004;
      comp.release.value = 0.25;
      master.connect(comp).connect(ctx.destination);
      // iOS: playing a silent buffer inside the gesture fully unlocks output.
      const silent = ctx.createBuffer(1, 1, ctx.sampleRate);
      const s = ctx.createBufferSource();
      s.buffer = silent;
      s.connect(ctx.destination);
      s.start();
    }
    // 'suspended' before the first gesture, 'interrupted' after a call on iOS.
    if (ctx.state !== 'running') ctx.resume().catch(() => {});
    return ctx;
  } catch {
    failed = true;
    return null;
  }
}

function chainFor(c: AudioContext, timbre: Timbre): Chain {
  const have = chains.get(timbre);
  if (have) return have;
  const input = c.createGain();
  let last: AudioNode = input;
  const add = (type: BiquadFilterType, freq: number, gain = 0, q = 0.8) => {
    const f = c.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.gain.value = gain;
    f.Q.value = q;
    last.connect(f);
    last = f;
  };
  if (timbre === 'piano') {
    add('lowshelf', 180, 2);
    add('highshelf', 5000, -3);
    add('lowpass', 9000, 0, 0.5);
  } else if (timbre === 'bass') {
    // Round and warm, with some growl at 700 Hz so phone speakers carry it.
    add('highpass', 32, 0, 0.7);
    add('lowshelf', 120, 3);
    add('peaking', 700, 3, 1.1);
    add('lowpass', 2600, 0, 0.6);
  } else {
    // A hollow body: air resonance low down, a top-plate bump, softened highs.
    const ukulele = timbre === 'ukulele';
    add('highpass', ukulele ? 160 : 70, 0, 0.7);
    add('peaking', ukulele ? 260 : 105, 4, 1.4);
    add('peaking', ukulele ? 520 : 220, 2.5, 1.2);
    add('peaking', 2600, 1.5, 1);
    add('highshelf', 5200, -5);
  }
  const dry = c.createGain();
  dry.gain.value = 0.9;
  const wet = c.createGain();
  wet.gain.value = timbre === 'piano' ? 0.2 : timbre === 'bass' ? 0.06 : 0.14;
  const room = c.createConvolver();
  const [l, r] = roomImpulse(c.sampleRate);
  const ir = c.createBuffer(2, l.length, c.sampleRate);
  ir.getChannelData(0).set(l);
  ir.getChannelData(1).set(r);
  room.buffer = ir;
  last.connect(dry).connect(master!);
  last.connect(room).connect(wet).connect(master!);
  const chain = { input };
  chains.set(timbre, chain);
  return chain;
}

function bufferFor(c: AudioContext, midi: number, timbre: Timbre): AudioBuffer {
  const key = `${timbre}:${midi}`;
  let b = buffers.get(key);
  if (!b) {
    const data = renderNote(c.sampleRate, midi, timbre);
    b = c.createBuffer(1, data.length, c.sampleRate);
    b.getChannelData(0).set(data);
    buffers.set(key, b);
  }
  return b;
}

/** Let whatever is still ringing die away quickly, like a hand on the strings. */
function damp(at: number) {
  for (const v of voices) {
    try {
      v.gain.gain.cancelScheduledValues(at);
      v.gain.gain.setTargetAtTime(0, at, 0.025);
      v.src.stop(at + 0.25);
    } catch {}
  }
  voices = [];
}

export interface PlayOptions {
  timbre: Timbre;
  style: StrumStyle;
  /** 0..1 */
  volume: number;
}

/**
 * Play notes in the order given (low string first): a quick strum, or a
 * slower arpeggio. Needs unlockAudio() to have returned a context.
 */
export function playNotes(notes: number[], opts: PlayOptions): void {
  const c = ctx;
  if (!c || !master || !notes.length) return;
  try {
    const now = c.currentTime + 0.012;
    damp(now);
    master.gain.setValueAtTime(Math.max(0, Math.min(1, opts.volume)) ** 1.6, now);
    const chain = chainFor(c, opts.timbre);
    const piano = opts.timbre === 'piano';
    const bass = opts.timbre === 'bass';
    const step = opts.style === 'arpeggio' || bass ? (piano ? 0.13 : bass ? 0.18 : 0.12) : piano ? 0.007 : 0.022;
    const level = 0.62 / Math.sqrt(notes.length);
    notes.forEach((midi, i) => {
      const src = c.createBufferSource();
      src.buffer = bufferFor(c, midi, opts.timbre);
      const gain = c.createGain();
      // A little human unevenness: the strum lands lighter on the top strings.
      const vel = level * (opts.style === 'strum' && !piano ? 1 - i * 0.04 : 1);
      gain.gain.value = vel;
      src.connect(gain).connect(chain.input);
      const jitter = opts.style === 'strum' ? ((i * 37) % 5) * 0.0012 : 0;
      src.start(now + i * step + jitter);
      const v = { src, gain };
      voices.push(v);
      src.onended = () => {
        voices = voices.filter((x) => x !== v);
        gain.disconnect();
      };
    });
  } catch {
    // Audio is a nicety: never let it break the page.
  }
}

// ---- strumming patterns ----

/** The audio clock, for scheduling; null before audio has started. */
export function audioTime(): number | null {
  return ctx && ctx.state !== 'closed' ? ctx.currentTime : null;
}

let chuckBuf: AudioBuffer | null = null;

/** A short burst of noise: the scratch of strings muted under the hand. */
function chuckBuffer(c: AudioContext): AudioBuffer {
  if (chuckBuf && chuckBuf.sampleRate === c.sampleRate) return chuckBuf;
  const n = Math.round(c.sampleRate * 0.07);
  const b = c.createBuffer(1, n, c.sampleRate);
  const d = b.getChannelData(0);
  let s = 12345;
  let lp = 0;
  for (let i = 0; i < n; i++) {
    s = (s * 1103515245 + 12345) >>> 0;
    const white = (s / 4294967296) * 2 - 1;
    lp += 0.45 * (white - lp); // take the hiss off
    d[i] = lp * Math.exp(-i / (c.sampleRate * 0.012));
  }
  chuckBuf = b;
  return b;
}

export interface StrumOptions {
  timbre: Timbre;
  /** 0..1, the user's volume. */
  volume: number;
  /** Up-strum: high strings first. */
  reverse: boolean;
  /** Relative loudness of this stroke, 0..1.3. */
  level: number;
  /** A choked "chuck". */
  muted: boolean;
  /** Palm-muted: short and dark, low strings. */
  palm: boolean;
}

/**
 * One strum of a pattern, at audio time `when` (scheduled ahead). Whatever
 * is still ringing stops as it lands, as under a real strumming hand.
 */
export function strumAt(notes: number[], when: number, o: StrumOptions): void {
  const c = ctx;
  if (!c || !master || !notes.length) return;
  try {
    damp(when);
    master.gain.setValueAtTime(Math.max(0, Math.min(1, o.volume)) ** 1.6, when);
    const chain = chainFor(c, o.timbre);
    const piano = o.timbre === 'piano';
    let order = o.palm ? notes.slice(0, 3) : notes;
    // An up-strum mostly catches the top strings.
    if (o.reverse) order = (order.length > 4 && !piano ? order.slice(-4) : order).slice().reverse();
    const step = piano ? 0.004 : o.reverse ? 0.007 : 0.009;
    const level = (0.62 / Math.sqrt(order.length)) * o.level;
    const choke = o.muted || o.palm;
    order.forEach((midi, i) => {
      const src = c.createBufferSource();
      src.buffer = bufferFor(c, midi, o.timbre);
      const gain = c.createGain();
      const t = when + i * step;
      const vel = level * (o.muted ? 0.35 : 1) * (1 - i * 0.03);
      gain.gain.setValueAtTime(vel, t);
      if (choke) {
        gain.gain.setTargetAtTime(0, t + (o.muted ? 0.008 : 0.05), o.muted ? 0.015 : 0.06);
        src.stop(t + (o.muted ? 0.12 : 0.45));
      }
      src.connect(gain).connect(chain.input);
      src.start(t);
      const v = { src, gain };
      voices.push(v);
      src.onended = () => {
        voices = voices.filter((x) => x !== v);
        gain.disconnect();
      };
    });
    if (o.muted) {
      const src = c.createBufferSource();
      src.buffer = chuckBuffer(c);
      const bp = c.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = piano ? 900 : 1600;
      bp.Q.value = 0.9;
      const g = c.createGain();
      g.gain.value = 0.55 * o.level;
      src.connect(bp).connect(g).connect(chain.input);
      src.start(when);
      src.onended = () => g.disconnect();
    }
  } catch {
    // Audio is a nicety.
  }
}

// ---- single notes (tab playback) ----

export interface NoteOptions {
  timbre: Timbre;
  /** 0..1, the user's volume. */
  volume: number;
  /** Relative loudness, 0..1.3. */
  level: number;
  /** A dead (muted) note: a short, dark click at the string's pitch. */
  muted?: boolean;
}

/** A note ringing on one string: stop it, or bend/slide it (legato, no new pick). */
export interface NoteHandle {
  midi: number;
  /** Stop at audio time `at` (a quick damp, like a finger coming off). */
  stop(at: number): void;
  /** Glide to another pitch: `over` 0 for a hammer-on/pull-off, longer for slides and bends. */
  glide(toMidi: number, at: number, over: number): void;
}

/**
 * One plucked note at audio time `when`, without damping anything else (tab
 * playback damps per string itself). Returns a handle, or null without audio.
 */
export function pluckAt(midi: number, when: number, o: NoteOptions): NoteHandle | null {
  const c = ctx;
  if (!c || !master) return null;
  try {
    master.gain.setValueAtTime(Math.max(0, Math.min(1, o.volume)) ** 1.6, when);
    const chain = chainFor(c, o.timbre);
    const src = c.createBufferSource();
    src.buffer = bufferFor(c, midi, o.timbre);
    const gain = c.createGain();
    const vel = 0.5 * o.level * (o.muted ? 0.5 : 1);
    gain.gain.setValueAtTime(vel, when);
    if (o.muted) {
      gain.gain.setTargetAtTime(0, when + 0.01, 0.012);
      src.stop(when + 0.1);
    }
    src.connect(gain).connect(chain.input);
    src.start(when);
    const v = { src, gain };
    voices.push(v);
    src.onended = () => {
      voices = voices.filter((x) => x !== v);
      gain.disconnect();
    };
    let stopped = false;
    let rateNow = 1; // where the last glide left the pitch
    return {
      midi,
      stop(at: number) {
        if (stopped) return;
        stopped = true;
        try {
          gain.gain.cancelScheduledValues(at);
          gain.gain.setTargetAtTime(0, at, 0.02);
          src.stop(at + 0.2);
        } catch {}
      },
      glide(toMidi: number, at: number, over: number) {
        try {
          const rate = Math.pow(2, (toMidi - midi) / 12);
          if (over > 0) {
            src.playbackRate.setValueAtTime(rateNow, at);
            src.playbackRate.linearRampToValueAtTime(rate, at + over);
          } else src.playbackRate.setValueAtTime(rate, at);
          rateNow = rate;
          // A legato note is a little quieter than the picked one.
          gain.gain.setTargetAtTime(vel * 0.8, at, 0.03);
        } catch {}
      },
    };
  } catch {
    return null;
  }
}

/** Stop the strings at `when` (a rest), or now. */
export function stopStrings(when?: number): void {
  if (!ctx) return;
  damp(when ?? ctx.currentTime);
}

/** A soft metronome tick at `when`; brighter on the bar's first beat. */
export function clickAt(when: number, accent: boolean, volume: number): void {
  const c = ctx;
  if (!c || !master) return;
  try {
    const osc = c.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = accent ? 1760 : 1320;
    const g = c.createGain();
    const peak = (accent ? 0.22 : 0.12) * Math.max(0, Math.min(1, volume));
    g.gain.setValueAtTime(0, when);
    g.gain.linearRampToValueAtTime(peak, when + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, when + 0.05);
    osc.connect(g).connect(c.destination);
    osc.start(when);
    osc.stop(when + 0.06);
    osc.onended = () => g.disconnect();
  } catch {}
}

// ---- metronome ----

let metroOut: GainNode | null = null;
const clickBufs = new Map<string, AudioBuffer>();

function clickBuffer(c: AudioContext, voice: ClickVoice, kind: ClickKind): AudioBuffer {
  const key = `${voice}:${kind}:${c.sampleRate}`;
  let b = clickBufs.get(key);
  if (!b) {
    const data = renderClick(c.sampleRate, voice, kind);
    b = c.createBuffer(1, data.length, c.sampleRate);
    b.getChannelData(0).set(data);
    clickBufs.set(key, b);
  }
  return b;
}

/**
 * A metronome click at audio time `when`. Returns the node, so clicks
 * scheduled ahead can be cancelled when the metronome stops.
 */
export function metronomeClickAt(when: number, voice: ClickVoice, kind: ClickKind, volume: number): AudioBufferSourceNode | null {
  const c = ctx;
  if (!c) return null;
  try {
    if (!metroOut) {
      metroOut = c.createGain();
      metroOut.connect(c.destination);
    }
    const src = c.createBufferSource();
    src.buffer = clickBuffer(c, voice, kind);
    const g = c.createGain();
    g.gain.value = Math.max(0, Math.min(1, volume)) ** 1.6;
    src.connect(g).connect(metroOut);
    src.start(Math.max(when, c.currentTime));
    src.onended = () => g.disconnect();
    return src;
  } catch {
    return null;
  }
}

/** Seconds between a sound being scheduled at currentTime and it leaving the speaker (Bluetooth: a lot). */
export function outputDelay(): number {
  if (!ctx) return 0;
  const c = ctx as AudioContext & { outputLatency?: number };
  return Math.min(0.5, Math.max(0, (c.outputLatency || 0) + (c.baseLatency || 0)));
}

/**
 * A single string's note for tuning by ear, A4 at `a4` Hz. Rings like a
 * plucked string; plucking again damps the last one.
 */
export function playReference(midi: number, timbre: Timbre, a4: number, volume: number): void {
  const c = ctx;
  if (!c || !master) return;
  try {
    const now = c.currentTime + 0.01;
    damp(now);
    master.gain.setValueAtTime(Math.max(0, Math.min(1, volume)) ** 1.6, now);
    const src = c.createBufferSource();
    src.buffer = bufferFor(c, midi, timbre);
    src.playbackRate.value = a4 / 440; // the synth is tuned to A440
    const gain = c.createGain();
    gain.gain.value = 0.7;
    src.connect(gain).connect(chainFor(c, timbre).input);
    src.start(now);
    const v = { src, gain };
    voices.push(v);
    src.onended = () => {
      voices = voices.filter((x) => x !== v);
      gain.disconnect();
    };
  } catch {}
}
