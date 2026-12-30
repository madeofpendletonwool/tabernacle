import { describe, expect, it } from 'vitest';
import { parseTab } from './tabparse';
import {
  autoMode,
  beatsPerBar,
  clampBpm,
  countLines,
  effectiveMode,
  fmtDuration,
  lengthPlaySeconds,
  parseDuration,
  playSeconds,
  pxPerSecond,
  scaleBpm,
  scrollTargetFor,
  TapTempo,
  tempoSeconds,
} from './tempo';

describe('tap tempo', () => {
  it('averages the taps so far', () => {
    const t = new TapTempo();
    expect(t.tap(1000)).toBeNull();
    expect(t.tap(1500)).toBe(120);
    expect(t.steady).toBe(false);
    t.tap(2000);
    expect(t.tap(2500)).toBe(120);
    expect(t.steady).toBe(true);
  });

  it('smooths uneven taps over the window', () => {
    const t = new TapTempo();
    // 500, 520, 480, 510, 490 ms apart: averages to 500 ms = 120 bpm.
    let at = 0;
    t.tap(at);
    let bpm: number | null = null;
    for (const d of [500, 520, 480, 510, 490]) bpm = t.tap((at += d));
    expect(bpm).toBe(120);
  });

  it('keeps only the last 8 taps', () => {
    const t = new TapTempo();
    let at = 0;
    // Six slow taps (1 s), then eight at 0.5 s: only the fast ones count.
    for (let i = 0; i < 6; i++) t.tap((at += 1000));
    let bpm: number | null = null;
    for (let i = 0; i < 8; i++) bpm = t.tap((at += 500));
    expect(t.count).toBe(8);
    expect(bpm).toBe(120);
  });

  it('starts over after a 2 s pause', () => {
    const t = new TapTempo();
    t.tap(0);
    t.tap(1000); // 60
    expect(t.expired(3500)).toBe(true);
    expect(t.tap(3500)).toBeNull();
    expect(t.tap(3900)).toBe(150);
  });

  it('ignores a bounce', () => {
    const t = new TapTempo();
    t.tap(0);
    t.tap(500);
    expect(t.tap(520)).toBe(120);
    expect(t.count).toBe(2);
  });

  it('clamps to a sane range', () => {
    const t = new TapTempo();
    t.tap(0);
    expect(t.tap(1900)).toBe(31.6);
    expect(clampBpm(12)).toBe(30);
    expect(clampBpm(999)).toBe(300);
    expect(clampBpm(120.04)).toBe(120);
  });
});

describe('half / double', () => {
  it('halves and doubles', () => {
    expect(scaleBpm(140, 0.5)).toBe(70);
    expect(scaleBpm(70, 2)).toBe(140);
    expect(scaleBpm(87.5, 2)).toBe(175);
  });
  it('refuses to leave the sane range', () => {
    expect(scaleBpm(50, 0.5)).toBeNull();
    expect(scaleBpm(160, 2)).toBeNull();
  });
});

describe('time signatures and lengths', () => {
  it('counts beats per bar', () => {
    expect(beatsPerBar('4/4')).toBe(4);
    expect(beatsPerBar('3/4')).toBe(3);
    expect(beatsPerBar('6/8')).toBe(2);
    expect(beatsPerBar('12/8')).toBe(4);
    expect(beatsPerBar('7/8')).toBe(7);
    expect(beatsPerBar('')).toBe(4);
    expect(beatsPerBar('junk')).toBe(4);
  });
  it('formats and parses lengths', () => {
    expect(fmtDuration(222)).toBe('3:42');
    expect(fmtDuration(65.4)).toBe('1:05');
    expect(parseDuration('3:42')).toBe(222);
    expect(parseDuration(' 222 ')).toBe(222);
    expect(parseDuration('4m05')).toBe(245);
    expect(parseDuration('')).toBeNull();
    expect(parseDuration('3:75')).toBeNaN();
    expect(parseDuration('soon')).toBeNaN();
  });
});

describe('scroll modes', () => {
  const none = { bpm: null, time_signature: '', duration_sec: null };
  it('auto picks the best available', () => {
    expect(autoMode({ ...none, duration_sec: 200, bpm: 120 })).toBe('length');
    expect(autoMode({ ...none, bpm: 120 })).toBe('tempo');
    expect(autoMode(none)).toBe('manual');
  });
  it('falls back when the chosen mode lacks data', () => {
    expect(effectiveMode('tempo', { ...none, duration_sec: 200 })).toBe('length');
    expect(effectiveMode('length', { ...none, bpm: 90 })).toBe('tempo');
    expect(effectiveMode('tempo', { ...none, duration_sec: 200, bpm: 90 })).toBe('tempo');
    expect(effectiveMode('manual', { ...none, duration_sec: 200 })).toBe('manual');
    // Following the recording: Auto prefers it while it plays with mapped sections.
    expect(effectiveMode('', { ...none, duration_sec: 200 }, true)).toBe('recording');
    expect(effectiveMode('recording', { ...none, duration_sec: 200 }, true)).toBe('recording');
    expect(effectiveMode('recording', { ...none, duration_sec: 200 }, false)).toBe('length');
    expect(effectiveMode('tempo', { ...none, bpm: 90 }, true)).toBe('tempo');
    expect(effectiveMode('manual', none, true)).toBe('manual');
  });
});

describe('scroll-rate math', () => {
  const song = parseTab(
    ['[Intro]', '[ch]G[/ch]  [ch]D[/ch]', '', '[Verse]', '[ch]G[/ch]Today is [ch]D[/ch]gonna be', 'the day', '[tab]e|--0--|', 'B|--1--|', '', 'e|--3--|', 'B|--0--|[/tab]'].join('\n'),
    'ug',
  );

  it('counts musical lines', () => {
    // A chords-only line, a chord+lyric pair and two tab systems.
    expect(countLines(song)).toBe(4);
    expect(countLines(parseTab('Just words\nmore words\n\n[Chorus]', 'text'))).toBe(2);
  });

  it('song length: finishes a little before the end', () => {
    expect(lengthPlaySeconds(240)).toBe(225);
    expect(lengthPlaySeconds(5)).toBe(10);
    const secs = playSeconds('length', { bpm: null, time_signature: '', duration_sec: 240 }, 50)!;
    expect(secs).toBe(225);
    // 4500 px of song in 225 s = 20 px/s.
    expect(pxPerSecond(4500, secs)).toBe(20);
  });

  it('tempo: lines × bars per line × seconds per bar', () => {
    // 120 bpm 4/4 = 2 s a bar; 60 lines × 2 bars = 240 s.
    expect(tempoSeconds(60, 120, '4/4')).toBe(240);
    expect(tempoSeconds(60, 120, '4/4', 1)).toBe(120);
    // 3/4 at 90: 2 s a bar.
    expect(tempoSeconds(10, 90, '3/4', 2)).toBe(40);
    expect(playSeconds('tempo', { bpm: 120, time_signature: '4/4', duration_sec: null }, 60, { barsPerLine: 4 })).toBe(480);
    expect(playSeconds('tempo', { bpm: null, time_signature: '', duration_sec: 100 }, 60)).toBeNull();
    expect(playSeconds('manual', { bpm: 120, time_signature: '', duration_sec: 100 }, 60)).toBeNull();
  });

  it('nudge speeds up or slows down', () => {
    const t = { bpm: 120, time_signature: '4/4', duration_sec: null };
    expect(playSeconds('tempo', t, 60, { nudge: 20 })).toBe(200);
    expect(playSeconds('tempo', t, 60, { nudge: -50 })).toBe(480);
    expect(playSeconds('tempo', t, 60, { nudge: -90 })).toBe(480); // clamped
  });

  it('holds the top, never scrolls back, stops at the end', () => {
    // Reading line still above the focus point: stay at the top.
    expect(scrollTargetFor(200, 300, 0, 5000)).toBe(0);
    expect(scrollTargetFor(800, 300, 0, 5000)).toBe(500);
    // The reader scrolled ahead: don't pull them back.
    expect(scrollTargetFor(800, 300, 900, 5000)).toBe(900);
    expect(scrollTargetFor(9000, 300, 4000, 5000)).toBe(5000);
  });
});
