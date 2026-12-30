import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { tempoMapOf, timeline } from '../jam/plan';
import type { DraftStructure } from '../types';
import { CHIRPS, chirp, chirpTimes, detectLatency, latencyFor, pairKey } from './calibrate';
import { AMPS, ampStage, audible, cabImpulse, chainKey, compNode, CURVE_IN, delaySeconds, faderGain, shaperCurve, TRACK_PRESETS } from './fx';
import { encodeMp3 } from './mp3';
import { fromBase64, Peaks, peaksOf, toBase64 } from './peaks';
import { layTakes, pieceGain, placeOf, playPieces, slicePasses } from './place';
import { wavParts } from './wavout';

let seed = 3;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 1073741824) - 1;

describe('finding the round trip', () => {
  const sr = 48000;
  /** What the microphone hears: the chirps `ms` late, quieter, with an echo, hiss and hum. */
  const room = (ms: number, o: { level?: number; noise?: number; echo?: number; drop?: number[] } = {}) => {
    const first = 0.1;
    const rec = new Float32Array(Math.round(sr * 6));
    const c = chirp(sr);
    chirpTimes().forEach((t, k) => {
      if (o.drop?.includes(k)) return;
      const at = (first + t + ms / 1000) * sr;
      const i0 = Math.floor(at);
      const f = at - i0;
      for (let i = 0; i < c.length + 1; i++) {
        const v = (c[i] ?? 0) * (1 - f) + (c[i - 1] ?? 0) * f;
        rec[i0 + i] += v * (o.level ?? 0.2);
        rec[i0 + i + 480] += v * (o.echo ?? 0);
      }
    });
    for (let i = 0; i < rec.length; i++) rec[i] += rnd() * (o.noise ?? 0) + 0.01 * Math.sin((2 * Math.PI * 60 * i) / sr);
    return detectLatency(rec, sr, first);
  };
  it('to a fraction of a sample when quiet', () => {
    const r = room(23.4)!;
    expect(r.ms).toBeCloseTo(23.4, 1);
    expect(r).toMatchObject({ found: CHIRPS, confidence: 'good' });
  });
  it('in noise louder than most rooms, and with an echo as loud as the sound', () => {
    expect(Math.abs(room(61.7, { level: 0.05, noise: 0.04 })!.ms - 61.7)).toBeLessThan(0.3);
    expect(Math.abs(room(180, { level: 0.1, echo: 0.1, noise: 0.01 })!.ms - 180)).toBeLessThan(0.3);
  });
  it('with some chirps lost it says how sure it is; with nothing to hear it says nothing', () => {
    expect(room(40, { drop: [1, 4, 6] })).toMatchObject({ confidence: 'fair', found: 5 });
    expect(room(40, { level: 0, noise: 0.05 })?.confidence ?? 'none').not.toBe('good');
    expect(detectLatency(new Float32Array(sr * 6), sr, 0.1)).toBeNull();
  });
  it('measured beats reported, and the nudge goes on top of either', () => {
    const k = pairKey('Mic', 'Speakers', 48000);
    const rep = { base: 0.01, output: 0.02 };
    expect(latencyFor({ pairs: {}, nudge: {} }, k, rep)).toEqual({ ms: 30, source: 'reported', nudge: 0 });
    expect(latencyFor({ pairs: {}, nudge: { [k]: -4 } }, k, rep)).toMatchObject({ ms: 26, source: 'manual' });
    expect(latencyFor({ pairs: { [k]: { ms: 41, confidence: 'good', at: 0 } }, nudge: { [k]: 2 } }, k, rep)).toMatchObject({ ms: 43, source: 'measured' });
  });
});

describe('a click recorded along with the song', () => {
  // The whole way round: the song plays, a player hits a click dead on a beat,
  // the sound comes in late, and the take is placed and played back.
  const st = { v: 2, sections: [{ id: 'a', kind: 'verse', name: '', repeat: 1, lyrics: [], chords: Array.from({ length: 8 }, () => ['C']) }], tracks: [{ id: 't', name: '', kind: 'other', vol: 1, pan: 0, regions: [] }] } as unknown as DraftStructure;
  for (const [what, structure, bpm] of [
    ['steady', st, 97],
    ['slowing down', { ...st, arrangement: [{ id: 'i', section: 'a', ramp: { to: 70, bars: 4 } }] } as DraftStructure, 120],
  ] as const)
    for (const latency of [0.0123, 0.187])
      it(`lands within a millisecond (${what}, ${Math.round(latency * 1000)} ms round trip)`, () => {
        const s = structuredClone(structure);
        const tl = timeline(s, '4/4', bpm);
        const p = placeOf(tl, tempoMapOf(tl));
        const sr = 48000;
        const hits = [[2, 0], [3, 24], [5, 12]].map(([b, t]) => p.map.secondsAt(b, t));
        const [a, b] = [p.map.secondsAt(2), p.map.secondsAt(6)];
        // The song from bar 1 (a bar's run-up) at clock 100.
        const clock = 100;
        const sec0 = p.map.secondsAt(1);
        const fileStart = 99.4567;
        const file = new Float32Array(Math.round(sr * 30));
        for (const h of hits) file[Math.round((clock + h - sec0 + latency - fileStart) * sr)] = 1;
        const cut = slicePasses({ take: 'k', fileStart, stop: fileStart + 30, latency, passes: [{ t: clock, sec: sec0 }], a, b, loop: false });
        layTakes(s, p, 't', a, cut.b, cut.lanes, 0);
        const out = new Float32Array(Math.round(p.map.total * sr));
        for (const x of playPieces(s.tracks![0], p)) for (let i = Math.ceil(x.t0 * sr); i < x.t1 * sr; i++) out[i] += file[Math.round((x.at + i / sr - x.t0) * sr)] * pieceGain(x, i / sr);
        const heard = [...out].flatMap((v, i) => (v > 0.5 ? [i / sr] : []));
        // The first is on the region's own first sample, under its 2 ms declick: it may start a sample late.
        const later = hits.slice(1);
        expect(heard.filter((x) => x > a + 0.01)).toHaveLength(later.length);
        for (const h of later) expect(Math.min(...heard.map((x) => Math.abs(x - h)))).toBeLessThan(0.0001);
      });
});

describe('effects', () => {
  it('the limiter: nothing over the ceiling, everything else untouched and just 3 ms late', () => {
    const made: Record<string, new (o: object) => { process(i: Float32Array[][], o: Float32Array[][], p: object): boolean }> = {};
    const src = readFileSync(new URL('./studio.worklet.js', import.meta.url), 'utf8');
    new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate', 'currentFrame', src)(class { port = {}; }, (n: string, c: never) => (made[n] = c), 48000, 0);
    const run = (x: Float32Array, on = 1) => {
      const l = new made['tbn-limit']({});
      const out = new Float32Array(x.length);
      for (let i = 0; i + 128 <= x.length; i += 128) {
        const o = [new Float32Array(128), new Float32Array(128)];
        l.process([[x.subarray(i, i + 128), x.subarray(i, i + 128)]], [o], { on: [on] });
        out.set(o[0], i);
      }
      return out;
    };
    const loud = Float32Array.from({ length: 128 * 300 }, (_, i) => (i > 9000 && i < 20000 ? 3 : 0.3) * Math.sin(i / 7) + (i === 30000 ? 5 : 0));
    const out = run(loud);
    expect(Math.max(...out.map(Math.abs))).toBeLessThanOrEqual(0.8911);
    for (let i = 1000; i < 8000; i++) expect(out[i + 144]).toBeCloseTo(loud[i], 6);
    const off = run(loud, 0);
    for (let i = 0; i < 25000; i += 97) expect(off[i + 144]).toBeCloseTo(loud[i], 6);
  });

  it('the recorder: exactly the frames asked for, the channel asked for, silence where the input drops out', () => {
    const src = readFileSync(new URL('./studio.worklet.js', import.meta.url), 'utf8');
    const posted: { type: string; data?: Float32Array; frames?: number; start?: number }[] = [];
    let Rec!: new () => { port: { onmessage(e: object): void }; process(i: Float32Array[][]): void };
    const g = globalThis as { currentFrame?: number };
    g.currentFrame = 0;
    // currentFrame has to move: read it off the global.
    new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate', src)(class { port = { postMessage: (m: never) => posted.push(m) }; }, (n: string, c: never) => n === 'tbn-rec' && (Rec = c), 48000);
    const r = new Rec();
    r.port.onmessage({ data: { type: 'pick', ch: 1 } });
    r.port.onmessage({ data: { type: 'start', frame: 200 } });
    r.port.onmessage({ data: { type: 'stop', frame: 10_005 } });
    for (let f = 0; f < 12_000; f += 128) {
      g.currentFrame = f;
      const gone = f >= 5120 && f < 5376;
      r.process([gone ? [] : [new Float32Array(128).fill(-1), Float32Array.from({ length: 128 }, (_, i) => f + i)]]);
    }
    const all = posted.filter((m) => m.type === 'pcm').flatMap((m) => [...m.data!]);
    expect(posted.find((m) => m.type === 'stopped')).toMatchObject({ start: 200, frames: 9805 });
    expect(all).toHaveLength(9805);
    expect([all[0], all[1000], all.at(-1)]).toEqual([200, 1200, 10_004]);
    expect(all.slice(5120 - 200, 5376 - 200).every((v) => v === 0)).toBe(true);
    delete g.currentFrame;
  });

  it('compressor: make-up is what the knob says, below the threshold nothing changes', () => {
    const c = compNode({ on: true, thresh: -20, ratio: 4, makeup: 0 });
    // The node adds (1 / full-range gain) ^ 0.6 itself: about 0.6 × 15 dB less the knee.
    expect(20 * Math.log10(c.gain)).toBeGreaterThan(-9.1);
    expect(20 * Math.log10(c.gain)).toBeLessThan(-7);
    expect(compNode({ on: true, thresh: -20, ratio: 1, makeup: 6 }).gain).toBeCloseTo(1.995, 2);
  });
  it('faders, delays, solos', () => {
    expect([faderGain(0), faderGain(1)]).toEqual([0, 1]);
    expect(delaySeconds('8d', 120)).toBe(0.375);
    expect(delaySeconds('4', 20)).toBe(1.9);
    expect(audible([{}, { mute: true }, { solo: true }], false)).toEqual([false, false, true]);
    expect(audible([{}, { mute: true }], false)).toEqual([true, false]);
    expect(audible([{}, {}], true)).toEqual([false, false]);
  });
  it('the amp: more drive is more gain, less level out; the curve is smooth, lopsided and passes silence', () => {
    for (const { set } of AMPS) {
      const lo = ampStage({ ...set, drive: 0 });
      const hi = ampStage({ ...set, drive: 1 });
      expect(hi.gain1 * hi.gain2).toBeGreaterThan(lo.gain1 * lo.gain2 * 5);
      expect(hi.out).toBeLessThan(lo.out);
      expect(ampStage({ ...set, bass: 0.5, treble: 0.5 }).tone).toMatchObject({ bass: 0, treble: 0 });
    }
    const y = shaperCurve(0.2);
    expect(y[2048]).toBe(0);
    for (let i = 1; i < y.length; i++) expect(y[i]).toBeGreaterThanOrEqual(y[i - 1]);
    expect(Math.abs(y[0])).not.toBeCloseTo(y.at(-1)!, 2);
    expect((y[2049] - y[2047]) / ((2 * CURVE_IN) / 2048)).toBeCloseTo(1 - Math.tanh(0.2) ** 2, 2);
  });
  it('cabinets: about the same loudness at 1 kHz at any rate, and dull at the top', () => {
    const at = (x: Float32Array, sr: number, hz: number) => {
      let [re, im] = [0, 0];
      x.forEach((v, i) => {
        re += v * Math.cos((2 * Math.PI * hz * i) / sr);
        im += v * Math.sin((2 * Math.PI * hz * i) / sr);
      });
      return 20 * Math.log10(Math.hypot(re, im));
    };
    for (const cab of ['open', 'closed', 'bass'] as const)
      for (const sr of [44100, 48000, 96000]) {
        const x = cabImpulse(sr, cab);
        expect(at(x, sr, 1000)).toBeCloseTo(0, 1);
        expect(at(x, sr, 12000)).toBeLessThan(-15);
        expect(at(x, sr, 20)).toBeLessThan(-6);
      }
  });
  it('presets only rebuild the chain when what is in it changes', () => {
    const p = TRACK_PRESETS.find((x) => x.id === 'di-crunch')!.fx;
    expect(chainKey({ ...p, amp: { ...p.amp!, drive: 1 } })).toBe(chainKey(p));
    expect(chainKey({ ...p, amp: { ...p.amp!, model: 'lead' } })).not.toBe(chainKey(p));
    expect(chainKey(undefined)).toBe('||');
  });
});

describe('files out', () => {
  const tone = Float32Array.from({ length: 48000 }, (_, i) => 0.5 * Math.sin(i / 20));
  it('WAV at 24 bits comes back to within a step; 16 is dithered but near', () => {
    for (const bits of [16, 24] as const) {
      const b = Buffer.concat(wavParts([tone, tone.map((v) => -v)], 48000, bits));
      expect([b.readUInt16LE(22), b.readUInt32LE(24), b.readUInt16LE(34), b.readUInt32LE(40)]).toEqual([2, 48000, bits, b.length - 44]);
      const w = bits / 8;
      const full = 2 ** (bits - 1);
      for (let i = 0; i < 48000; i += 37) expect(Math.abs(b.readIntLE(44 + i * 2 * w, w) / full - tone[i])).toBeLessThan(2 / full);
    }
  });
  it('MP3: whole frames at the bit rate asked for, the length of the song', async () => {
    const b = Buffer.concat(await encodeMp3([tone, tone], 48000, 192));
    let at = 0;
    let frames = 0;
    while (at + 4 <= b.length) {
      expect(b.readUInt16BE(at) & 0xfffa).toBe(0xfffa);
      expect(b[at + 2] >> 4).toBe(11); // 192 kbit/s
      at += Math.floor((144 * 192000) / 48000) + ((b[at + 2] >> 1) & 1);
      frames++;
    }
    expect((frames * 1152) / 48000).toBeGreaterThan(1);
    expect((frames * 1152) / 48000).toBeLessThan(1.1);
  });
  it('waveforms: the same whether taken as it records or after, and through base64', () => {
    const p = new Peaks(960);
    for (let i = 0; i < tone.length; i += 700) p.add(tone.subarray(i, i + 700));
    expect(p.all()).toEqual(peaksOf([tone], 48000));
    expect(fromBase64(toBase64(p.all()))).toEqual(p.all());
  });
});
