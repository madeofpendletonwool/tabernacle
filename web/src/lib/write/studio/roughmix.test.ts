import { describe, expect, it } from 'vitest';
import type { DraftStructure, PartName, Track, TrackFX, TrackKind } from '../types';
import { TRACK_PRESETS, faderGain } from './fx';
import { fromDb, toDb } from './loudness';
import { decide, firstPass, fxMark, places, roles, songLoudness, busiest, whose, type Options, type PartIn, type Result, type TrackIn } from './roughmix';
import type { Sound } from './sound';

/** A part as measured, playing between `from` and `to` seconds of a minute. */
const sound = (lufs: number, p: Partial<Sound> & { from?: number; to?: number } = {}): Sound => {
  const { from = 0, to = 60, ...more } = p;
  const e = 10 ** ((lufs + 0.691) / 10);
  return { lufs, peak: lufs + 12, bands: [-60, -45, -38, -38, -42, -46, -50, -58], loud: lufs, spread: 7, noise: -Infinity, tenths: Float32Array.from({ length: 600 }, (_, i) => (i >= from * 10 && i < to * 10 ? e : 0)), ...more };
};
const preset = (id: string) => structuredClone(TRACK_PRESETS.find((p) => p.id === id)!.fx);
const track = (id: string, kind: TrackKind, more: Partial<Track> = {}): Track => ({ id, name: '', kind, vol: 1, pan: 0, regions: [{ id: 'r' + id, item: 'i', bar: 0, tick: 0, dur: 60, takes: [{ take: 'take' + id, at: 0 }], pick: 0 }], ...more });
const song = (tracks: Track[], more: Partial<DraftStructure> = {}): DraftStructure => ({ v: 2, sections: [], tracks, ...more });
/** Both passes, the effects changing nothing about how loud it is. */
function rough(st: DraftStructure, sounds: Record<string, Sound | Partial<TrackIn>>, parts: Partial<Record<PartName, number>> = {}, o: Options = {}): { st: DraftStructure; r: Result; at: (id: string) => number } {
  const ins: TrackIn[] = Object.entries(sounds).map(([id, s]) => ('lufs' in s ? { id, dry: s as Sound } : { id, dry: null, ...s }));
  const ps: PartIn[] = Object.entries(parts).map(([part, l]) => ({ part: part as PartName, sound: sound(l!) }));
  const first = firstPass(st, ins, ps, o);
  const wet = new Map(ins.filter((x) => x.dry).map((x) => [x.id, x.dry!]));
  const r = decide(st, first, ins, wet, ps, o);
  const next = structuredClone(st);
  r.apply(next);
  return {
    st: next,
    r,
    at: (id) => {
      const t = next.tracks!.find((x) => x.id === id)!;
      return wet.get(id)!.lufs + toDb(faderGain(t.vol)) + (t.fx?.comp?.on ? t.fx.comp.makeup : 0);
    },
  };
}
const band = () => song([track('v', 'vocal', { fx: preset('vocal') }), track('g', 'acoustic', { fx: preset('acoustic') }), track('b', 'bass', { fx: preset('bass') }), track('e', 'electric', { fx: preset('di-crunch') })]);

describe('levels', () => {
  it('puts parts in order, whatever they were recorded at', () => {
    const m = rough(band(), { v: sound(-31), g: sound(-17), b: sound(-24), e: sound(-12) });
    const [v, g, b, e] = ['v', 'g', 'b', 'e'].map(m.at);
    expect(v).toBeGreaterThan(b);
    expect(b).toBeGreaterThan(g);
    expect(v - b).toBeGreaterThan(2.5);
    expect(v - g).toBeGreaterThan(5);
    expect(Math.abs(g - e)).toBeLessThan(1.5);
    // The amp is the player's: still there, just as it was.
    expect(m.st.tracks![3].fx!.amp).toEqual(preset('di-crunch').amp);
    // The recordings, too.
    expect(m.st.tracks!.map((t) => t.regions)).toEqual(band().tracks!.map((t) => t.regions));
  });
  it('one part on its own: in the middle, and the master does the rest', () => {
    const m = rough(song([track('g', 'acoustic')]), { g: sound(-30) });
    expect(m.st.tracks![0].pan).toBe(0);
    expect(m.r.warn).toEqual([]);
    expect(m.at('g') + toDb(faderGain(m.st.mix!.vol))).toBeGreaterThan(-23);
    expect(m.st.mix!.limiter).toBe(true);
  });
  it('the voice stays on top: a crowd behind it comes down', () => {
    const tracks = [track('v', 'vocal'), ...[1, 2, 3, 4, 5, 6].map((i) => track('e' + i, 'electric'))];
    const s = Object.fromEntries(tracks.map((t) => [t.id, sound(-20)]));
    const m = rough(song(tracks), s, { drums: -16, bass: -18 });
    expect(m.r.did.some((d) => /voice stays on top/.test(d.text))).toBe(true);
    expect(m.at('v') - m.at('e1')).toBeGreaterThan(10);
  });
  it('fits round the backing band, which only goes down from full', () => {
    const m = rough(song([track('v', 'vocal')]), { v: sound(-20) }, { drums: -26, bass: -24, guitar: -22 });
    const part = (p: PartName, l: number) => l + toDb(faderGain(m.st.jam!.parts![p]!.vol!));
    expect(m.at('v') - part('drums', -26)).toBeCloseTo(3, 0);
    expect(m.at('v') - part('guitar', -22)).toBeGreaterThan(6);
    expect(m.st.jam!.parts!.drums!.vol).toBeLessThanOrEqual(1);
  });
  it('never leaves the faders’ range, for anything', () => {
    for (const l of [-68, -50, -5, 3]) {
      const m = rough(band(), { v: sound(l), g: sound(-20), b: sound(l), e: sound(-20) }, { drums: -10 });
      for (const t of m.st.tracks!) {
        expect(t.vol).toBeGreaterThan(0);
        expect(t.vol).toBeLessThanOrEqual(1.5);
        expect(t.fx?.comp?.makeup ?? 0).toBeLessThanOrEqual(24);
      }
    }
  });
});

describe('what was set by hand', () => {
  it('stays, and the rest goes round it', () => {
    const st = band();
    st.tracks![0].vol = 0.6;
    st.tracks![1].pan = 0.8;
    st.tracks![2].fx = { comp: { on: true, thresh: -40, ratio: 8, makeup: 0 } };
    const sounds = { v: sound(-20), g: sound(-20), b: sound(-20), e: sound(-20) };
    const m = rough(st, sounds);
    expect(m.st.tracks![0].vol).toBe(0.6);
    expect(m.st.tracks![1].pan).toBe(0.8);
    expect(m.st.tracks![2].fx).toEqual(st.tracks![2].fx);
    expect(m.r.kept).toEqual([
      { name: 'Vocal 1', what: ['level'] },
      { name: 'Acoustic 2', what: ['pan'] },
      { name: 'Bass 3', what: ['effects'] },
    ]);
    expect(m.at('v') - m.at('g')).toBeGreaterThan(5);
    // The other guitar goes to the other side.
    expect(m.st.tracks![3].pan).toBeLessThan(0);
    // Asked to, it does everything.
    const over = rough(st, sounds, {}, { all: true });
    expect(over.r.kept).toEqual([]);
    expect(over.st.tracks![0].vol).not.toBe(0.6);
  });
  it('its own last settings may change; what’s been touched since may not', () => {
    const sounds = { v: sound(-20), g: sound(-20), b: sound(-20), e: sound(-20) };
    const one = rough(band(), sounds).st;
    const again = rough(one, { ...sounds, g: sound(-30) });
    expect(again.r.kept).toEqual([]);
    expect(again.at('g')).toBeCloseTo(rough(band(), sounds).at('g'), 0);
    one.tracks![1].vol = 0.33;
    one.mix = { vol: 0.2, limiter: true };
    const after = rough(one, sounds);
    expect(after.st.tracks![1].vol).toBe(0.33);
    expect(after.st.mix!.vol).toBe(0.2);
    expect(after.r.kept.map((k) => k.name)).toEqual(['Acoustic 2', 'Master']);
    // Twice over it comes out the same.
    expect(rough(one, sounds).st).toEqual(rough(one, sounds).st);
    // An amp changed since isn't the mix's: the effects it set may still change.
    one.tracks![3].fx!.amp!.drive = 0.9;
    expect(whose(one.tracks![3], one.rough).effects).toBe('rough');
  });
  it('a template’s sound is a choice; its levels were for other recordings', () => {
    const fx: TrackFX = { reverb: { on: true, kind: 'hall', mix: 0.6 } };
    const setup = { tracks: [{ name: 'Vox', kind: 'vocal' as const, vol: 0.8, pan: 0.1, fx }] };
    const st = song([track('v', 'vocal', { vol: 0.8, pan: 0.1, fx }), track('g', 'acoustic')]);
    expect(whose(st.tracks![0], undefined, [setup])).toEqual({ level: 'template', pan: 'template', effects: 'template' });
    const m = rough(st, { v: sound(-34), g: sound(-20) }, {}, { templates: [setup] });
    expect(m.st.tracks![0].fx).toEqual(fx);
    expect(m.st.tracks![0].pan).toBe(0.1);
    expect(m.st.tracks![0].vol).not.toBe(0.8);
    expect(m.r.kept).toEqual([{ name: 'Vocal 1', what: ['pan', 'effects'] }]);
  });
  it('muted and empty tracks are left alone; solo goes off, and it says so', () => {
    const st = band();
    st.tracks![1].mute = true;
    st.tracks![2].regions = [];
    st.tracks![0].solo = true;
    const m = rough(st, { v: sound(-20), g: {}, b: {}, e: sound(-20) });
    expect(m.st.tracks![1]).toEqual(st.tracks![1]);
    expect(m.st.tracks![2]).toEqual(st.tracks![2]);
    expect(m.st.tracks![0].solo).toBeUndefined();
    expect(m.r.did.filter((d) => !d.name).map((d) => d.text)).toEqual(['Muted, so left alone: Acoustic 2.', 'Solo is off (Vocal 1): a mix needs everything heard.']);
  });
  it('the marks know the effects it sets, in any order of writing', () => {
    expect(fxMark({ eq: { on: true, low: 1, mid: 0, high: 0, freq: 300, cut: 80 } })).toBe(fxMark({ eq: { cut: 80, freq: 300, high: 0, mid: 0, low: 1, on: true } }));
    expect(fxMark({})).toBe(fxMark(undefined));
    expect(fxMark(preset('vocal'))).toMatch(/^[a-z0-9]{1,16}$/);
  });
});

describe('what a mix can’t mend', () => {
  const warn = (x: Partial<TrackIn>) => rough(song([track('v', 'vocal'), track('g', 'acoustic')]), { v: x, g: sound(-20) }).r.warn.map((w) => `${w.name}: ${w.text}`);
  it('says so, plainly', () => {
    expect(warn({ dry: sound(-14), clip: { times: 40, first: 72.4 } })).toEqual(['Vocal 1: It was recorded too loud, so it crackles or sounds torn in places (first at 1:12). A mix can’t mend that: turn the input down and play it again.']);
    expect(warn({ dry: sound(-55, { peak: -42 }) })[0]).toMatch(/recorded very quietly/);
    expect(warn({ dry: sound(-30, { noise: -45 }) })[0]).toMatch(/noise behind it/);
    expect(warn({ dry: sound(-Infinity) })[0]).toMatch(/silent/);
    expect(warn({ missing: 1 })[0]).toMatch(/couldn’t be fetched/);
    expect(warn({ dry: sound(-20) })).toEqual([]);
  });
  it('nothing to hear at all', () => {
    expect(rough(song([track('v', 'vocal')]), { v: { dry: sound(-Infinity) } }).r.nothing).toBe(true);
    expect(rough(song([]), {}).r.nothing).toBe(true);
  });
  it('the band’s bass under a real one', () => {
    const r = rough(song([track('b', 'bass')]), { b: sound(-20) }, { bass: -20, drums: -20 }).r;
    expect(r.warn.map((w) => w.text)).toEqual(['The backing band’s bass is playing along with yours. Mute one of them if yours was meant to replace it.']);
  });
});

describe('effects', () => {
  const fxOf = (kind: TrackKind, s: Sound) => rough(song([track('x', kind), track('b', 'bass')]), { x: s, b: sound(-20) }).st.tracks![0].fx!;
  const plain = [-60, -45, -38, -38, -42, -46, -50, -58];
  it('takes a little off what’s too much, never a lot', () => {
    expect(fxOf('vocal', sound(-20, { bands: plain })).eq!.mid).toBe(0);
    const boxy = fxOf('acoustic', sound(-20, { bands: plain.map((b, i) => (i === 2 ? -20 : b)) })).eq!;
    expect(boxy).toMatchObject({ freq: 300 });
    expect(boxy.mid).toBeLessThanOrEqual(-2);
    expect(boxy.mid).toBeGreaterThanOrEqual(-4);
    const harsh = fxOf('electric', sound(-20, { bands: plain.map((b, i) => (i === 5 || i === 6 ? -28 : b)) })).eq!;
    expect(harsh).toMatchObject({ freq: 3200 });
    expect(harsh.mid).toBeGreaterThanOrEqual(-3);
    expect(fxOf('acoustic', sound(-20, { bands: plain.map((b, i) => (i < 2 ? -30 : b)) })).eq!.low).toBeLessThan(0);
  });
  it('no more squashing for an amp that’s already done it, and gently on noise', () => {
    const st = song([track('e', 'electric', { fx: preset('di-lead') }), track('v', 'vocal')]);
    const m = rough(st, { e: sound(-20), v: sound(-20, { noise: -40 }) });
    expect(m.st.tracks![0].fx!.comp).toBeUndefined();
    expect(m.st.tracks![0].fx!.delay).toEqual(preset('di-lead').delay);
    expect(m.st.tracks![1].fx!.comp!.ratio).toBe(2);
  });
});

describe('who’s who, and where', () => {
  it('the lead voice is the one that sings most, unless it’s called a backing one', () => {
    const ts = [track('a', 'vocal', { name: 'Harmony' }), track('b', 'vocal'), track('c', 'electric', { name: 'Solo' })];
    const r = roles(ts, new Map([['a', { id: 'a', dry: sound(-20) }], ['b', { id: 'b', dry: sound(-20, { from: 10, to: 30 }) }], ['c', { id: 'c', dry: sound(-20) }]]));
    expect([...r]).toEqual([['a', 'backing'], ['b', 'lead'], ['c', 'solo']]);
  });
  it('pairs go wide; one alone goes where there’s space', () => {
    const p = places([{ id: 'v', role: 'lead' }, { id: 'e1', role: 'rhythm' }, { id: 'e2', role: 'rhythm' }, { id: 'a', role: 'acoustic' }], [-0.25]);
    expect(Object.fromEntries(p)).toEqual({ v: 0, e1: 0.6, e2: -0.6, a: 0.3 });
    expect(places([{ id: 'a', role: 'acoustic', stereo: true }, { id: 'v', role: 'lead' }], []).get('a')).toBe(0);
  });
  it('adds parts up as they play, and finds the fullest stretch', () => {
    expect(songLoudness([{ s: sound(-20), at: -23 }, { s: sound(-30), at: -23 }])).toBeCloseTo(-20, 1);
    expect(songLoudness([])).toBe(-Infinity);
    expect(busiest([sound(-20), sound(-20, { from: 30, to: 50 })], 20)).toEqual([30, 50]);
    expect(fromDb(0)).toBe(1);
  });
});
