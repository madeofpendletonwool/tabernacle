// The tuner's microphone side: opens the mic (with the browser's voice
// processing off, which would otherwise smear a guitar's pitch), reads
// windows from an AnalyserNode about 30 times a second and runs them through
// the pitch detector and tracker. The mic is closed whenever the tuner
// closes or the page is hidden.

import { unlockAudio } from '../audio/engine';
import { holdWakeLock, releaseWakeLock } from '../wakelock';
import { PitchDetector, PitchTracker } from './pitch';
import { clampA4, DEFAULT_TUNING, tuningById } from './tunings';

export interface TunerSettings {
  a4: number;
  tuningId: string;
  /** Tapping a string plays its note. */
  refTone: boolean;
}

const KEY = 'sg.tuner';

function load(): TunerSettings {
  const d: TunerSettings = { a4: 440, tuningId: DEFAULT_TUNING.id, refTone: true };
  try {
    const s = { ...d, ...JSON.parse(localStorage.getItem(KEY) || '{}') } as TunerSettings;
    s.a4 = clampA4(Number(s.a4) || 440);
    if (!tuningById(s.tuningId)) s.tuningId = d.tuningId;
    s.refTone = s.refTone !== false;
    return s;
  } catch {
    return d;
  }
}

export const tunerSettings = $state<TunerSettings>(load());

export function saveTuner() {
  try {
    localStorage.setItem(KEY, JSON.stringify(tunerSettings));
  } catch {}
}

export type TunerError = 'insecure' | 'unsupported' | 'denied' | 'nomic' | 'busy' | 'other';

export const tuner = $state({
  status: 'idle' as 'idle' | 'starting' | 'listening' | 'paused' | 'error',
  error: null as TunerError | null,
  /** Smoothed pitch in Hz, or null when nothing clear is heard. */
  freq: null as number | null,
  /** Input level, 0..1 (for the "hearing you" meter). */
  level: 0,
});

let stream: MediaStream | null = null;
let source: MediaStreamAudioSourceNode | null = null;
let sink: GainNode | null = null;
let analyser: AnalyserNode | null = null;
let detector: PitchDetector | null = null;
const tracker = new PitchTracker();
let buf: Float32Array<ArrayBuffer> | null = null;
let frame = 0;
let lastRun = 0;
let wanted = false;
let generation = 0;

/** Why the mic can't be used before even asking, or null. */
export function micBlocker(): TunerError | null {
  if (typeof window === 'undefined') return 'unsupported';
  if (!window.isSecureContext) return 'insecure';
  if (!navigator.mediaDevices?.getUserMedia) return 'unsupported';
  return null;
}

function fail(e: TunerError) {
  tuner.status = 'error';
  tuner.error = e;
  close();
}

/**
 * Open the mic and start listening. Call it from a tap where possible:
 * iOS only starts audio, and may only show the permission prompt, from one.
 */
export async function startTuner(): Promise<void> {
  wanted = true;
  if (tuner.status === 'listening' || tuner.status === 'starting') return;
  if (stream && analyser) {
    // Open but the audio was held up (iOS wants a tap): wake it.
    unlockAudio();
    return;
  }
  const blocked = micBlocker();
  if (blocked) return fail(blocked);
  const ctx = unlockAudio();
  if (!ctx) return fail('unsupported');
  const gen = ++generation;
  tuner.status = 'starting';
  tuner.error = null;
  document.addEventListener('visibilitychange', onVisibility);
  let s: MediaStream;
  try {
    s = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      video: false,
    });
  } catch (e) {
    if (gen !== generation) return;
    const name = (e as DOMException)?.name;
    return fail(
      name === 'NotAllowedError' || name === 'SecurityError'
        ? 'denied'
        : name === 'NotFoundError' || name === 'OverconstrainedError'
          ? 'nomic'
          : name === 'NotReadableError' || name === 'AbortError'
            ? 'busy'
            : 'other',
    );
  }
  if (gen !== generation || !wanted) {
    s.getTracks().forEach((t) => t.stop());
    return;
  }
  stream = s;
  try {
    if (ctx.state !== 'running') await ctx.resume().catch(() => {});
    source = ctx.createMediaStreamSource(s);
    // Rumble (handling noise, the mic stand) out; everything a bass plays stays.
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 25;
    analyser = ctx.createAnalyser();
    const size = ctx.sampleRate > 60000 ? 8192 : 4096; // ~85 ms: two periods of a bass's low E
    analyser.fftSize = size;
    analyser.smoothingTimeConstant = 0;
    // Some browsers only run nodes that lead to the speakers: a silent path there.
    sink = ctx.createGain();
    sink.gain.value = 0;
    source.connect(hp).connect(analyser).connect(sink).connect(ctx.destination);
    buf = new Float32Array(size);
    if (!detector || detector.size !== size || detector.sampleRate !== ctx.sampleRate) detector = new PitchDetector(size, ctx.sampleRate);
  } catch {
    return fail('other');
  }
  tracker.reset();
  tuner.status = ctx.state === 'running' ? 'listening' : 'paused';
  holdWakeLock('tuner');
  frame = requestAnimationFrame(loop);
  s.getAudioTracks()[0]?.addEventListener('ended', () => wanted && fail('nomic'));
}

function loop(t: number) {
  frame = requestAnimationFrame(loop);
  if (!analyser || !buf || !detector || t - lastRun < 30) return;
  lastRun = t;
  analyser.getFloatTimeDomainData(buf);
  const p = detector.detect(buf);
  let peak = 0;
  for (let i = 0; i < buf.length; i += 4) peak = Math.max(peak, Math.abs(buf[i]));
  tuner.level = Math.min(1, peak * 1.5);
  tuner.freq = tracker.push(p);
  if (tuner.status === 'paused' && analyser.context.state === 'running') tuner.status = 'listening';
}

/** Close the mic (the stream's tracks stop, so the browser's mic indicator goes off). */
function close() {
  cancelAnimationFrame(frame);
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  try {
    source?.disconnect();
    sink?.disconnect();
  } catch {}
  source = null;
  sink = null;
  analyser = null;
  tuner.freq = null;
  tuner.level = 0;
  tracker.reset();
  releaseWakeLock('tuner');
}

export function stopTuner() {
  wanted = false;
  generation++;
  close();
  document.removeEventListener('visibilitychange', onVisibility);
  tuner.status = 'idle';
  tuner.error = null;
}

function onVisibility() {
  if (!wanted) return;
  if (document.visibilityState === 'hidden') {
    // Don't keep the mic open in the background.
    generation++;
    close();
    if (tuner.status !== 'error') tuner.status = 'paused';
  } else if (tuner.status === 'paused') {
    tuner.status = 'idle';
    startTuner();
  }
}
