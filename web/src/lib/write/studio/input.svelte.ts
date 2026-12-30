// The microphone or interface: which one, which of its channels, its level,
// hearing yourself through the app, and how long sound takes to go round
// (calibrate.ts). All of it is this device's own business: kept in
// localStorage, never in the draft.

import { unlockAudio } from '../../audio/engine';
import { CHIRP_SEC, chirp, chirpTimes, detectLatency, HIGH_LATENCY_MS, type LatencyBook, latencyFor, type LatencyResult, pairKey } from './calibrate';
import { loadWorklet } from './graph';

const PREFS = 'tbn-studio-input';
const BOOK = 'tbn-studio-latency';

/** What of the input is recorded: its first channel, its second, or both. */
export type Channels = 0 | 1 | 2;

function load<T extends object>(key: string, d: T): T {
  try {
    return { ...d, ...JSON.parse(localStorage.getItem(key) ?? '{}') };
  } catch {
    return d;
  }
}
const store = (key: string, v: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {}
};

export function micError(e: unknown): string {
  const n = (e as Error)?.name;
  if (n === 'NotAllowedError') return 'The browser isn’t allowed to use the microphone. Allow it in the site’s settings (the icon by the address), then try again.';
  if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'That input isn’t there any more. Plug it in, or pick another.';
  if (n === 'NotReadableError') return 'Another app is using that input. Close it there and try again.';
  return (e as Error)?.message || 'The input couldn’t be opened.';
}

class InputState {
  devices = $state<{ id: string; label: string }[]>([]);
  /** The system's output, as far as the browser tells. */
  output = $state('');
  device = $state('');
  ch = $state<Channels>(0);
  open = $state(false);
  label = $state('');
  /** Channels the input has. */
  channels = $state(1);
  error = $state('');
  monitor = $state(false);
  level = $state(0);
  /** Too loud, recently (performance.now() of the last time). */
  clipped = $state(0);
  /** Heard something since it was opened. */
  heard = $state(false);
  book = $state<LatencyBook>({ pairs: {}, nudge: {} });
  calibrating = $state(false);
  rate = $state(48000);
  private reported = $state<{ base?: number; output?: number; input?: number }>({});

  private stream: MediaStream | null = null;
  private src: MediaStreamAudioSourceNode | null = null;
  node: AudioWorkletNode | null = null;
  private ctx: AudioContext | null = null;
  private tap: GainNode | null = null;
  private opening: Promise<boolean> | null = null;
  /** Told when the input is unplugged, instead of it just closing: call stop() when done. */
  onlost: (() => void) | null = null;
  /** The recorder listens here for { started | stopped } from the worklet. */
  onmessage: ((m: { type: string; frame?: number; start?: number; frames?: number }) => void) | null = null;

  constructor() {
    if (typeof localStorage === 'undefined') return;
    const p = load(PREFS, { device: '', ch: 0 as Channels });
    this.device = p.device;
    this.ch = p.ch;
    this.book = load(BOOK, { pairs: {}, nudge: {} });
  }

  get supported() {
    return typeof AudioWorkletNode !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
  }

  private savePrefs() {
    store(PREFS, { device: this.device, ch: this.ch });
  }

  async refresh() {
    const list = (await navigator.mediaDevices?.enumerateDevices().catch(() => [])) ?? [];
    this.devices = list.filter((d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'communications').map((d, i) => ({ id: d.deviceId, label: d.label || `Input ${i + 1}` }));
    this.output = (list.find((d) => d.kind === 'audiooutput' && d.deviceId === 'default')?.label ?? '').replace(/^Default - /, '');
  }

  /** Opens the input (asks the first time). Call from a click. */
  start(): Promise<boolean> {
    if (this.open) return Promise.resolve(true);
    return (this.opening ??= this.doStart().finally(() => (this.opening = null)));
  }

  private async doStart(): Promise<boolean> {
    this.error = '';
    const ctx = unlockAudio();
    if (!ctx || !this.supported) {
      this.error = 'This browser can’t record here (it needs a secure page and a current version).';
      return false;
    }
    const want = (device: string): MediaStreamConstraints => ({
      audio: {
        ...(device ? { deviceId: { exact: device } } : {}),
        // As it comes: the browser's clean-up is for calls, and ruins music.
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: { ideal: 2 },
        ...({ latency: { ideal: 0 } } as object),
      },
    });
    try {
      let s: MediaStream;
      try {
        s = await navigator.mediaDevices.getUserMedia(want(this.device));
      } catch (e) {
        // The one from last time is gone: the system's own.
        if (!this.device || !['OverconstrainedError', 'NotFoundError'].includes((e as Error).name)) throw e;
        this.device = '';
        s = await navigator.mediaDevices.getUserMedia(want(''));
      }
      if (!(await loadWorklet(ctx))) throw new Error('This browser can’t record here (no AudioWorklet).');
      this.ctx = ctx;
      this.stream = s;
      const track = s.getAudioTracks()[0];
      const set = track.getSettings() as MediaTrackSettings & { latency?: number };
      this.label = track.label;
      this.channels = set.channelCount ?? 1;
      if (this.channels < 2) this.ch = 0;
      this.rate = ctx.sampleRate;
      this.src = ctx.createMediaStreamSource(s);
      this.node = new AudioWorkletNode(ctx, 'tbn-rec', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: Math.max(1, Math.min(2, this.channels)), channelCountMode: 'explicit', channelInterpretation: 'discrete' });
      this.node.port.onmessage = ({ data }) => this.message(data);
      this.node.port.postMessage({ type: 'pick', ch: this.ch });
      // It puts out silence; connected so every browser keeps it running.
      this.src.connect(this.node).connect(ctx.destination);
      track.onended = () => {
        // (Whoever's recording lets go of it, once the last of the sound is written.)
        if (this.onlost) this.onlost();
        else this.stop();
        this.error = 'The input was unplugged.';
      };
      this.reported = { base: ctx.baseLatency, output: ctx.outputLatency, input: set.latency };
      this.open = true;
      this.heard = false;
      await this.refresh();
      if (this.monitor) this.route();
      return true;
    } catch (e) {
      this.stop();
      this.error = micError(e);
      return false;
    }
  }

  private message(m: { type: string; peak?: number; frame?: number; start?: number; frames?: number }) {
    if (m.type === 'level') {
      const p = m.peak ?? 0;
      this.level = p > this.level ? p : this.level * 0.86 + p * 0.14;
      if (p >= 0.985) this.clipped = performance.now();
      if (p > 0.003) this.heard = true;
      return;
    }
    this.onmessage?.(m);
  }

  stop() {
    this.stream?.getTracks().forEach((t) => {
      t.onended = null;
      t.stop();
    });
    this.src?.disconnect();
    this.node?.disconnect();
    this.tap?.disconnect();
    this.stream = this.src = this.node = this.tap = null;
    this.open = false;
    this.level = 0;
  }

  async pick(device: string) {
    this.device = device;
    this.savePrefs();
    if (this.open) {
      this.stop();
      await this.start();
    }
  }

  setChannels(ch: Channels) {
    this.ch = ch;
    this.savePrefs();
    this.node?.port.postMessage({ type: 'pick', ch });
    this.route();
  }

  /** Where monitoring goes: the armed track's strip, so an amp is heard while playing. */
  private into: (() => AudioNode | null) | null = null;
  setMonitor(on: boolean, into?: () => AudioNode | null) {
    this.monitor = on;
    if (into) this.into = into;
    this.route();
  }

  route() {
    this.tap?.disconnect();
    this.tap = null;
    const to = this.monitor ? this.into?.() : null;
    if (!to || !this.src || !this.ctx) return;
    const g = this.ctx.createGain();
    if (this.channels > 1) {
      const split = this.ctx.createChannelSplitter(2);
      this.src.connect(split);
      if (this.ch === 2) {
        const merge = this.ctx.createChannelMerger(2);
        split.connect(merge, 0, 0);
        split.connect(merge, 1, 1);
        merge.connect(g);
      } else split.connect(g, this.ch);
    } else this.src.connect(g);
    g.connect(to);
    this.tap = g;
  }

  // ---- latency ----

  get key() {
    return pairKey(this.label, this.output, this.rate);
  }
  latency = $derived.by(() => latencyFor(this.book, pairKey(this.label, this.output, this.rate), this.reported));
  /** Bluetooth, or something just as slow: playing along can't work well. */
  slow = $derived(/airpods|bluetooth|buds|beats |wh-1000|wf-1000/i.test(`${this.label} ${this.output}`) || this.latency.ms > HIGH_LATENCY_MS);

  /** The output's own delay is only known once it's running. */
  updateReported() {
    if (this.ctx) this.reported = { ...this.reported, base: this.ctx.baseLatency, output: this.ctx.outputLatency };
  }

  setNudge(ms: number) {
    const n = { ...this.book.nudge };
    if (ms) n[this.key] = ms;
    else delete n[this.key];
    this.book = { ...this.book, nudge: n };
    store(BOOK, this.book);
  }
  forgetPair() {
    const p = { ...this.book.pairs };
    delete p[this.key];
    this.book = { ...this.book, pairs: p };
    store(BOOK, this.book);
  }

  /** Plays the chirps, listens, and keeps the answer when it's to be trusted. */
  async calibrate(): Promise<LatencyResult | null> {
    if (!(await this.start())) return null;
    const ctx = this.ctx!;
    this.calibrating = true;
    const wasOn = this.monitor;
    if (wasOn) this.setMonitor(false);
    const node = new AudioWorkletNode(ctx, 'tbn-rec', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: Math.max(1, Math.min(2, this.channels)), channelCountMode: 'explicit', channelInterpretation: 'discrete' });
    const parts: Float32Array[] = [];
    try {
      const done = new Promise<number>((ok, no) => {
        node.port.onmessage = ({ data }) => {
          if (data.type === 'pcm') parts.push(data.data);
          else if (data.type === 'stopped') ok(data.start);
        };
        setTimeout(() => no(new Error('No sound came in')), 12_000);
      });
      this.src!.connect(node).connect(ctx.destination);
      node.port.postMessage({ type: 'pick', ch: this.ch === 2 ? 0 : this.ch });
      const c = chirp(ctx.sampleRate);
      const buf = ctx.createBuffer(1, c.length, ctx.sampleRate);
      buf.copyToChannel(Float32Array.from(c), 0);
      const first = ctx.currentTime + 0.35;
      const times = chirpTimes();
      for (const t of times) {
        const s = ctx.createBufferSource();
        s.buffer = buf;
        s.connect(ctx.destination);
        s.start(first + t);
      }
      const end = first + times[times.length - 1] + CHIRP_SEC + 0.6;
      node.port.postMessage({ type: 'start', frame: Math.round((first - 0.1) * ctx.sampleRate) });
      node.port.postMessage({ type: 'stop', frame: Math.round(end * ctx.sampleRate) });
      const start = await done;
      const rec = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
      let at = 0;
      for (const p of parts) {
        rec.set(p, at);
        at += p.length;
      }
      this.updateReported();
      const r = detectLatency(rec, ctx.sampleRate, first - start / ctx.sampleRate);
      if (r && r.confidence !== 'poor') {
        this.book = { ...this.book, pairs: { ...this.book.pairs, [this.key]: { ms: r.ms, confidence: r.confidence, at: Date.now() } } };
        store(BOOK, this.book);
      }
      return r;
    } catch (e) {
      this.error = (e as Error).message;
      return null;
    } finally {
      node.disconnect();
      if (wasOn) this.setMonitor(true);
      this.calibrating = false;
    }
  }
}

export const input = new InputState();
