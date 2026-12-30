// The backing jam's sound: its own small mixing desk on an AudioContext
// (one bus per part, so mute/solo/volume move live), the synthesised kit,
// the app's guitar/bass/piano voices, a pad, and the lookahead clock. The
// same graph renders offline (OfflineAudioContext) for the WAV bounce.
// Only one thing plays at a time (exclusive.ts).

import { chordMidi } from '../../audio/voicing';
import { claimAudio, releaseAudio } from '../../audio/exclusive';
import { outputDelay, unlockAudio } from '../../audio/engine';
import { renderClick, renderNote, roomImpulse, type ClickKind, type Timbre } from '../../audio/synth';
import { parseTimeSig, type TimeSig } from '../../strum';
import type { DraftStructure, Feel, JamSettings, PartName } from '../types';
import { cellAt, JamClock, LOOKAHEAD, nextBar, TIMER_MS, type ClockCell } from './clock';
import { renderDrum } from './drumsynth';
import type { DrumInst } from './grooves';
import { barEvents, cellSeconds, clickEvents, partGains, powerChord, tempoMapOf, timeline, TPC, type JamBar, type JamEvent } from './plan';
import type { TempoMap } from '../arrange/tempo';
import { encodeWav } from './wav';

export interface JamSource {
  structure: DraftStructure;
  bpm: number;
  timeSig: string;
  feel: Feel;
  capo: number;
}

type Bus = PartName | 'click' | 'count';

/**
 * Recorded tracks playing along (studio/): told about every cell of the
 * song as it's handed to the audio clock. The studio loads on first use, so
 * the jam only knows this much of it.
 */
export interface JamExtra {
  /** The desk the jam plays into (the studio's master strip) instead of the speakers. */
  input: AudioNode;
  /** The song's next `dur` seconds, from second `sec`, sound at `time`; a jump or a loop shows as a break in either. */
  cell(time: number, sec: number, dur: number, bpm: number): void;
  /** Every time the clock wakes. */
  pump?(now: number): void;
  /** Something on the tracks is soloed. */
  soloed(): boolean;
  /** Seconds into the song when the last recording ends (the song plays on that far). */
  end(): number;
  stop(at: number): void;
  /** The part buses, for meters. */
  graph?(g: JamGraph): void;
}

/** The parts' gains with solos on both sides of the mixer: a soloed track silences the parts too. */
function mixGains(js: JamSettings | undefined, extra?: JamExtra | null): Record<PartName, number> {
  const g = partGains(js);
  if (extra?.soloed() && !Object.values(js?.parts ?? {}).some((p) => p?.solo)) for (const k of Object.keys(g) as PartName[]) g[k] = 0;
  return g;
}

export class JamGraph {
  readonly ctx: BaseAudioContext;
  private master: GainNode;
  private buses = new Map<Bus, GainNode>();
  private buffers = new Map<string, AudioBuffer>();
  private sources = new Set<AudioScheduledSourceNode>();
  private guitarVoices: { src: AudioBufferSourceNode; gain: GainNode }[] = [];
  private bassVoice: { src: AudioBufferSourceNode; gain: GainNode } | null = null;

  constructor(ctx: BaseAudioContext, out: AudioNode) {
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = 0.9;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -12;
    comp.knee.value = 10;
    comp.ratio.value = 3;
    comp.attack.value = 0.005;
    comp.release.value = 0.2;
    this.master.connect(comp).connect(out);
    const room = ctx.createConvolver();
    const [l, r] = roomImpulse(ctx.sampleRate, 1.1);
    const ir = ctx.createBuffer(2, l.length, ctx.sampleRate);
    ir.getChannelData(0).set(l);
    ir.getChannelData(1).set(r);
    room.buffer = ir;
    const wet = ctx.createGain();
    wet.gain.value = 0.16;
    room.connect(wet).connect(this.master);
    const parts: Bus[] = ['guitar', 'bass', 'drums', 'perc', 'keys', 'riff', 'click', 'count'];
    const pan: Record<Bus, number> = {
      riff: 0.2,
      guitar: -0.25,
      bass: 0,
      drums: 0,
      perc: 0.35,
      keys: 0.2,
      click: 0,
      count: 0,
    };
    const send: Record<Bus, number> = {
      riff: 0.45,
      guitar: 0.6,
      bass: 0.1,
      drums: 0.35,
      perc: 0.5,
      keys: 0.8,
      click: 0,
      count: 0,
    };
    for (const p of parts) {
      const g = ctx.createGain();
      let last: AudioNode = g;
      if (p === 'guitar' || p === 'riff')
        last = this.eq(g, [
          ['highpass', 80, 0],
          ['peaking', 110, 3],
          ['peaking', 2600, 1.5],
          ['highshelf', 5200, -4],
        ]);
      if (p === 'bass')
        last = this.eq(g, [
          ['highpass', 35, 0],
          ['lowshelf', 110, 2],
          ['peaking', 700, 2],
          ['lowpass', 2600, 0],
        ]);
      const panner = ctx.createStereoPanner();
      panner.pan.value = pan[p];
      last.connect(panner).connect(this.master);
      if (send[p] > 0) {
        const s = ctx.createGain();
        s.gain.value = send[p];
        panner.connect(s).connect(room);
      }
      this.buses.set(p, g);
    }
    // The count-in clicks even with the click off: it's how you know when to come in.
    this.buses.get('count')!.gain.value = 0.75;
  }

  private eq(input: AudioNode, bands: [BiquadFilterType, number, number][]): AudioNode {
    let last = input;
    for (const [type, freq, gain] of bands) {
      const f = this.ctx.createBiquadFilter();
      f.type = type;
      f.frequency.value = freq;
      f.gain.value = gain;
      f.Q.value = 0.8;
      last.connect(f);
      last = f;
    }
    return last;
  }

  /** A part's bus (after its fader), for a meter. */
  bus(p: PartName): AudioNode {
    return this.buses.get(p)!;
  }

  setGains(g: Record<PartName, number>, click: number, at: number) {
    for (const [p, v] of Object.entries(g) as [PartName, number][]) this.buses.get(p)!.gain.setTargetAtTime(v ** 1.5, at, 0.02);
    this.buses.get('click')!.gain.setTargetAtTime(click, at, 0.02);
  }

  private buffer(key: string, make: () => Float32Array): AudioBuffer {
    let b = this.buffers.get(key);
    if (!b) {
      const data = make();
      b = this.ctx.createBuffer(1, data.length, this.ctx.sampleRate);
      b.getChannelData(0).set(data);
      this.buffers.set(key, b);
    }
    return b;
  }

  private start(buf: AudioBuffer, bus: Bus, when: number, vel: number, opts: { stopAt?: number; release?: number } = {}) {
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(vel, when);
    src.connect(g).connect(this.buses.get(bus)!);
    src.start(when);
    if (opts.stopAt !== undefined) {
      g.gain.setTargetAtTime(0, opts.stopAt, opts.release ?? 0.04);
      src.stop(opts.stopAt + (opts.release ?? 0.04) * 6);
    }
    this.sources.add(src);
    src.onended = () => {
      this.sources.delete(src);
      g.disconnect();
    };
    return { src, gain: g };
  }

  drum(inst: DrumInst, bus: 'drums' | 'perc', when: number, vel: number) {
    const b = this.buffer('d:' + inst, () => renderDrum(this.ctx.sampleRate, inst));
    // Hats choke each other, as one pair of cymbals.
    this.start(b, bus, when, vel);
  }

  click(kind: ClickKind, when: number, bus: 'click' | 'count' = 'click') {
    const b = this.buffer('c:' + kind, () => renderClick(this.ctx.sampleRate, 'wood', kind));
    this.start(b, bus, when, kind === 'sub' ? 0.5 : 0.9);
  }

  private note(midi: number, timbre: Timbre) {
    return this.buffer(`${timbre}:${midi}`, () => renderNote(this.ctx.sampleRate, midi, timbre));
  }

  strum(notes: number[], when: number, e: Extract<JamEvent, { part: 'guitar' }>) {
    // Whatever rings stops as the next stroke lands.
    for (const v of this.guitarVoices) {
      try {
        v.gain.gain.cancelScheduledValues(when);
        v.gain.gain.setTargetAtTime(0, when, 0.02);
        v.src.stop(when + 0.2);
      } catch {}
    }
    this.guitarVoices = [];
    const s = e.sound;
    if (s.stop || !notes.length) return;
    let order = s.palm ? notes.slice(0, 3) : notes;
    if (s.reverse) order = (order.length > 4 ? order.slice(-4) : order).slice().reverse();
    const step = s.reverse ? 0.007 : 0.009;
    const level = (0.6 / Math.sqrt(order.length)) * s.level;
    const choke = s.muted || s.palm;
    order.forEach((m, i) => {
      const t = when + i * step;
      const v = this.start(
        this.note(m, 'guitar'),
        'guitar',
        t,
        level * (s.muted ? 0.35 : 1) * (1 - i * 0.03),
        choke
          ? {
              stopAt: t + (s.muted ? 0.01 : 0.06),
              release: s.muted ? 0.015 : 0.06,
            }
          : {},
      );
      this.guitarVoices.push(v);
    });
  }

  bass(midi: number, when: number, dur: number, vel: number) {
    if (this.bassVoice) {
      try {
        this.bassVoice.gain.gain.cancelScheduledValues(when);
        this.bassVoice.gain.gain.setTargetAtTime(0, when, 0.015);
        this.bassVoice.src.stop(when + 0.1);
      } catch {}
    }
    this.bassVoice = this.start(this.note(midi, 'bass'), 'bass', when, 0.8 * vel, { stopAt: when + dur, release: 0.05 });
  }

  piano(notes: number[], when: number, dur: number, vel: number) {
    const lv = (0.5 / Math.sqrt(Math.max(1, notes.length))) * vel;
    notes.forEach((m, i) =>
      this.start(this.note(m, 'piano'), 'keys', when + i * 0.003, lv, {
        stopAt: when + Math.max(0.12, dur),
        release: 0.12,
      }),
    );
  }

  /** One picked note of a chord (arpeggios): rings for `ring` seconds. */
  pluck(midi: number, when: number, ring: number, vel: number, bus: 'guitar' | 'keys' = 'guitar') {
    this.start(this.note(midi, bus === 'keys' ? 'piano' : 'guitar'), bus, when, (bus === 'keys' ? 0.3 : 0.4) * vel, { stopAt: when + Math.max(0.08, ring), release: 0.12 });
  }

  /** One note of a riff lane: rings for its length, then lets go; bends, vibrato, dead and muted notes. */
  riffNote(midi: number, when: number, dur: number, vel: number, timbre: Timbre, fx: { bend?: number; release?: boolean; vib?: boolean; dead?: boolean; pm?: boolean } = {}, bus: 'riff' | 'bass' = 'riff') {
    const level = (timbre === 'piano' ? 0.45 : timbre === 'bass' && bus === 'bass' ? 0.8 : 0.55) * vel;
    const { src } = this.start(this.note(midi, timbre), bus, when, level, { stopAt: when + Math.max(fx.dead ? 0.02 : 0.06, dur), release: fx.dead || fx.pm ? 0.03 : 0.07 });
    const d = src.detune;
    if (fx.bend && d) {
      const peak = when + Math.min(0.25, Math.max(0.04, dur * 0.5));
      if (fx.release) {
        d.setValueAtTime(fx.bend, when);
        d.linearRampToValueAtTime(0, peak);
      } else {
        d.setValueAtTime(0, when);
        d.linearRampToValueAtTime(fx.bend, peak);
      }
    }
    if (fx.vib && d && dur > 0.12) {
      const lfo = this.ctx.createOscillator();
      lfo.frequency.value = 5.5;
      const depth = this.ctx.createGain();
      depth.gain.setValueAtTime(0, when);
      depth.gain.linearRampToValueAtTime(28, when + Math.min(0.3, dur * 0.4));
      lfo.connect(depth).connect(d);
      lfo.start(when);
      lfo.stop(when + dur + 0.4);
      this.sources.add(lfo);
      lfo.onended = () => {
        this.sources.delete(lfo);
        lfo.disconnect();
        depth.disconnect();
      };
    }
  }

  pad(notes: number[], when: number, dur: number, vel: number) {
    const c = this.ctx;
    const out = c.createGain();
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 1400;
    lp.Q.value = 0.5;
    out.gain.setValueAtTime(0, when);
    const level = (0.16 / Math.sqrt(Math.max(1, notes.length))) * vel;
    out.gain.linearRampToValueAtTime(level, when + Math.min(0.35, dur / 3));
    const end = when + dur;
    out.gain.setTargetAtTime(0, end, 0.25);
    out.connect(lp).connect(this.buses.get('keys')!);
    for (const m of notes) {
      for (const det of [-6, 6]) {
        const o = c.createOscillator();
        o.type = 'sawtooth';
        o.frequency.value = 440 * 2 ** ((m - 69) / 12);
        o.detune.value = det;
        o.connect(out);
        o.start(when);
        o.stop(end + 1.5);
        this.sources.add(o);
        o.onended = () => {
          this.sources.delete(o);
          o.disconnect();
        };
      }
    }
  }

  /** Silence everything scheduled (stop pressed). */
  stopAll(at: number) {
    for (const s of this.sources) {
      try {
        s.stop(at);
      } catch {}
    }
    this.sources.clear();
    this.guitarVoices = [];
    this.bassVoice = null;
  }

  disconnect() {
    try {
      this.master.disconnect();
    } catch {}
  }
}

/**
 * Plays one cell's share of a bar's events. `map` places each event inside
 * the cell exactly (a gradual tempo change bends time within it); without
 * one (the count-in) ticks are even.
 */
function playCell(graph: JamGraph, events: JamEvent[], c: ClockCell, capo: number, clickBus: 'click' | 'count' = 'click', map?: TempoMap) {
  const from = c.cell * TPC;
  const to = from + TPC;
  const tickSec = c.dur / TPC;
  const inMap = map && c.bar >= 0 && c.bar < map.length;
  for (const e of events) {
    if (e.tick < from || e.tick >= to) continue;
    const when = c.time + (inMap ? map!.offsetInCell(c.bar, c.cell, e.tick) : (e.tick - from) * tickSec);
    try {
      playEvent(graph, e, when, tickSec, capo, clickBus);
    } catch {
      // One sound failing mustn't stop the band.
    }
  }
}

function playEvent(graph: JamGraph, e: JamEvent, when: number, tickSec: number, capo: number, clickBus: 'click' | 'count') {
  switch (e.part) {
    case 'drums':
    case 'perc':
      graph.drum(e.hit, e.part, when, e.vel);
      break;
    case 'click':
      graph.click(e.kind, when, clickBus);
      break;
    case 'guitar': {
      const notes = !e.chord ? [] : e.power ? powerChord(e.chord).map((m) => m + capo) : chordMidi(e.chord, 'guitar', { capo }).notes;
      if (e.pick !== undefined) {
        if (notes.length) graph.pluck(notes[Math.min(notes.length - 1, e.pick % Math.max(1, notes.length))], when, (e.ring ?? TPC) * tickSec, e.sound.level);
      } else graph.strum(notes, when, e);
      break;
    }
    case 'bass':
      if (e.dead) graph.riffNote(e.midi + capo, when, 0.03, e.vel * 0.6, 'bass', { dead: true }, 'bass');
      else graph.bass(e.midi + capo, when, e.dur * tickSec, e.vel);
      break;
    case 'riff':
      // The riff's pitches are as they sound (the capo is already in them).
      graph.riffNote(e.midi, when, e.dur * tickSec, e.vel, e.voice, e);
      break;
    case 'keys': {
      const notes = chordMidi(e.chord, 'piano', { capo }).notes;
      if (e.pick !== undefined) {
        if (notes.length) graph.pluck(notes[e.pick % notes.length], when, e.dur * tickSec, e.vel, 'keys');
      } else if (e.style === 'pad') graph.pad(notes, when, e.dur * tickSec, e.vel);
      else graph.piano(notes, when, e.dur * tickSec, e.vel);
      break;
    }
  }
}

// ---- live playback ----

export const jam = $state({
  playing: false,
  /** The bar and cell being heard (bar < 0: counting in), or -1. */
  bar: -1,
  cell: -1,
  /** The section index being heard, or -1. */
  sec: -1,
  /** Loop these timeline bars [from, to), or null for the whole draft. */
  loop: null as [number, number] | null,
  /** Where play starts from when stopped (moved with ←/→). */
  cursor: 0,
  /** Which draft is playing (its id), or 0. */
  owner: 0,
});

const JAM_AUDIO = Symbol('jam');

interface Live {
  ctx: AudioContext;
  graph: JamGraph;
  clock: JamClock;
  timer: ReturnType<typeof setInterval>;
  frame: number;
  queue: ClockCell[];
  src: () => JamSource;
  jamSettings: () => JamSettings | undefined;
  tl: JamBar[];
  map: TempoMap;
  tlKey: unknown;
  tlBpm: number;
  ts: TimeSig;
  events: Map<number, JamEvent[]>;
  cachedBar: number;
  extra: JamExtra | null;
}

let live: Live | null = null;

function refreshTimeline(l: Live) {
  const s = l.src();
  const ts = parseTimeSig(s.timeSig);
  if (l.tlKey !== s.structure || ts.num !== l.ts.num || ts.den !== l.ts.den || s.bpm !== l.tlBpm) {
    l.tl = timeline(s.structure, s.timeSig, s.bpm);
    l.map = tempoMapOf(l.tl);
    l.tlKey = s.structure;
    l.tlBpm = s.bpm;
    l.ts = ts;
    // Bars already planned are planned again (the patterns may have moved).
    l.cachedBar = -1;
  }
}

function pump() {
  const l = live;
  if (!l) return;
  refreshTimeline(l);
  const s = l.src();
  const js = l.jamSettings();
  l.extra?.pump?.(l.ctx.currentTime);
  l.graph.setGains(mixGains(js, l.extra), js?.click ? 0.7 : 0, l.ctx.currentTime);
  const cells = l.clock.take(l.ctx.currentTime + LOOKAHEAD);
  for (const c of cells) {
    if (c.bar < 0) {
      // Count-in: clicks, every counted beat (in the first bar's time).
      const first = l.tl[0]?.ts ?? l.ts;
      const ev = clickEvents(l.tl[0]?.cells ?? l.ts.num, first)
        .map((e) => (e.part === 'click' && e.kind === 'sub' ? null : e))
        .filter((e): e is JamEvent => !!e);
      playCell(l.graph, ev, c, 0, 'count');
    } else {
      const bar = l.tl[c.bar];
      l.extra?.cell(c.time, l.map.secondsAt(c.bar, c.cell * TPC), c.dur, l.map.bpmAt(c.bar, c.cell * TPC));
      if (!bar) {
        // Past the end: recording on, or a recording ringing out.
        const last = l.tl[l.tl.length - 1];
        if (js?.click && last) playCell(l.graph, clickEvents(last.cells, last.ts), c, 0, 'click');
        l.queue.push(c);
        continue;
      }
      if (c.cell === 0 || l.cachedBar !== c.bar) {
        // Read the mixer and patterns as each bar starts (so changes apply from the next bar).
        l.events.set(c.bar, barEvents(bar, { ts: l.ts, feel: s.feel, jam: js, click: false }));
        l.cachedBar = c.bar;
      }
      playCell(l.graph, l.events.get(c.bar) ?? [], c, s.capo, 'click', l.map);
      if (js?.click) playCell(l.graph, clickEvents(bar.cells, bar.ts), c, 0, 'click', l.map);
    }
    l.queue.push(c);
  }
  if (l.clock.done && !l.queue.length) stopJam();
}

function frame() {
  const l = live;
  if (!l) return;
  const now = l.ctx.currentTime - outputDelay();
  const cur = cellAt(l.queue, now);
  if (cur) {
    const idx = l.queue.indexOf(cur);
    if (idx > 0) l.queue.splice(0, idx);
    if (jam.bar !== cur.bar) {
      jam.bar = cur.bar;
      jam.sec = cur.bar >= 0 ? (l.tl[cur.bar]?.sec ?? -1) : -1;
    }
    if (jam.cell !== cur.cell) jam.cell = cur.cell;
    if (l.clock.done && l.queue.length === 1 && now > cur.time + cur.dur) l.queue.length = 0;
  }
  if (l.clock.done && !l.queue.length) {
    stopJam();
    return;
  }
  l.frame = requestAnimationFrame(frame);
}

export interface StartOptions {
  owner: number;
  source: () => JamSource;
  settings: () => JamSettings | undefined;
  /** Bar to start from (default: the cursor, or the loop's start). */
  from?: number;
  countIn?: number;
  /** The recorded tracks. */
  extra?: JamExtra;
  /** Play straight through the loop (punching in). */
  ignoreLoop?: boolean;
  /** Stop before this bar. */
  to?: number;
  /** Keep going past the last bar until stopped (recording). */
  openEnd?: boolean;
}

/** Starts the jam (call from a click or key press: audio needs a gesture). */
export function startJam(o: StartOptions): boolean {
  stopJam();
  const ctx = unlockAudio();
  if (!ctx) return false;
  const s = o.source();
  const tl = timeline(s.structure, s.timeSig, s.bpm);
  if (!tl.length) return false;
  const map = tempoMapOf(tl);
  const ts = parseTimeSig(s.timeSig);
  claimAudio(JAM_AUDIO, stopJam);
  const extra = o.extra ?? null;
  const graph = new JamGraph(ctx, extra?.input ?? ctx.destination);
  extra?.graph?.(graph);
  const loopRange = () => jam.loop ?? ([0, live?.tl.length ?? tl.length] as [number, number]);
  let from = o.from ?? (jam.loop ? jam.loop[0] : jam.cursor);
  if (from < 0 || from >= (o.openEnd ? Infinity : lastBar(tl.length, map, extra))) from = 0;
  const looping = () => !o.ignoreLoop && !!jam.loop;
  const countIn = Math.max(0, Math.min(2, o.countIn ?? 0));
  const clock = new JamClock(
    {
      cells: (bar) => (bar < 0 ? (live?.tl[0]?.cells ?? ts.num) : ((live?.tl ?? tl)[bar] ?? (live?.tl ?? tl).at(-1))?.cells ?? ts.num),
      cellSeconds: (bar, cell) => {
        const l = live;
        const t = l?.tl ?? tl;
        if (bar < 0 || !t.length) return cellSeconds(t[0]?.bpm0 ?? o.source().bpm, t[0]?.ts ?? ts);
        return (l?.map ?? map).cellDur(bar, cell);
      },
      next: (bar) => {
        const [lf, lt] = loopRange();
        const len = live?.tl.length ?? tl.length;
        if (bar < 0) return bar + 1 < 0 ? bar + 1 : from;
        if (!looping()) {
          const end = o.openEnd ? Infinity : lastBar(len, live?.map ?? map, extra);
          return bar + 1 < Math.min(end, o.to ?? Infinity) ? bar + 1 : null;
        }
        // Outside the loop (it was set while playing): carry on until reaching it.
        if (bar < lf || bar >= lt) return bar + 1 < len ? bar + 1 : lf;
        return nextBar(bar, { from: lf, to: Math.min(lt, len), loop: true });
      },
    },
    ctx.currentTime + 0.08,
    countIn ? -countIn : from,
  );
  live = {
    ctx,
    graph,
    clock,
    timer: setInterval(pump, TIMER_MS),
    frame: 0,
    queue: [],
    src: o.source,
    jamSettings: o.settings,
    tl,
    map,
    tlKey: s.structure,
    tlBpm: s.bpm,
    ts,
    events: new Map(),
    cachedBar: -1,
    extra,
  };
  jam.playing = true;
  jam.owner = o.owner;
  jam.bar = countIn ? -countIn : from;
  jam.cell = 0;
  pump();
  live.frame = requestAnimationFrame(frame);
  return true;
}

/** Bars to play: the song's, or on until the last recording has ended. */
function lastBar(len: number, map: TempoMap, extra: JamExtra | null): number {
  const end = extra?.end() ?? 0;
  let n = len;
  while (n < len + 256 && map.secondsAt(n) < end - 0.01) n++;
  return n;
}

/** Where the jam is now, smoothly (bar and fractional tick), for a playhead; null when stopped or counting in. */
export function jamPosition(): { bar: number; tick: number } | null {
  const l = live;
  if (!l) return null;
  const now = l.ctx.currentTime - outputDelay();
  const cur = cellAt(l.queue, now);
  if (!cur || cur.bar < 0) return null;
  const f = Math.max(0, Math.min(1, (now - cur.time) / Math.max(1e-6, cur.dur)));
  return { bar: cur.bar, tick: (cur.cell + f) * TPC };
}

export function stopJam() {
  const l = live;
  if (!l) return;
  live = null;
  clearInterval(l.timer);
  cancelAnimationFrame(l.frame);
  l.graph.stopAll(l.ctx.currentTime);
  l.extra?.stop(l.ctx.currentTime);
  setTimeout(() => l.graph.disconnect(), 300);
  releaseAudio(JAM_AUDIO);
  if (jam.bar >= 0) jam.cursor = Math.min(jam.bar, l.tl.length - 1);
  jam.playing = false;
  jam.bar = -1;
  jam.cell = -1;
  jam.sec = -1;
}

/** Moves to a bar: playing, from the next bar boundary on; stopped, where play will start. */
export function seekJam(bar: number) {
  const len = live?.tl.length;
  const b = Math.max(0, len ? Math.min(len - 1, bar) : bar);
  jam.cursor = b;
  if (live) live.clock.jump(b);
}

/**
 * The song's bars have moved (someone else put a section in): what's playing
 * goes on where it is, and the loop and cursor go along. `to` says where a
 * bar is now. Call it as the new song goes in.
 */
export function moveJamBars(owner: number, to: (bar: number) => number) {
  if (live && jam.owner !== owner) return;
  jam.cursor = to(jam.cursor);
  if (jam.loop) {
    const [a, b] = jam.loop;
    const [x, y] = [to(a), to(b - 1) + 1];
    if (x !== a || y !== b) jam.loop = y > x ? [x, y] : null;
  }
  if (!live) return;
  live.clock.bar = to(live.clock.bar);
  for (const c of live.queue) c.bar = to(c.bar);
  if (jam.bar >= 0) jam.bar = to(jam.bar);
}

export function setJamLoop(range: [number, number] | null) {
  jam.loop = range;
}

// ---- bounce ----

export interface RenderOptions {
  from?: number;
  to?: number;
  /** Seconds of ring-out after the last bar. */
  tail?: number;
  sampleRate?: number;
}

export const MAX_RENDER_SECONDS = 8 * 60;

/**
 * Puts a stretch of the song on an offline context: bar `from` sounds `at`
 * seconds in. Returns a function that schedules what sounds before a time
 * (true once that's everything): thousands of notes waiting their turn would
 * slow the whole render down (renderFed feeds it as it goes).
 */
export function scheduleSong(ctx: BaseAudioContext, source: JamSource, settings: JamSettings | undefined, o: { from: number; to: number; at: number; extra?: JamExtra; parts?: boolean; only?: PartName }): (until: number) => boolean {
  const tl = timeline(source.structure, source.timeSig, source.bpm);
  const map = tempoMapOf(tl);
  const ts = parseTimeSig(source.timeSig);
  const graph = new JamGraph(ctx, o.extra?.input ?? ctx.destination);
  const gains = mixGains(settings, o.extra);
  if (o.parts === false || o.only) for (const k of Object.keys(gains) as PartName[]) if (k !== o.only) gains[k] = 0;
  const click = !!settings?.click && o.parts !== false && !o.only;
  graph.setGains(gains, click ? 0.7 : 0, 0);
  const clock = new JamClock(
    {
      cells: (b) => (tl[b] ?? tl[tl.length - 1]).cells,
      cellSeconds: (b, cell) => map.cellDur(b, cell),
      next: (b) => nextBar(b, { from: o.from, to: o.to, loop: false }),
    },
    o.at,
    o.from,
  );
  let cached = -1;
  let events: JamEvent[] = [];
  return (until) => {
    const cells = clock.take(until);
    for (const c of cells) {
      o.extra?.cell(c.time, map.secondsAt(c.bar, c.cell * TPC), c.dur, map.bpmAt(c.bar, c.cell * TPC));
      const bar = tl[c.bar];
      if (!bar) continue;
      if (c.bar !== cached) {
        events = barEvents(bar, { ts, feel: source.feel, jam: settings, click });
        cached = c.bar;
      }
      playCell(graph, o.only ? events.filter((e) => e.part === o.only) : o.parts === false ? [] : events, c, source.capo, 'click', map);
    }
    return clock.done;
  };
}

const FEED = 4;
/** Renders an offline context, scheduling a few seconds ahead of it all the way. */
export function renderFed(ctx: OfflineAudioContext, feed: (until: number) => boolean): Promise<AudioBuffer> {
  if (typeof ctx.suspend !== 'function') {
    while (!feed(Infinity));
    return ctx.startRendering();
  }
  const end = ctx.length / ctx.sampleRate;
  feed(2 * FEED);
  for (let t = FEED; t < end; t += FEED)
    void ctx.suspend(t).then(() => {
      feed(t + 2 * FEED);
      return ctx.resume();
    });
  return ctx.startRendering();
}

/** The jam rendered offline (faster than real time) as a 16-bit stereo WAV. */
export async function renderJamWav(source: JamSource, settings: JamSettings | undefined, o: RenderOptions = {}): Promise<Blob | null> {
  const Ctor = (window as unknown as { OfflineAudioContext?: typeof OfflineAudioContext }).OfflineAudioContext;
  if (!Ctor) return null;
  const tl = timeline(source.structure, source.timeSig, source.bpm);
  if (!tl.length) return null;
  const ts = parseTimeSig(source.timeSig);
  const map = tempoMapOf(tl);
  const from = Math.max(0, o.from ?? 0);
  const to = Math.min(tl.length, o.to ?? tl.length);
  const seconds = Math.min(MAX_RENDER_SECONDS, map.seconds(from, to));
  const sr = o.sampleRate ?? 44100;
  const tail = o.tail ?? 2;
  const ctx = new Ctor(2, Math.ceil((seconds + tail) * sr), sr);
  const buf = await renderFed(ctx, scheduleSong(ctx, source, settings, { from, to, at: 0.02 }));
  return new Blob([encodeWav(buf)], { type: 'audio/wav' });
}
