// The studio's sound: a strip per track (amp, EQ, compressor, fader, pan,
// sends), shared reverbs, and the master strip with its limiter; and the
// player that starts each region's audio on the sample. The same classes
// play live and render the bounce (on an OfflineAudioContext).
//
// Some of the browser's nodes are late by design (the compressor looks
// ahead 6 ms, an oversampled waveshaper filters twice), and the jam's own
// desk ends in a compressor. Each chain's delay is measured once by sending
// a click through it, and a track's audio is started that much early, so
// everything lands together with the jam: `after` is how much later than
// scheduled the whole mix comes out.

import { roomImpulse } from '../../audio/synth';
import type { MixSettings, Track, TrackFX } from '../types';
import { ampStage, cabImpulse, chainKey, COMP, compNode, CURVE_IN, delaySeconds, faderGain, shaperCurve, type AmpStage } from './fx';
import { fadeGain, type Piece } from './place';
import workletUrl from './studio.worklet.js?url&no-inline';

const loaded = new WeakMap<BaseAudioContext, Promise<boolean>>();
/** The studio's processors on a context (false: no AudioWorklet here). */
export function loadWorklet(ctx: BaseAudioContext): Promise<boolean> {
  let p = loaded.get(ctx);
  if (!p) {
    p = ctx.audioWorklet ? ctx.audioWorklet.addModule(workletUrl).then(() => true) : Promise.resolve(false);
    loaded.set(ctx, p);
    p.catch(() => loaded.delete(ctx));
  }
  return p;
}

const impulses = new Map<string, Float32Array<ArrayBuffer>[]>();
function impulse(ctx: BaseAudioContext, key: string, make: (sr: number) => Float32Array[]): AudioBuffer {
  const k = `${key}@${ctx.sampleRate}`;
  let d = impulses.get(k);
  if (!d) impulses.set(k, (d = make(ctx.sampleRate).map((x) => Float32Array.from(x))));
  const b = ctx.createBuffer(d.length, d[0].length, ctx.sampleRate);
  d.forEach((x, i) => b.copyToChannel(x, i));
  return b;
}

function filter(ctx: BaseAudioContext, type: BiquadFilterType, hz: number, gain = 0, q = 0.7): BiquadFilterNode {
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = hz;
  f.gain.value = gain;
  f.Q.value = q;
  return f;
}

function gainNode(ctx: BaseAudioContext, v: number): GainNode {
  const g = ctx.createGain();
  g.gain.value = v;
  return g;
}

interface Chain {
  in: AudioNode;
  out: AudioNode;
  set(fx: TrackFX | undefined, at: number, now: boolean): void;
}

/** The insert effects of a track: amp, then EQ, then compressor. */
function buildChain(ctx: BaseAudioContext, fx: TrackFX | undefined): Chain {
  const input = gainNode(ctx, 1);
  let last: AudioNode = input;
  const add = <T extends AudioNode>(n: T): T => {
    last.connect(n);
    last = n;
    return n;
  };
  const setters: ((fx: TrackFX | undefined, to: (p: AudioParam, v: number) => void) => void)[] = [];
  if (fx?.amp?.on) {
    const s0 = ampStage(fx.amp);
    const hp = add(filter(ctx, 'highpass', s0.hp));
    const shaper = (asym: number) => {
      const pre = add(gainNode(ctx, 1));
      const w = add(ctx.createWaveShaper());
      w.curve = shaperCurve(asym);
      w.oversample = '4x';
      return pre;
    };
    const g1 = shaper(s0.asym);
    // The lopsided curve leaves a little DC: the next high-pass takes it.
    const ihp = add(filter(ctx, 'highpass', s0.mid.hp));
    const ilp = add(filter(ctx, 'lowpass', s0.mid.lp));
    const g2 = shaper(s0.asym / 2);
    const bass = add(filter(ctx, 'lowshelf', 140));
    const mid = add(filter(ctx, 'peaking', s0.tone.midHz, 0, 0.6));
    const treble = add(filter(ctx, 'highshelf', 2200));
    if (fx.amp.cab) {
      const cab = ctx.createConvolver();
      cab.normalize = false;
      cab.buffer = impulse(ctx, 'cab:' + s0.cab, (sr) => [cabImpulse(sr, s0.cab)]);
      add(cab);
    } else add(filter(ctx, 'highpass', 30));
    const out = add(gainNode(ctx, 1));
    setters.push((f, to) => {
      if (!f?.amp) return;
      const s: AmpStage = ampStage(f.amp);
      to(hp.frequency, s.hp);
      to(g1.gain, s.gain1 / CURVE_IN);
      to(ihp.frequency, s.mid.hp);
      to(ilp.frequency, s.mid.lp);
      to(g2.gain, s.gain2 / CURVE_IN);
      to(bass.gain, s.tone.bass);
      to(mid.gain, s.tone.mid);
      to(treble.gain, s.tone.treble);
      to(out.gain, s.out);
    });
  }
  if (fx?.eq?.on) {
    const cut = add(filter(ctx, 'highpass', 10));
    const low = add(filter(ctx, 'lowshelf', 160));
    const mid = add(filter(ctx, 'peaking', 1200, 0, 0.9));
    const high = add(filter(ctx, 'highshelf', 5000));
    setters.push((f, to) => {
      if (!f?.eq) return;
      to(cut.frequency, Math.max(10, f.eq.cut));
      to(low.gain, f.eq.low);
      to(mid.gain, f.eq.mid);
      to(mid.frequency, f.eq.freq);
      to(high.gain, f.eq.high);
    });
  }
  if (fx?.comp?.on) {
    const c = add(ctx.createDynamicsCompressor());
    const g = add(gainNode(ctx, 1));
    setters.push((f, to) => {
      const n = compNode(f?.comp ?? COMP);
      to(c.threshold, n.threshold);
      to(c.ratio, n.ratio);
      to(c.knee, n.knee);
      to(c.attack, n.attack);
      to(c.release, n.release);
      to(g.gain, n.gain);
    });
  }
  const chain: Chain = {
    in: input,
    out: last,
    set(f, at, now) {
      const to = (p: AudioParam, v: number) => {
        if (now) p.value = v;
        else p.setTargetAtTime(v, at, 0.02);
      };
      for (const s of setters) s(f, to);
    },
  };
  chain.set(fx, 0, true);
  return chain;
}

// ---- how late each chain is ----

const lateness = new Map<string, number>();
const latenessOnTheWay = new Map<string, Promise<number>>();

async function timeClick(sr: number, wire: (ctx: OfflineAudioContext, src: AudioNode, out: AudioNode) => void | Promise<void>, level = 0.01): Promise<number> {
  const at = Math.round(sr * 0.05);
  const ctx = new OfflineAudioContext(1, Math.round(sr * 0.2), sr);
  const b = ctx.createBuffer(1, 1, sr);
  b.getChannelData(0)[0] = level;
  const src = ctx.createBufferSource();
  src.buffer = b;
  await wire(ctx, src, ctx.destination);
  src.start(at / sr);
  const d = (await ctx.startRendering()).getChannelData(0);
  let top = 0;
  for (const v of d) top = Math.max(top, Math.abs(v));
  if (!(top > 0)) return 0;
  // Where the sound arrives: the first sample near its peak (filters ring after it, not before).
  const i = d.findIndex((v) => Math.abs(v) >= top * 0.7);
  return Math.max(0, (i - at) / sr);
}

function measure(key: string, run: () => Promise<number>): Promise<number> {
  const have = lateness.get(key);
  if (have !== undefined) return Promise.resolve(have);
  let p = latenessOnTheWay.get(key);
  if (!p) {
    p = run()
      .catch(() => 0)
      .then((v) => {
        lateness.set(key, v);
        latenessOnTheWay.delete(key);
        return v;
      });
    latenessOnTheWay.set(key, p);
  }
  return p;
}

/** A flat set of effects for a chain: its delay doesn't depend on the knobs. */
function plain(fx: TrackFX | undefined): TrackFX {
  const flat = { on: true, low: 0, mid: 0, high: 0, freq: 1000, cut: 0 };
  return {
    ...(fx?.amp?.on ? { amp: { ...fx.amp, drive: 0, bass: 0.5, mid: 0.5, treble: 0.5, level: 1 } } : {}),
    ...(fx?.eq?.on ? { eq: flat } : {}),
    ...(fx?.comp?.on ? { comp: { on: true, thresh: -1, ratio: 1, makeup: 0 } } : {}),
  };
}

const chainLate = (sr: number, fx: TrackFX | undefined) => {
  const key = chainKey(fx);
  if (key === '||') return Promise.resolve(0);
  return measure(`${key}@${sr}`, () =>
    timeClick(sr, (ctx, src, out) => {
      const c = buildChain(ctx, plain(fx));
      src.connect(c.in);
      c.out.connect(out);
    }),
  );
};
/** The jam's desk: its compressor's look-ahead (engine.svelte.ts JamGraph). */
const jamLate = (sr: number) => measure(`jam@${sr}`, () => timeClick(sr, (ctx, src, out) => void src.connect(ctx.createDynamicsCompressor()).connect(out)));
const masterLate = (sr: number) =>
  measure(`master@${sr}`, () =>
    timeClick(sr, async (ctx, src, out) => {
      const m = await makeMaster(ctx);
      src.connect(m.input);
      m.output.connect(out);
    }),
  );

/** Measures every chain these tracks use (quick, and only the first time). */
export async function measureTracks(sr: number, tracks: Track[]): Promise<void> {
  await Promise.all([jamLate(sr), masterLate(sr), ...tracks.map((t) => chainLate(sr, t.fx))]);
}
const known = (key: string) => lateness.get(key) ?? 0;
/** How much later than scheduled the mix comes out of the graph: the jam's desk, then the master's. */
export const mixLate = (sr: number, master = true) => known(`jam@${sr}`) + (master ? known(`master@${sr}`) : 0);

// ---- the master ----

export class Master {
  readonly input: GainNode;
  readonly output: GainNode;
  readonly meter: AnalyserNode;
  /** null: no AudioWorklet, the browser's compressor stands in. */
  readonly limiter: AudioNode;
  private on: AudioParam | null = null;

  constructor(ctx: BaseAudioContext, worklet: boolean) {
    this.input = gainNode(ctx, 1);
    this.output = gainNode(ctx, 1);
    this.meter = ctx.createAnalyser();
    this.meter.fftSize = 2048;
    if (worklet) {
      const n = new AudioWorkletNode(ctx, 'tbn-limit', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit' });
      this.on = n.parameters.get('on') ?? null;
      this.limiter = n;
    } else {
      const c = ctx.createDynamicsCompressor();
      c.threshold.value = -2;
      c.knee.value = 0;
      c.ratio.value = 20;
      c.attack.value = 0.001;
      c.release.value = 0.12;
      this.limiter = c;
    }
    this.input.connect(this.limiter).connect(this.output);
    this.output.connect(this.meter);
  }

  set(m: MixSettings, at: number) {
    this.input.gain.setTargetAtTime(faderGain(m.vol), at, 0.02);
    this.on?.setValueAtTime(m.limiter ? 1 : 0, at);
  }

  disconnect() {
    this.output.disconnect();
    this.limiter.disconnect();
  }
}

async function makeMaster(ctx: BaseAudioContext): Promise<Master> {
  return new Master(ctx, await loadWorklet(ctx).catch(() => false));
}
export { makeMaster };

// ---- a track's strip ----

class Strip {
  readonly input: GainNode;
  readonly meter: AnalyserNode;
  private chain: Chain;
  private key: string;
  private fader: GainNode;
  private pan: StereoPannerNode;
  private echo: { send: GainNode; line: DelayNode; fb: GainNode } | null = null;
  private room: { kind: string; send: GainNode } | null = null;

  constructor(
    private ctx: BaseAudioContext,
    private out: AudioNode,
    private reverb: (kind: 'room' | 'hall') => AudioNode,
    t: Track,
  ) {
    this.input = gainNode(ctx, 1);
    this.fader = gainNode(ctx, 0);
    this.pan = ctx.createStereoPanner();
    this.meter = ctx.createAnalyser();
    this.meter.fftSize = 1024;
    this.fader.connect(this.pan).connect(out);
    this.pan.connect(this.meter);
    this.key = chainKey(t.fx);
    this.chain = buildChain(ctx, t.fx);
    this.input.connect(this.chain.in);
    this.chain.out.connect(this.fader);
  }

  set(t: Track, heard: boolean, bpm: number, at: number, now = false) {
    const to = (p: AudioParam, v: number) => {
      if (now) p.value = v;
      else p.setTargetAtTime(v, at, 0.015);
    };
    const key = chainKey(t.fx);
    if (key !== this.key) {
      this.input.disconnect();
      this.chain.out.disconnect();
      this.chain = buildChain(this.ctx, t.fx);
      this.input.connect(this.chain.in);
      this.chain.out.connect(this.fader);
      this.key = key;
    }
    this.chain.set(t.fx, at, now);
    to(this.fader.gain, heard ? faderGain(t.vol) : 0);
    to(this.pan.pan, t.pan);
    // Sends come after the fader and the pan: turning a track down takes its echoes along.
    const d = t.fx?.delay;
    if (d?.on && !this.echo) {
      const send = gainNode(this.ctx, 0);
      const line = this.ctx.createDelay(2);
      line.delayTime.value = delaySeconds(d.note, bpm);
      const dark = filter(this.ctx, 'lowpass', 3400);
      const thin = filter(this.ctx, 'highpass', 180);
      const fb = gainNode(this.ctx, 0);
      this.pan.connect(send).connect(line).connect(dark).connect(thin);
      thin.connect(fb).connect(line);
      thin.connect(this.out);
      this.echo = { send, line, fb };
    }
    if (this.echo) {
      to(this.echo.send.gain, d?.on ? d.mix : 0);
      to(this.echo.fb.gain, d?.on ? d.fb : 0);
      if (d?.on) to(this.echo.line.delayTime, delaySeconds(d.note, bpm));
    }
    const r = t.fx?.reverb;
    if (r?.on && this.room?.kind !== r.kind) {
      this.room?.send.disconnect();
      const send = gainNode(this.ctx, 0);
      this.pan.connect(send).connect(this.reverb(r.kind));
      this.room = { kind: r.kind, send };
    }
    if (this.room) to(this.room.send.gain, r?.on ? r.mix * 1.4 : 0);
  }

  get late() {
    return known(`${this.key}@${this.ctx.sampleRate}`);
  }

  disconnect() {
    this.input.disconnect();
    this.pan.disconnect();
    this.fader.disconnect();
  }
}

// ---- playing ----

interface Voice {
  src: AudioBufferSourceNode;
  gain: GainNode;
  until: number;
}

/** A stretch of the song handed to the audio clock: song second `sec` sounds at `time`. */
interface Run {
  time: number;
  sec: number;
  dur: number;
}

export type AudioOf = (take: string) => AudioBuffer | undefined;

export class TrackPlayer {
  private strips = new Map<string, Strip>();
  private pieces = new Map<string, Piece[]>();
  private voices = new Map<string, Voice[]>();
  private runs: Run[] = [];
  /** Song second up to which pieces have been started. */
  private edge = -Infinity;
  private rooms = new Map<string, ConvolverNode>();
  private bpm = 90;
  private tracks: Track[] = [];
  private heard: boolean[] = [];

  constructor(
    private ctx: BaseAudioContext,
    private out: AudioNode,
    private audio: AudioOf,
  ) {}

  private reverb = (kind: 'room' | 'hall'): AudioNode => {
    let c = this.rooms.get(kind);
    if (!c) {
      c = this.ctx.createConvolver();
      c.buffer = impulse(this.ctx, 'rev:' + kind, (sr) => roomImpulse(sr, kind === 'hall' ? 2.6 : 0.9));
      c.connect(this.out);
      this.rooms.set(kind, c);
    }
    return c;
  };

  strip(id: string) {
    return this.strips.get(id);
  }

  /** The mixer's settings (live: they glide). */
  setTracks(tracks: Track[], heard: boolean[], at: number, now = false) {
    this.tracks = tracks;
    this.heard = heard;
    const ids = new Set(tracks.map((t) => t.id));
    for (const [id, s] of this.strips)
      if (!ids.has(id)) {
        s.disconnect();
        this.strips.delete(id);
      }
    tracks.forEach((t, i) => {
      let s = this.strips.get(t.id);
      const fresh = !s;
      if (!s) this.strips.set(t.id, (s = new Strip(this.ctx, this.out, this.reverb, t)));
      s.set(t, heard[i], this.bpm, at, now || fresh);
    });
  }

  /** Echoes follow the tempo. */
  setTempo(bpm: number, at: number) {
    if (Math.abs(bpm - this.bpm) < 0.01) return;
    this.bpm = bpm;
    this.tracks.forEach((t, i) => t.fx?.delay?.on && this.strips.get(t.id)?.set(t, this.heard[i], bpm, at));
  }

  /** What each track plays. While playing, what's sounding changes over at `at`. */
  setPieces(pieces: Map<string, Piece[]>, at?: number) {
    this.pieces = pieces;
    if (at === undefined || !this.runs.length) return;
    this.stopVoices(at);
    this.runs.forEach((r, i) => {
      const end = r.time + r.dur;
      if (end <= at) return;
      const from = Math.max(at, r.time);
      this.begin(from, r.sec + from - r.time, end - from, -Infinity);
      const next = this.runs[i + 1];
      if (next) this.stopVoices(next.time);
    });
  }

  private follows(a: Run, b: Run) {
    return Math.abs(a.time + a.dur - b.time) < 1e-4 && Math.abs(a.sec + a.dur - b.sec) < 1e-4;
  }

  /** The song's next `dur` seconds, from `sec`, sound at `time`. */
  cell(time: number, sec: number, dur: number) {
    const last = this.runs[this.runs.length - 1];
    const run = { time, sec, dur };
    const on = !!last && this.follows(last, run);
    if (on) last.dur = time + dur - last.time;
    else {
      // A loop came round, or a jump: what was playing stops there.
      if (last) this.stopVoices(time);
      this.runs.push(run);
      if (this.runs.length > 4) this.runs.shift();
    }
    this.begin(time, sec, dur, on ? this.edge : -Infinity);
  }

  /** Starts what begins in [sec, sec + dur) and, unless it did (it starts before `done`), what's under way at `sec`. */
  private begin(time: number, sec: number, dur: number, done: number) {
    this.edge = sec + dur;
    for (const [id, list] of this.pieces) {
      const strip = this.strips.get(id);
      if (!strip) continue;
      for (const x of list) if (x.t0 < this.edge && x.t1 > sec && x.t0 >= done) this.start(id, strip, x, time, sec);
    }
  }

  private start(id: string, strip: Strip, x: Piece, time: number, sec: number) {
    const buf = this.audio(x.take);
    if (!buf) return;
    // The first sample of the take there is to hear.
    const s0 = Math.max(x.t0, sec, x.t0 - x.at);
    const s1 = Math.min(x.t1, x.t0 - x.at + buf.duration);
    if (s1 - s0 < 0.001) return;
    const shift = known(`jam@${this.ctx.sampleRate}`) - strip.late;
    let when = time + (s0 - sec) + shift;
    let from = s0;
    if (when < this.ctx.currentTime) {
      from += this.ctx.currentTime - when;
      when = this.ctx.currentTime;
      if (s1 - from < 0.001) return;
    }
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const g = this.ctx.createGain();
    const p = g.gain;
    const at = (t: number) => when + (t - from);
    // Fades in the song's time (a start in the middle of one picks it up there).
    const curve = (a: number, b: number, f: (t: number) => number) => {
      const t0 = Math.max(a, from);
      const len = b - t0 - 2e-5; // (clear of whatever comes next)
      if (len <= 1e-4) return;
      const n = Math.max(2, Math.min(128, Math.ceil(len * 2000)));
      p.setValueCurveAtTime(
        Float32Array.from({ length: n }, (_, i) => x.gain * f(t0 + (len * i) / (n - 1))),
        at(t0),
        len,
      );
    };
    const inEnd = Math.min(x.t0 + x.in.len, x.t1);
    const outStart = Math.max(inEnd, x.t1 - x.out.len);
    // Entering a region part way: a short fade, or it clicks.
    const mid = from > x.t0 + 1e-4 && from >= inEnd && from < outStart - 0.004;
    if (mid) {
      p.setValueAtTime(0, when);
      p.linearRampToValueAtTime(x.gain, when + 0.003);
    } else p.setValueAtTime(from < inEnd ? x.gain * fadeGain(x.in.shape, (from - x.t0) / x.in.len) : x.gain, when);
    if (from < inEnd) curve(x.t0, inEnd, (t) => fadeGain(x.in.shape, (t - x.t0) / x.in.len));
    if (s1 > outStart) curve(outStart, x.t1, (t) => fadeGain(x.out.shape, (x.t1 - t) / x.out.len));
    src.connect(g).connect(strip.input);
    src.start(when, x.at + from - x.t0, s1 - from);
    const v: Voice = { src, gain: g, until: at(s1) };
    const list = this.voices.get(id) ?? [];
    list.push(v);
    this.voices.set(id, list);
    src.onended = () => {
      g.disconnect();
      const l = this.voices.get(id);
      if (l) this.voices.set(id, l.filter((k) => k !== v));
    };
  }

  private stopVoices(at: number) {
    const jam = known(`jam@${this.ctx.sampleRate}`);
    for (const [id, list] of this.voices) {
      const t = Math.max(this.ctx.currentTime, at + jam - (this.strips.get(id)?.late ?? 0));
      for (const v of list) {
        if (v.until <= t) continue;
        // A second gain, so a fade already on the first can't get in the way.
        const g = this.ctx.createGain();
        g.gain.setValueAtTime(1, t);
        g.gain.linearRampToValueAtTime(0, t + 0.004);
        const s = this.strips.get(id);
        v.gain.disconnect();
        if (s) v.gain.connect(g).connect(s.input);
        try {
          v.src.stop(t + 0.005);
        } catch {}
      }
      this.voices.set(id, []);
    }
  }

  stop(at: number) {
    this.stopVoices(at);
    this.runs = [];
  }

  disconnect() {
    for (const s of this.strips.values()) s.disconnect();
    for (const r of this.rooms.values()) r.disconnect();
    this.strips.clear();
    this.rooms.clear();
  }
}

