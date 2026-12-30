// Quick capture: record a riff or a hummed melody from the microphone.
// The browser's own recorder (MediaRecorder) in whatever it records best
// (Opus in WebM or Ogg; AAC in MP4 on Safari), with the voice-call
// processing turned off (echo cancelling and noise suppression eat a
// guitar), a level meter, and an optional count-in and click.

import { metronomeClickAt, outputDelay, unlockAudio } from '../audio/engine';
import { claimAudio, releaseAudio } from '../audio/exclusive';

export const MAX_RECORD_SECONDS = 10 * 60;

export type CaptureState = 'idle' | 'asking' | 'counting' | 'recording' | 'error';

export const capture = $state({
  state: 'idle' as CaptureState,
  /** Input level, 0..1 (RMS, shaped for the meter), and the recent peak. */
  level: 0,
  peak: 0,
  /** Seconds recorded so far. */
  elapsed: 0,
  /** Count-in beats left. */
  count: 0,
  error: '',
  /** Who is recording (the caller's key). */
  key: '',
});

/** The container/codec to record in: the first the browser supports. */
export function pickMime(isSupported: (t: string) => boolean): string {
  for (const t of ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm']) {
    try {
      if (isSupported(t)) return t;
    } catch {}
  }
  return '';
}

/** A meter reading from samples: RMS on a dB scale, -60 dB → 0, 0 dB → 1. */
export function meterLevel(samples: Float32Array): {
  level: number;
  peak: number;
} {
  let sum = 0;
  let peak = 0;
  for (const v of samples) {
    sum += v * v;
    peak = Math.max(peak, Math.abs(v));
  }
  const rms = Math.sqrt(sum / Math.max(1, samples.length));
  const db = (x: number) => (x > 0 ? 20 * Math.log10(x) : -100);
  const shape = (d: number) => Math.max(0, Math.min(1, (d + 60) / 60));
  return { level: shape(db(rms)), peak: shape(db(peak)) };
}

export interface CaptureOptions {
  key: string;
  /** Count-in beats before recording starts (0: none). */
  countIn: number;
  /** Click while recording. */
  click: boolean;
  bpm: number;
  beatsPerBar: number;
}

export interface Recording {
  blob: Blob;
  durationMs: number;
  mime: string;
  /**
   * Recorded to a count-in or click: its tempo, and where in the recording
   * (seconds; may be before 0 when the count-in's downbeat was) a bar line
   * fell, as the player heard it. Listen uses it as the beat grid.
   */
  grid?: { bpm: number; beatsPerBar: number; offset: number };
}

const CAPTURE_AUDIO = Symbol('capture');

let stream: MediaStream | null = null;
let recorder: MediaRecorder | null = null;
let analyser: AnalyserNode | null = null;
let source: MediaStreamAudioSourceNode | null = null;
let raf = 0;
let clickTimer: ReturnType<typeof setInterval> | null = null;
let stopTimer: ReturnType<typeof setTimeout> | null = null;
let startTimer: ReturnType<typeof setTimeout> | null = null;
let startedAt = 0;
let grid: Recording['grid'];
let finish: ((r: Recording | null) => void) | null = null;

/** Whether this browser can record at all. */
export const canRecord = () => typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined';

/**
 * Asks for the microphone and starts (after the count-in). Resolves with
 * the recording when stopRecording() is called (or at the length limit);
 * null if it was cancelled or failed (capture.error says why).
 */
export async function startRecording(o: CaptureOptions): Promise<Recording | null> {
  cancelRecording();
  capture.key = o.key;
  capture.error = '';
  capture.state = 'asking';
  const ctx = unlockAudio();
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 1,
      },
    });
  } catch (e) {
    capture.state = 'error';
    capture.error = (e as Error).name === 'NotAllowedError' ? 'Microphone access was blocked. Allow it in the browser to record.' : 'No microphone found.';
    return null;
  }
  claimAudio(CAPTURE_AUDIO, () => cancelRecording());
  if (ctx) {
    source = ctx.createMediaStreamSource(stream);
    analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
    // Chrome only runs nodes that lead to the output: through silence.
    const mute = ctx.createGain();
    mute.gain.value = 0;
    analyser.connect(mute).connect(ctx.destination);
    meter();
  }
  const mime = pickMime((t) => MediaRecorder.isTypeSupported(t));
  recorder = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 128000 } : undefined);
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data.size) chunks.push(e.data);
  };
  const done = new Promise<Recording | null>((res) => (finish = res));
  recorder.onstop = () => {
    const type = recorder?.mimeType || mime || 'audio/webm';
    const blob = new Blob(chunks, { type: type.split(';')[0] });
    const durationMs = Math.round(performance.now() - startedAt);
    const f = finish;
    const g = grid;
    cleanup();
    f?.(chunks.length ? { blob, durationMs, mime: blob.type, ...(g ? { grid: g } : {}) } : null);
  };
  const bpm = Math.max(30, Math.min(300, o.bpm || 90));
  const beat = 60 / bpm;
  let t0 = 0;
  grid = undefined;
  const begin = () => {
    if (!recorder) return;
    recorder.start(1000);
    startedAt = performance.now();
    if (ctx && (o.countIn > 0 || o.click)) {
      // The first click's time, against when recording began; the player hears
      // clicks late by the output's latency and plays to what they hear, and the
      // microphone's own latency puts what they play later still (roughly the
      // same again; we leave that to the onsets: Listen nudges the grid to them).
      const per = Math.max(1, o.beatsPerBar);
      const bar = beat * per;
      let offset = t0 + outputDelay() - ctx.currentTime;
      offset -= Math.floor(offset / bar) * bar; // the first bar line at or after the start
      grid = { bpm, beatsPerBar: per, offset };
    }
    capture.state = 'recording';
    capture.count = 0;
    stopTimer = setTimeout(stopRecording, MAX_RECORD_SECONDS * 1000);
  };
  if (ctx && (o.countIn > 0 || o.click)) {
    // Clicks are scheduled on the audio clock, a beat at a time.
    let n = 0;
    t0 = ctx.currentTime + 0.1;
    let next = t0;
    const per = Math.max(1, o.beatsPerBar);
    const schedule = () => {
      while (next < ctx.currentTime + 0.2) {
        const counting = n < o.countIn;
        if (counting || o.click) metronomeClickAt(next, 'wood', n % per === 0 ? 'down' : 'beat', counting ? 0.9 : 0.6);
        n++;
        next += beat;
        if (!o.click && n >= o.countIn && clickTimer) {
          clearInterval(clickTimer);
          clickTimer = null;
          break;
        }
      }
      capture.count = Math.max(0, o.countIn - Math.floor((ctx.currentTime - t0) / beat));
    };
    clickTimer = setInterval(schedule, 25);
    schedule();
  }
  if (o.countIn > 0 && ctx) {
    capture.state = 'counting';
    capture.count = o.countIn;
    startTimer = setTimeout(begin, (0.1 + o.countIn * beat) * 1000 - 30);
  } else begin();
  return done;
}

function meter() {
  if (!analyser) return;
  const buf = new Float32Array(analyser.fftSize);
  analyser.getFloatTimeDomainData(buf);
  const m = meterLevel(buf);
  capture.level = Math.max(m.level, capture.level * 0.92); // quick up, slow down: readable
  capture.peak = Math.max(m.peak, capture.peak - 0.01);
  if (capture.state === 'recording') capture.elapsed = (performance.now() - startedAt) / 1000;
  raf = requestAnimationFrame(meter);
}

/** Stops and keeps the recording. */
export function stopRecording() {
  if (recorder && recorder.state !== 'inactive') recorder.stop();
  else cancelRecording();
}

/** Stops and throws it away. */
export function cancelRecording() {
  const f = finish;
  finish = null;
  if (recorder && recorder.state !== 'inactive') {
    recorder.onstop = null;
    try {
      recorder.stop();
    } catch {}
  }
  cleanup();
  f?.(null);
}

function cleanup() {
  cancelAnimationFrame(raf);
  if (clickTimer) clearInterval(clickTimer);
  if (stopTimer) clearTimeout(stopTimer);
  if (startTimer) clearTimeout(startTimer);
  clickTimer = stopTimer = startTimer = null;
  try {
    source?.disconnect();
    analyser?.disconnect();
  } catch {}
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  recorder = null;
  analyser = null;
  source = null;
  finish = null;
  releaseAudio(CAPTURE_AUDIO);
  if (capture.state !== 'error') capture.state = 'idle';
  capture.level = capture.peak = 0;
  capture.elapsed = 0;
  capture.count = 0;
}

/** "1:05" */
export function fmtClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
