import { describe, expect, it } from 'vitest';
import {
  clampSpeed,
  clampTranspose,
  clock,
  defaultLayout,
  downloadName,
  initialTracks,
  instrumentOf,
  layoutFor,
  layoutMode,
  loadTracks,
  loopLabel,
  loopSet,
  mainTrack,
  pickTrack,
  saveTracks,
  scoreColors,
  speedLabel,
  staveProfile,
  stepSpeed,
  stepZoom,
  tapBar,
  trackDetail,
  trackIcon,
  tracksKey,
  tuningName,
} from './score';
import type { ScoreTrack } from '../api';

const t = (p: Partial<ScoreTrack>): ScoreTrack => ({ name: 'x', program: 25, strings: 6, percussion: false, instrument: 'guitar', ...p });

describe('track picker', () => {
  it('icons by instrument, drums by percussion', () => {
    expect(trackIcon(t({}))).toBe('guitar');
    expect(trackIcon(t({ instrument: 'bass' }))).toBe('bass');
    expect(trackIcon(t({ instrument: 'vocals' }))).toBe('mic');
    expect(trackIcon(t({ instrument: 'other', percussion: true }))).toBe('drums');
    expect(trackIcon(t({ instrument: 'keys' }))).toBe('keys');
  });
  it('knows instruments by name, then program', () => {
    expect(instrumentOf('Bass', 25, false)).toBe('bass');
    expect(instrumentOf('Uke', 0, false)).toBe('ukulele');
    expect(instrumentOf('Lead Vocals', 25, false)).toBe('vocals');
    expect(instrumentOf('Track 1', 30, false)).toBe('guitar');
    expect(instrumentOf('Track 2', 34, false)).toBe('bass');
    expect(instrumentOf('Track 3', 0, false)).toBe('keys');
    expect(instrumentOf('Kit', 0, true)).toBe('drums');
    expect(instrumentOf('Strings', 48, false)).toBe('other');
  });
  it('names tunings', () => {
    expect(tuningName([64, 59, 55, 50, 45, 40])).toBe('Standard');
    expect(tuningName([64, 59, 55, 50, 45, 38])).toBe('Drop D');
    expect(tuningName([43, 38, 33, 28])).toBe('Standard');
    expect(tuningName([64, 59, 55, 50, 45, 39])).toBe('Eb A D G B E');
    expect(tuningName([])).toBe('');
    expect(trackDetail(t({ tuning: [64, 59, 55, 50, 45, 38], capo: 2 }))).toBe('6 strings · Drop D · capo 2');
    expect(trackDetail(t({ percussion: true }))).toBe('Drum kit');
  });
  it('opens on the first guitar', () => {
    expect(mainTrack([t({ instrument: 'vocals' }), t({ instrument: 'bass' }), t({ instrument: 'guitar' })])).toBe(2);
    expect(mainTrack([t({ instrument: 'vocals' }), t({ percussion: true }), t({ instrument: 'keys' })])).toBe(2);
    expect(mainTrack([t({ percussion: true })])).toBe(0);
  });
  it('remembers the choice, if it still fits the file', () => {
    expect(initialTracks(3, null, 1, false)).toEqual([1]);
    expect(initialTracks(3, [2, 0], 1, false)).toEqual([0, 2]);
    expect(initialTracks(3, [2, 0], 1, true)).toEqual([0]); // phone: one
    expect(initialTracks(3, [7, -1, 1.5], 1, false)).toEqual([1]);
    expect(initialTracks(3, [1, 1], 0, false)).toEqual([1]);
    expect(initialTracks(0, null, 0, false)).toEqual([0]);
  });
  it('picks one, or several without leaving none', () => {
    expect(pickTrack([0], 2, false)).toEqual([2]);
    expect(pickTrack([0], 2, true)).toEqual([0, 2]);
    expect(pickTrack([0, 2], 0, true)).toEqual([2]);
    expect(pickTrack([2], 2, true)).toEqual([2]);
  });
  it('stores per user and song', () => {
    const m = new Map<string, string>();
    const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
    saveTracks(store, 1, 9, [0, 3]);
    expect(loadTracks(store, 1, 9)).toEqual([0, 3]);
    expect(loadTracks(store, 2, 9)).toBeNull();
    expect(tracksKey(1, 9)).not.toBe(tracksKey(1, 10));
    m.set(tracksKey(1, 9), '{bad');
    expect(loadTracks(store, 1, 9)).toBeNull();
  });
});

describe('layout per viewport', () => {
  it('phone: tab only, bigger, wrapped', () => {
    expect(defaultLayout(390)).toEqual({ stave: 'tab', zoom: 1.2, flow: 'page' });
    expect(defaultLayout(1280)).toEqual({ stave: 'both', zoom: 1, flow: 'page' });
    expect(defaultLayout(768).zoom).toBeLessThan(1);
  });
  it('saved choices win; bad ones fall back', () => {
    expect(layoutFor(390, { stave: 'both' })).toEqual({ stave: 'both', zoom: 1.2, flow: 'page' });
    expect(layoutFor(1280, { zoom: 9, flow: 'sideways' as never })).toEqual(defaultLayout(1280));
    expect(layoutFor(1280, null)).toEqual(defaultLayout(1280));
  });
  it('zooms by steps, within bounds', () => {
    expect(stepZoom(1, 1)).toBe(1.1);
    expect(stepZoom(1, -1)).toBe(0.9);
    expect(stepZoom(1.05, 1)).toBe(1.1);
    expect(stepZoom(1.05, -1)).toBe(1);
    expect(stepZoom(2, 1)).toBe(2);
    expect(stepZoom(0.6, -1)).toBe(0.6);
  });
  it("maps to alphaTab's enums", () => {
    expect([staveProfile('both'), staveProfile('score'), staveProfile('tab')]).toEqual([1, 2, 3]);
    expect([layoutMode('page'), layoutMode('horizontal')]).toEqual([0, 1]);
  });
});

describe('playback glue', () => {
  it('tempo 50–125%', () => {
    expect(clampSpeed(0.2)).toBe(0.5);
    expect(clampSpeed(2)).toBe(1.25);
    expect(clampSpeed(NaN)).toBe(1);
    expect(stepSpeed(1, 1)).toBe(1.05);
    expect(stepSpeed(0.5, -1)).toBe(0.5);
    expect(stepSpeed(1.23, 1)).toBe(1.25);
    expect(speedLabel(0.75)).toBe('75%');
  });
  it('A–B loop by tapping bars', () => {
    let l = { a: null, b: null } as { a: number | null; b: number | null };
    expect(loopLabel(l)).toBe('Tap the first bar');
    l = tapBar(l, 5);
    expect(l).toEqual({ a: 5, b: null });
    expect(loopSet(l)).toBe(false);
    expect(loopLabel(l)).toBe('Bar 6 → tap the last bar');
    l = tapBar(l, 2); // either order
    expect(l).toEqual({ a: 2, b: 5 });
    expect(loopSet(l)).toBe(true);
    expect(loopLabel(l)).toBe('Bars 3–6');
    l = tapBar(l, 8); // starts again
    expect(l).toEqual({ a: 8, b: null });
    expect(loopLabel(tapBar(l, 8))).toBe('Bar 9');
  });
  it('transpose and time', () => {
    expect(clampTranspose(20)).toBe(12);
    expect(clampTranspose(-3.4)).toBe(-3);
    expect(clock(65_400)).toBe('1:05');
    expect(clock(-5)).toBe('0:00');
  });
});

describe('theme and files', () => {
  it('colours from the theme', () => {
    const vars: Record<string, string> = { '--text': ' #111 ', '--accent': '#c2561c' };
    const c = scoreColors((n) => vars[n] ?? '');
    expect(c.mainGlyphColor).toBe('#111');
    expect(c.barNumberColor).toBe('#c2561c');
    expect(c.staffLineColor).toBe('#3a4049'); // fallback
  });
  it('download names', () => {
    expect(downloadName('One', 'Metallica', 'one_v2.GP5')).toBe('Metallica - One.gp5');
    expect(downloadName('A/B: C?', '', 'x.gp')).toBe('A B C.gp');
    expect(downloadName('', '', 'noext')).toBe('score.gp');
  });
});
