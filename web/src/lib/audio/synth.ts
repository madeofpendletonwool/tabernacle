// Note synthesis into plain sample arrays, so nothing has to be downloaded:
// a Karplus–Strong plucked string for guitar and ukulele, a darker, longer
// one with a sine underneath for bass, and a few decaying inharmonic
// partials for piano. Each note is rendered once and cached by
// the engine.

import { midiToHz } from './voicing';

export type Timbre = 'guitar' | 'bass' | 'ukulele' | 'piano';

/** Small deterministic noise source, so a note sounds the same every time. */
function noise(seed: number) {
  let s = (seed * 2654435761) >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) / 4294967296) * 2 - 1;
  };
}

/** Fade the last few ms out so a note never ends on a click. */
function fadeTail(out: Float32Array, sr: number, ms = 60) {
  const n = Math.min(out.length, Math.round((sr * ms) / 1000));
  for (let i = 0; i < n; i++) out[out.length - 1 - i] *= i / n;
}

function normalize(out: Float32Array, peak: number) {
  let max = 0;
  for (let i = 0; i < out.length; i++) max = Math.max(max, Math.abs(out[i]));
  if (max > 0) {
    const g = peak / max;
    for (let i = 0; i < out.length; i++) out[i] *= g;
  }
}

/**
 * A plucked string (extended Karplus–Strong): a burst of filtered noise
 * circulating in a delay line one period long, losing a little treble on
 * each pass. A fractional-delay allpass keeps high notes in tune, and the
 * excitation is combed to sound as if picked near the bridge.
 */
export function pluck(sr: number, midi: number, kind: 'guitar' | 'ukulele'): Float32Array {
  const f = midiToHz(midi);
  const nylon = kind === 'ukulele';
  // Low strings ring longer; nylon dies away sooner than steel.
  const t60 = nylon ? Math.max(1.1, 2.4 - (midi - 60) * 0.06) : Math.max(1.6, 5.2 - (midi - 40) * 0.09);
  const dur = Math.min(t60 * 0.9, nylon ? 2.2 : 3.6);
  const out = new Float32Array(Math.round(sr * dur));

  const period = sr / f;
  const L = Math.max(2, Math.floor(period - 0.5));
  const frac = period - 0.5 - L;
  const ap = (1 - frac) / (1 + frac); // allpass coefficient for the fractional part
  // Loss per period for the wanted decay time, undoing the averaging filter's own loss.
  const rho = Math.min(0.99995, Math.pow(0.001, 1 / (f * t60)) / Math.cos((Math.PI * f) / sr));

  // Excitation: soft (low-passed) noise, combed at the pick position.
  const rnd = noise(midi * 7 + (nylon ? 3 : 1));
  const raw = new Float32Array(L);
  const bright = nylon ? 0.32 : Math.max(0.35, 0.75 - (midi - 40) * 0.008);
  let lp = 0;
  for (let i = 0; i < L; i++) {
    lp += bright * (rnd() - lp);
    raw[i] = lp;
  }
  const pick = Math.max(1, Math.round(L * (nylon ? 0.2 : 0.13)));
  const line = new Float32Array(L);
  let mean = 0;
  for (let i = 0; i < L; i++) {
    line[i] = raw[i] - (i >= pick ? raw[i - pick] : 0);
    mean += line[i];
  }
  mean /= L;
  for (let i = 0; i < L; i++) line[i] -= mean;

  let idx = 0;
  let prev = 0;
  let apIn = 0;
  let apOut = 0;
  for (let n = 0; n < out.length; n++) {
    const x = line[idx];
    out[n] = x;
    const avg = rho * 0.5 * (x + prev);
    prev = x;
    const y = ap * avg + apIn - ap * apOut;
    apIn = avg;
    apOut = y;
    line[idx] = y;
    if (++idx === L) idx = 0;
  }
  // A couple of ms of attack: picked, not clicked.
  const atk = Math.round(sr * 0.0015);
  for (let i = 0; i < atk && i < out.length; i++) out[i] *= i / atk;
  fadeTail(out, sr);
  normalize(out, 0.9);
  return out;
}

/**
 * A soft piano/keys tone: slightly stretched partials (as real strings are),
 * each with a quick then a slow decay, the higher ones fading first, two
 * strings a hair apart for warmth, and a short felt-hammer thump.
 */
export function pianoTone(sr: number, midi: number): Float32Array {
  const f = midiToHz(midi);
  const dur = Math.max(1.4, 3.2 - (midi - 48) * 0.04);
  const out = new Float32Array(Math.round(sr * dur));
  const B = 0.00035; // inharmonicity
  const baseTau = Math.max(0.5, 1.9 - (midi - 48) * 0.03);
  const nyq = sr / 2.4;
  for (let n = 1; n <= 10; n++) {
    const fn = f * n * Math.sqrt(1 + B * n * n);
    if (fn > nyq) break;
    // Brighter in the middle register, darker high up.
    const amp = Math.pow(n, -1.35) * (n === 1 ? 1 : 0.9) * Math.exp(-(n - 1) * Math.max(0, (midi - 60) / 40));
    const tauSlow = baseTau / (1 + 0.55 * (n - 1));
    const tauFast = tauSlow * 0.18;
    const detune = n <= 4 ? 0.0009 : 0; // two strings beat gently
    for (const d of detune ? [-detune, detune] : [0]) {
      // Rotate a phasor instead of calling sin() for every sample.
      const w = (2 * Math.PI * fn * (1 + d)) / sr;
      const c = Math.cos(w);
      const s = Math.sin(w);
      let re = 1;
      let im = 0;
      const a = amp / (detune ? 2 : 1);
      const kSlow = Math.exp(-1 / (tauSlow * sr));
      const kFast = Math.exp(-1 / (tauFast * sr));
      let eSlow = 0.35;
      let eFast = 0.65;
      for (let i = 0; i < out.length; i++) {
        out[i] += a * im * (eSlow + eFast);
        const r = re * c - im * s;
        im = re * s + im * c;
        re = r;
        eSlow *= kSlow;
        eFast *= kFast;
      }
    }
  }
  // Hammer: a few ms of low-passed noise.
  const rnd = noise(midi * 13 + 5);
  const ham = Math.round(sr * 0.012);
  let lp = 0;
  for (let i = 0; i < ham && i < out.length; i++) {
    lp += 0.25 * (rnd() - lp);
    out[i] += lp * 0.12 * (1 - i / ham);
  }
  const atk = Math.round(sr * 0.003);
  for (let i = 0; i < atk && i < out.length; i++) out[i] *= i / atk;
  fadeTail(out, sr, 120);
  normalize(out, 0.8);
  return out;
}

/**
 * A plucked electric bass: a dark Karplus–Strong string (soft, low-passed
 * excitation picked further from the bridge, so few high harmonics) over a
 * sine at the fundamental with a short pluck envelope, for weight. The
 * second and third harmonics are left in on purpose: small speakers can't
 * play E1 itself, and those are what make the note heard there.
 */
export function bassTone(sr: number, midi: number): Float32Array {
  const f = midiToHz(midi);
  const t60 = Math.max(1.4, 3.4 - (midi - 28) * 0.05);
  const dur = Math.min(t60 * 0.85, 2.6);
  const out = new Float32Array(Math.round(sr * dur));

  const period = sr / f;
  const L = Math.max(2, Math.floor(period - 0.5));
  const frac = period - 0.5 - L;
  const ap = (1 - frac) / (1 + frac);
  const rho = Math.min(0.99995, Math.pow(0.001, 1 / (f * t60)) / Math.cos((Math.PI * f) / sr));
  const rnd = noise(midi * 11 + 7);
  const line = new Float32Array(L);
  let lp = 0;
  let lp2 = 0;
  for (let i = 0; i < L; i++) {
    lp += 0.16 * (rnd() - lp); // two gentle low-passes: a round, finger-plucked attack
    lp2 += 0.3 * (lp - lp2);
    line[i] = lp2;
  }
  const pick = Math.max(1, Math.round(L * 0.24));
  const combed = new Float32Array(L);
  let mean = 0;
  for (let i = 0; i < L; i++) {
    combed[i] = line[i] - (i >= pick ? line[i - pick] : 0);
    mean += combed[i];
  }
  mean /= L;
  for (let i = 0; i < L; i++) combed[i] -= mean;
  normalize(combed, 1);

  let idx = 0;
  let prev = 0;
  let apIn = 0;
  let apOut = 0;
  // The string loses treble faster than a guitar's: heavier averaging.
  for (let n = 0; n < out.length; n++) {
    const x = combed[idx];
    out[n] = x * 0.75;
    const avg = rho * (0.5 * x + 0.5 * prev);
    prev = x;
    const y = ap * avg + apIn - ap * apOut;
    apIn = avg;
    apOut = y;
    combed[idx] = y;
    if (++idx === L) idx = 0;
  }
  // Fundamental and a touch of the 2nd harmonic, with a pluck envelope.
  const w = (2 * Math.PI * f) / sr;
  const tau = Math.max(0.5, t60 / 4.5);
  for (let n = 0; n < out.length; n++) {
    const t = n / sr;
    const env = Math.exp(-t / tau) * Math.min(1, t / 0.004);
    out[n] += env * (0.55 * Math.sin(w * n) + 0.12 * Math.sin(2 * w * n));
  }
  const atk = Math.round(sr * 0.002);
  for (let i = 0; i < atk && i < out.length; i++) out[i] *= i / atk;
  fadeTail(out, sr, 80);
  normalize(out, 0.9);
  return out;
}

export function renderNote(sr: number, midi: number, timbre: Timbre): Float32Array {
  return timbre === 'piano' ? pianoTone(sr, midi) : timbre === 'bass' ? bassTone(sr, midi) : pluck(sr, midi, timbre);
}

/** A short, soft room: decaying stereo noise for a ConvolverNode. */
export function roomImpulse(sr: number, seconds = 1.3): [Float32Array, Float32Array] {
  const len = Math.round(sr * seconds);
  const chans: [Float32Array, Float32Array] = [new Float32Array(len), new Float32Array(len)];
  chans.forEach((ch, c) => {
    const rnd = noise(97 + c);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / len;
      lp += 0.35 * (rnd() - lp); // darker tail
      ch[i] = lp * Math.pow(1 - t, 3.2) * (i < sr * 0.008 ? i / (sr * 0.008) : 1);
    }
  });
  return chans;
}

// ---- metronome clicks ----

export type ClickVoice = 'wood' | 'soft' | 'beep';
export type ClickKind = 'down' | 'accent' | 'beat' | 'sub';

export const CLICK_VOICES: { v: ClickVoice; label: string }[] = [
  { v: 'wood', label: 'Woodblock' },
  { v: 'soft', label: 'Soft click' },
  { v: 'beep', label: 'Bell' },
];

const CLICK_LEVEL: Record<ClickKind, number> = { down: 1, accent: 0.85, beat: 0.62, sub: 0.32 };

/**
 * One metronome click, as samples: rounded, short sounds rather than square
 * beeps. A woodblock (two damped, inharmonic partials and a tap of noise),
 * a soft tick, or a small bell. The bar's first beat is higher and
 * brighter, accents a little, subdivisions are quiet and short.
 */
export function renderClick(sr: number, voice: ClickVoice, kind: ClickKind): Float32Array {
  const pitch = { down: 1.32, accent: 1.17, beat: 1, sub: 1.5 }[kind];
  const len = voice === 'beep' ? 0.16 : 0.08;
  const out = new Float32Array(Math.round(sr * len));
  const rnd = noise(kind.length * 31 + voice.length);
  const short = kind === 'sub' ? 0.6 : 1;
  let lp = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / sr;
    let v = 0;
    if (voice === 'wood') {
      const f = 1000 * pitch;
      v = Math.sin(2 * Math.PI * f * t) * Math.exp(-t / (0.026 * short)) + 0.45 * Math.sin(2 * Math.PI * f * 2.71 * t) * Math.exp(-t / (0.009 * short));
      lp += 0.5 * (rnd() - lp);
      v += lp * 0.7 * Math.exp(-t / 0.0012);
    } else if (voice === 'soft') {
      const f = 2400 * pitch;
      lp += 0.35 * (rnd() - lp);
      v = lp * 1.4 * Math.exp(-t / (0.0035 * short)) + 0.5 * Math.sin(2 * Math.PI * f * t) * Math.exp(-t / (0.006 * short));
    } else {
      const f = 1320 * pitch;
      v = (Math.sin(2 * Math.PI * f * t) + 0.12 * Math.sin(2 * Math.PI * f * 2 * t)) * Math.exp(-t / (0.045 * short));
    }
    // A millisecond or two of attack: round, not clicky.
    const atk = voice === 'beep' ? 0.003 : 0.0007;
    out[i] = v * Math.min(1, t / atk);
  }
  fadeTail(out, sr, 8);
  normalize(out, 0.9 * CLICK_LEVEL[kind]);
  return out;
}
