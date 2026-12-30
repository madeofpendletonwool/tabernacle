import { describe, expect, it } from 'vitest';
import { centsBetween, midiFreq, nearestNote, PitchDetector, PitchTracker, type Pitch } from './pitch';
import { pluck } from '../audio/synth';

const N = 4096;

/** A window of a sum of harmonics: amps[0] is the fundamental. */
function tone(sr: number, f: number, amps = [1], opts: { phase?: number; offset?: number; level?: number } = {}): Float32Array {
  const out = new Float32Array(N);
  const level = opts.level ?? 0.5;
  for (let i = 0; i < N; i++) {
    let v = 0;
    const t = (i + (opts.offset ?? 0)) / sr;
    amps.forEach((a, h) => (v += a * Math.sin(2 * Math.PI * f * (h + 1) * t + (opts.phase ?? 0) * (h + 1))));
    out[i] = v * level;
  }
  return out;
}

/** Deterministic white noise. */
function noise(n: number, seed = 7, level = 0.3): Float32Array {
  let s = seed;
  return new Float32Array(n).map(() => {
    s = (s * 1103515245 + 12345) >>> 0;
    return ((s / 4294967296) * 2 - 1) * level;
  });
}

const cents = (p: Pitch | null, f: number) => (p ? centsBetween(p.freq, f) : NaN);

describe('pitch detection (MPM)', () => {
  for (const sr of [44100, 48000]) {
    const d = new PitchDetector(N, sr);

    it(`finds sines from 31 Hz to 1500 Hz within ±2 cents at ${sr} Hz`, () => {
      let worst = 0;
      for (let f = 31; f < 1500; f *= 1.0293) {
        for (const phase of [0, 1.1, 2.7]) {
          const c = Math.abs(cents(d.detect(tone(sr, f, [1], { phase })), f));
          worst = Math.max(worst, c);
        }
      }
      expect(worst).toBeLessThan(2);
    });

    it(`reads every guitar and ukulele open string within ±2 cents at ${sr} Hz`, () => {
      // E2 A2 D3 G3 B3 E4, Drop D's D2, uke G4 C4 E4 A4, bass E1.
      for (const midi of [28, 38, 40, 45, 50, 55, 59, 64, 60, 67, 69]) {
        const f = midiFreq(midi);
        const p = d.detect(tone(sr, f, [1, 0.6, 0.4, 0.25, 0.15]));
        expect(Math.abs(cents(p, f))).toBeLessThan(2);
      }
    });

    it(`resolves a few cents out of tune (an A2 7 cents flat) at ${sr} Hz`, () => {
      const f = midiFreq(45) * Math.pow(2, -7 / 1200);
      const p = d.detect(tone(sr, f, [1, 0.5, 0.3]));
      const r = nearestNote(p!.freq);
      expect(r.name).toBe('A');
      expect(r.octave).toBe(2);
      expect(r.cents).toBeCloseTo(-7, 0);
    });
  }

  const sr = 48000;
  const d = new PitchDetector(N, sr);

  it('reads plucked strings (Karplus–Strong synth) from attack to decay without octave errors', () => {
    for (const [midi, kind] of [
      [40, 'guitar'],
      [45, 'guitar'],
      [50, 'guitar'],
      [55, 'guitar'],
      [59, 'guitar'],
      [64, 'guitar'],
      [76, 'guitar'],
      [88, 'guitar'],
      [67, 'ukulele'],
      [60, 'ukulele'],
      [64, 'ukulele'],
      [69, 'ukulele'],
    ] as const) {
      const x = pluck(sr, midi, kind);
      const f = midiFreq(midi);
      let read = 0;
      for (let off = 0; off + N < x.length; off += 2048) {
        const p = d.detect(x.subarray(off, off + N));
        if (!p) continue;
        read++;
        // Every reading is the right note, octave included, and within 2 cents.
        expect(Math.abs(cents(p, f)), `midi ${midi} at ${off}`).toBeLessThan(2);
      }
      expect(read, `midi ${midi}`).toBeGreaterThan(4);
    }
  });

  it('is not fooled by a weak fundamental (the 2nd harmonic dominating)', () => {
    for (const midi of [40, 45, 50]) {
      const f = midiFreq(midi);
      // Phone mics barely hear a low E's 82 Hz: the octave above is much louder.
      const p = d.detect(tone(sr, f, [0.15, 1, 0.6, 0.4, 0.3, 0.2]));
      expect(Math.abs(cents(p, f))).toBeLessThan(2);
    }
  });

  it('is not fooled by strong odd harmonics (no octave-down or fifth errors)', () => {
    const f = midiFreq(55);
    const p = d.detect(tone(sr, f, [1, 0.1, 0.9, 0.05, 0.7]));
    expect(Math.abs(cents(p, f))).toBeLessThan(2);
  });

  it('ignores silence, very quiet input and noise', () => {
    expect(d.detect(new Float32Array(N))).toBeNull();
    expect(d.detect(tone(sr, 110, [1], { level: 0.001 }))).toBeNull();
    for (const seed of [1, 2, 3, 4, 5]) expect(d.detect(noise(N, seed))).toBeNull();
  });

  it('still reads a tone under some noise', () => {
    const f = midiFreq(45);
    const t = tone(sr, f, [1, 0.5, 0.3], { level: 0.4 });
    const n = noise(N, 9, 0.05);
    const p = d.detect(t.map((v, i) => v + n[i]));
    expect(Math.abs(cents(p, f))).toBeLessThan(3);
  });

  it('ignores a DC offset', () => {
    const f = midiFreq(50);
    const p = d.detect(tone(sr, f, [1, 0.4]).map((v) => v + 0.3));
    expect(Math.abs(cents(p, f))).toBeLessThan(2);
  });
});

describe('notes', () => {
  it('names notes and cents with any A4', () => {
    expect(nearestNote(440)).toMatchObject({ name: 'A', octave: 4, midi: 69 });
    expect(nearestNote(82.41).name).toBe('E');
    expect(nearestNote(82.41).octave).toBe(2);
    expect(nearestNote(432, 432).cents).toBeCloseTo(0, 6);
    expect(nearestNote(440, 432).cents).toBeCloseTo(31.77, 1);
    expect(midiFreq(69, 442)).toBe(442);
    expect(nearestNote(midiFreq(61) * Math.pow(2, 30 / 1200)).name).toBe('C♯');
  });
});

describe('pitch tracker', () => {
  const at = (f: number): Pitch => ({ freq: f, clarity: 0.95, rms: 0.1 });

  it('smooths with a median: a single wild reading does not move it', () => {
    const t = new PitchTracker();
    for (let i = 0; i < 5; i++) t.push(at(110));
    expect(t.push(at(220))).toBeCloseTo(110, 6); // an octave error
    expect(t.push(at(110))).toBeCloseTo(110, 6);
    expect(t.push(at(165))).toBeCloseTo(110, 6); // a fifth (3rd harmonic)
    expect(t.push(at(110))).toBeCloseTo(110, 6);
  });

  it('never jumps an octave for a flicker of up to three windows', () => {
    const t = new PitchTracker();
    for (let i = 0; i < 5; i++) t.push(at(82.41));
    for (let i = 0; i < 3; i++) expect(t.push(at(164.82))).toBeCloseTo(82.41, 2);
    expect(t.push(at(82.41))).toBeCloseTo(82.41, 2);
  });

  it('follows a real change of note once it holds', () => {
    const t = new PitchTracker();
    for (let i = 0; i < 5; i++) t.push(at(110));
    t.push(at(146.83));
    expect(t.push(at(146.83))).toBeCloseTo(146.83, 2);
  });

  it('follows slow tuning changes at once', () => {
    const t = new PitchTracker();
    let f = 105;
    for (let i = 0; i < 20; i++, f *= Math.pow(2, 4 / 1200)) t.push(at(f));
    expect(centsBetween(t.current()!, f)).toBeLessThan(-4); // median lags a couple of windows…
    expect(centsBetween(t.current()!, f)).toBeGreaterThan(-16); // …but not more
  });

  it('lets go after a few windows of silence', () => {
    const t = new PitchTracker();
    for (let i = 0; i < 5; i++) t.push(at(110));
    expect(t.push(null)).toBeCloseTo(110, 6);
    t.push(null);
    t.push(null);
    expect(t.push(null)).toBeNull();
  });

  it('turns a decaying pluck into a steady reading', () => {
    const sr = 48000;
    const d = new PitchDetector(N, sr);
    const t = new PitchTracker();
    const x = pluck(sr, 45, 'guitar');
    const f = midiFreq(45);
    const out: number[] = [];
    for (let off = 0; off + N < x.length; off += 1024) {
      const v = t.push(d.detect(x.subarray(off, off + N)));
      if (v !== null) out.push(centsBetween(v, f));
    }
    expect(out.length).toBeGreaterThan(20);
    expect(Math.max(...out.map(Math.abs))).toBeLessThan(2);
  });
});
