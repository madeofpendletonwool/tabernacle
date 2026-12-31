import { describe, expect, it } from 'vitest';
import { biquad } from '../studio/fx';
import { loudnessOf, toDb, truePeak } from '../studio/loudness';
import { AT, song } from '../session/fixtures';
import { albumFinish, CEILING, didText, FINISH, hear, lengthOf, makeMaster, masterState, recipeFor, settingsKey, shaped, shapeOf, sticksOut, targetOf, toneFix } from './master';
import type { AlbumTrack, Heard } from './types';

const rate = 48000;
let seed = 5;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 1073741824) - 1;
/** Something like a song: chords, a beat with sharp hits, a little air. */
function music(seconds: number, level: number, o: { from?: number; to?: number; hits?: number; bright?: number } = {}) {
  const x = Float32Array.from({ length: seconds * rate }, (_, i) => {
    const t = i / rate;
    if (t < (o.from ?? 0) || t >= (o.to ?? seconds)) return 0;
    const beat = t % 0.5;
    const hit = Math.exp(-beat * 40) * (o.hits ?? 1);
    return level * (0.3 * Math.sin(2 * Math.PI * 110 * t) + 0.2 * Math.sin(2 * Math.PI * 440 * t) + 0.1 * Math.sin(2 * Math.PI * 880 * t) + (0.5 * hit + (o.bright ?? 0.02)) * rnd());
  });
  return [x, x.slice()];
}
const H = (p: Partial<Heard> = {}): Heard => ({ lufs: -16, peak: -3, low: 0, high: -12, seconds: 200, start: 0, end: 198, cut: false, clips: 0, ...p });
let n = 0;
const T = (p: Partial<AlbumTrack> = {}, mix = 'mix' + ++n): AlbumTrack => {
  const t = song('Song', AT.mixed);
  return { ...t, song: { ...t.song!, mix: { uid: mix, url: '', mime: 'audio/flac', size: 1, duration_ms: 200000, created_at: '' } }, ...p };
};

describe('mastering a mixdown', () => {
  it('gets to its level with the true peak held, whatever it started at', () => {
    for (const [level, target] of [[0.05, -14], [0.4, -14], [1, -16], [0.3, -11]] as const) {
      const x = music(12, level, { hits: 0.6 });
      const r = makeMaster(x, rate, { target, low: 0, high: 0 });
      expect(Math.abs(loudnessOf(x, rate) - target), `${level} to ${target}`).toBeLessThan(0.3);
      expect(r.lufs).toBeCloseTo(loudnessOf(x, rate), 1);
      expect(toDb(truePeak(x))).toBeLessThanOrEqual(CEILING + 0.01);
      expect(r.limited).toBeLessThanOrEqual(6);
    }
  });
  it('stops short instead of squashing peaks that stick out a long way', () => {
    const x = music(12, 0.05, { hits: 12 });
    const r = makeMaster(x, rate, { target: -11, low: 0, high: 0 });
    expect(r.lufs).toBeLessThan(-12);
    expect(r.limited).toBeLessThan(7);
    const t = T({ master: { mix: 'mix1', heard: H(), result: { ...r, key: '', at: '' } } });
    expect(sticksOut({ ...FINISH, loudness: 'loud' }, t, [t])[0]).toMatch(/quieter than it should be/);
  });
  it('as mixed: only a peak that would distort comes down; silence stays silence', () => {
    const quiet = music(6, 0.1);
    const was = quiet[0].slice();
    expect(makeMaster(quiet, rate, { target: null, low: 0, high: 0 }).gain).toBe(0);
    expect(quiet[0]).toEqual(was);
    const hot = music(6, 1.6);
    expect(makeMaster(hot, rate, { target: null, low: 0, high: 0 }).gain).toBeLessThan(0);
    expect(toDb(truePeak(hot))).toBeCloseTo(CEILING, 1);
    expect(makeMaster([new Float32Array(rate * 2)], rate, { target: -14, low: 0, high: 0 }).lufs).toBe(-99);
  });
  it('shelves do what they say', () => {
    const at = (hz: number, type: 'low' | 'high', g: number) => {
      const x = Float32Array.from({ length: rate }, (_, i) => Math.sin((2 * Math.PI * hz * i) / rate));
      biquad(x, rate, type, type === 'low' ? 150 : 4500, 0.7, g);
      let top = 0;
      for (let i = rate / 2; i < rate; i++) top = Math.max(top, Math.abs(x[i]));
      return toDb(top);
    };
    expect(at(30, 'low', 2)).toBeCloseTo(2, 1);
    expect(at(3000, 'low', 2)).toBeCloseTo(0, 1);
    expect(at(15000, 'high', -2)).toBeCloseTo(-2, 1);
    expect(at(300, 'high', -2)).toBeCloseTo(0, 1);
  });
});

describe('listening to a mixdown', () => {
  it('finds where it starts and ends, and whether it was cut off', () => {
    const h = hear(music(10, 0.3, { from: 1.5, to: 8 }), rate);
    expect(h.start).toBeCloseTo(1.5, 1);
    expect(h.end).toBeCloseTo(8, 1);
    expect(h.cut).toBe(true);
    const faded = music(10, 0.3).map((c) => c.map((v, i) => v * Math.min(1, Math.max(0, (9 * rate - i) / (3 * rate)))));
    expect(hear(faded, rate)).toMatchObject({ cut: false, clips: 0, seconds: 10 });
    expect(hear([new Float32Array(rate)], rate)).toMatchObject({ lufs: -99 });
  });
  it('hears a bright one as brighter', () => {
    expect(hear(music(6, 0.3, { bright: 0.2 }), rate).high).toBeGreaterThan(hear(music(6, 0.3), rate).high + 6);
  });
});

describe('what each song gets', () => {
  const f = albumFinish({ finish: null });
  it('the same level, less for the quiet ones, and what the person says on top', () => {
    expect(targetOf(f, T())).toBe(-14);
    expect(targetOf(f, T({ energy: 1 }))).toBe(-17);
    expect(targetOf(f, T({ energy: 2 }))).toBe(-15.5);
    expect(targetOf(f, T({ energy: 5 }))).toBe(-14);
    expect(targetOf({ ...f, quiet: false }, T({ energy: 1 }))).toBe(-14);
    expect(targetOf(f, T({ finish: { nudge: -1 } }))).toBe(-15);
    expect(targetOf({ ...f, loudness: 'asis' }, T())).toBeNull();
  });
  it('tone: half the way back, 2 dB at most, and not between two', () => {
    expect(toneFix(3, [0, 0, 3])).toBe(-1.5);
    expect(toneFix(1.5, [0, 0, 1.5])).toBe(0);
    expect(toneFix(-9, [0, 0, -9])).toBe(2);
    expect(toneFix(9, [0, 9])).toBe(0);
    const all = [H(), H({ high: -11 }), H({ high: -20 })];
    expect(recipeFor(f, T(), all[2], all)).toEqual({ target: -14, low: 0, high: 2 });
    expect(recipeFor({ ...f, tone: false }, T(), all[2], all).high).toBe(0);
  });
  it('is out of date when the mixdown or a setting it depends on changes, and only then', () => {
    const t = T();
    const uid = t.song!.mix!.uid;
    const result = { key: settingsKey(f, t), gain: 2, low: 0, high: 0, lufs: -14, peak: -1, limited: 1, share: 0, at: '' };
    expect(masterState(f, t)).toBe('none');
    expect(masterState(f, { ...t, song: { ...t.song!, mix: null } })).toBe('no-mix');
    const done = { ...t, master: { mix: uid, heard: H(), result } };
    expect(masterState(f, done)).toBe('ok');
    expect(masterState(f, { ...done, finish: { gap: 0, start: 1, fade_out: 5 } })).toBe('ok');
    expect(masterState(f, { ...done, finish: { nudge: 1 } })).toBe('old-settings');
    expect(masterState({ ...f, loudness: 'loud' }, done)).toBe('old-settings');
    expect(masterState(f, { ...done, master: { ...done.master, mix: 'before' } })).toBe('old-mix');
  });
  it('says who sticks out, and what it did', () => {
    const list = [H(), H({ low: 1 }), H({ low: 9 })].map((h) => T({ master: { mix: '', heard: h } }));
    expect(sticksOut(f, list[2], list)).toEqual(['Boomier than the rest: 9 dB more low end']);
    expect(sticksOut(f, list[0], list)).toEqual([]);
    expect(didText({ key: '', gain: 3.24, low: -1, high: 0, lufs: -14, peak: -1, limited: 2, share: 0, at: '' })).toBe('up 3.2 dB, less low end, peaks held down up to 2 dB');
  });
});

describe('starts, ends and gaps', () => {
  it('drops the silence, and keeps to what’s been set', () => {
    const h = H({ seconds: 200, start: 2, end: 190 });
    expect(shapeOf(T(), h)).toMatchObject({ from: 1.95, to: 190.15, gap: 2, fadeOut: 0.05 });
    expect(shapeOf(T(), h, true).gap).toBe(0);
    expect(shapeOf(T({ finish: { start: 5, end: 100, fade_out: 8, gap: 0 } }), h)).toEqual({ from: 5, to: 100, fadeIn: 0.01, fadeOut: 8, gap: 0 });
    // Set for a mixdown that was longer: still something to hear.
    const s = shapeOf(T({ finish: { start: 300, end: 400, fade_out: 30, fade_in: 30 } }), h);
    expect(s.to).toBe(200);
    expect(s.from).toBeLessThan(s.to);
    expect(s.fadeIn + s.fadeOut).toBeLessThanOrEqual(s.to - s.from + 1e-9);
  });
  it('cut, faded and followed by quiet', () => {
    const one = [new Float32Array(rate * 10).fill(0.5)];
    const s = { from: 1, to: 5, fadeIn: 0.5, fadeOut: 1, gap: 1.5 };
    const [x] = shaped(one, rate, s);
    expect(x.length).toBe(Math.round(lengthOf(s) * rate));
    expect(x[0]).toBeLessThan(0.001);
    expect(x[2 * rate]).toBe(0.5);
    expect(x[3.5 * rate]).toBeCloseTo(0.25, 2);
    expect(x[4 * rate - 1]).toBeLessThan(0.001);
    expect(x[5 * rate]).toBe(0);
  });
});
