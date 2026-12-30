import { describe, expect, it } from 'vitest';
import { bassTone, pianoTone, pluck, renderNote } from './synth';
import { midiToHz } from './voicing';

/** Strongest period (in samples) by autocorrelation, searched near the expected one. */
function period(x: Float32Array, from: number, expect: number): number {
  let best = 0;
  let bestLag = 0;
  for (let lag = Math.floor(expect * 0.8); lag <= Math.ceil(expect * 1.25); lag++) {
    let s = 0;
    for (let i = from; i < from + 4096; i++) s += x[i] * x[i + lag];
    if (s > best) (best = s), (bestLag = lag);
  }
  return bestLag;
}

describe('synth', () => {
  const sr = 44100;
  it.each([
    [40, 'guitar'],
    [64, 'guitar'],
    [69, 'ukulele'],
  ] as const)('plucks midi %i (%s) in tune, decaying, without clipping', (midi, kind) => {
    const x = pluck(sr, midi, kind);
    expect(x.every(Number.isFinite)).toBe(true);
    expect(x.reduce((m, v) => Math.max(m, Math.abs(v)), 0)).toBeLessThanOrEqual(0.9001);
    const p = period(x, 2000, sr / midiToHz(midi));
    expect(Math.abs(p - sr / midiToHz(midi))).toBeLessThan(1.5);
    const rms = (a: number, b: number) => Math.sqrt(x.slice(a, b).reduce((s, v) => s + v * v, 0) / (b - a));
    expect(rms(x.length - 4000, x.length)).toBeLessThan(rms(0, 4000) / 4);
  });
  it.each([28, 33, 43])('renders a bass note (midi %i) in tune, decaying, without clipping', (midi) => {
    const x = bassTone(sr, midi);
    expect(x.every(Number.isFinite)).toBe(true);
    expect(x.reduce((m, v) => Math.max(m, Math.abs(v)), 0)).toBeLessThanOrEqual(0.9001);
    const want = sr / midiToHz(midi);
    const p = period(x, 4000, want);
    expect(Math.abs(p - want)).toBeLessThan(2.5);
    const rms = (a: number, b: number) => Math.sqrt(x.slice(a, b).reduce((s, v) => s + v * v, 0) / (b - a));
    expect(rms(x.length - 4000, x.length)).toBeLessThan(rms(0, 8000) / 4);
    expect(renderNote(sr, midi, 'bass')).toEqual(x);
  });
  it('bass is darker than guitar at the same pitch', () => {
    // Mean absolute first difference relative to level: a rough brightness measure.
    const bright = (x: Float32Array) => {
      let d = 0;
      let a = 0;
      for (let i = 1; i < 8000; i++) (d += Math.abs(x[i] - x[i - 1])), (a += Math.abs(x[i]));
      return d / a;
    };
    expect(bright(bassTone(sr, 40))).toBeLessThan(bright(pluck(sr, 40, 'guitar')));
  });
  it('renders piano tones in tune', () => {
    const x = pianoTone(sr, 60);
    expect(x.every(Number.isFinite)).toBe(true);
    const p = period(x, 2000, sr / midiToHz(60));
    expect(Math.abs(p - sr / midiToHz(60))).toBeLessThan(1.5);
  });
});

describe('metronome clicks', () => {
  it('are short, never clip, and the downbeat is loudest', async () => {
    const { renderClick } = await import('./synth');
    for (const voice of ['wood', 'soft', 'beep'] as const) {
      const peak = (k: 'down' | 'accent' | 'beat' | 'sub') => Math.max(...renderClick(48000, voice, k).map(Math.abs));
      const down = renderClick(48000, voice, 'down');
      expect(down.length).toBeLessThan(48000 * 0.2);
      expect(peak('down')).toBeLessThanOrEqual(0.9 + 1e-6);
      expect(peak('down')).toBeGreaterThan(peak('beat'));
      expect(peak('beat')).toBeGreaterThan(peak('sub'));
      expect(Math.abs(down[0])).toBeLessThan(0.05); // a soft attack, not a click
      expect(Math.abs(down[down.length - 1])).toBeLessThan(1e-3); // and no click at the end
    }
  });
});
