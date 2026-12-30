import { describe, expect, it } from 'vitest';
import { parseTimeSig } from '../../strum';
import type { DraftStructure, Section } from '../types';
import { cellAt, JamClock, LOOKAHEAD, nextBar } from './clock';
import { kitBytes, renderDrum } from './drumsynth';
import { beatCells, DRUM_INSTS, drumBar, percBar } from './grooves';
import { barEvents, bassNotes, cellSeconds, defaultPattern, partGains, resolvePattern, sectionRange, swingTick, timeline, TPC } from './plan';
import { encodeWav } from './wav';

const ts = parseTimeSig;
const sec = (p: Partial<Section>): Section => ({
  id: 'a',
  name: '',
  kind: 'verse',
  repeat: 1,
  chords: [],
  lyrics: [],
  ...p,
});
const at = (hits: { tick: number; inst: string }[], inst: string) => hits.filter((h) => h.inst === inst).map((h) => h.tick);

describe('drum grooves', () => {
  it('rock 8ths in 4/4: kick on 1 and 3, snare on 2 and 4, eighth hats', () => {
    const h = drumBar('rock', 4, ts('4/4'));
    expect(at(h, 'kick')).toEqual([0, 24, 30]);
    expect(at(h, 'snare')).toEqual([12, 36]);
    expect(at(h, 'hat')).toEqual([0, 6, 12, 18, 24, 30, 36, 42]);
  });

  it('half-time puts the snare on three', () => {
    expect(at(drumBar('halftime', 4, ts('4/4')), 'snare')).toEqual([24]);
  });

  it('four on the floor', () => {
    const h = drumBar('four', 4, ts('4/4'));
    expect(at(h, 'kick')).toEqual([0, 12, 24, 36]);
    expect(at(h, 'clap')).toEqual([12, 36]);
    expect(at(h, 'hatOpen')).toEqual([6, 18, 30, 42]);
  });

  it('shuffle rides the triplet', () => {
    expect(at(drumBar('shuffle', 4, ts('4/4')), 'ride')).toEqual([0, 8, 12, 20, 24, 32, 36, 44]);
  });

  it('6/8 counts two dotted beats: kick on one, snare on four', () => {
    expect(beatCells(6, ts('6/8'))).toEqual([0, 3]);
    const h = drumBar('six8', 6, ts('6/8'));
    expect(at(h, 'kick')).toEqual([0, 60]);
    expect(at(h, 'snare')).toEqual([36]);
    expect(at(h, 'hat')).toHaveLength(6);
    expect(at(drumBar('six8', 12, ts('12/8')), 'snare')).toEqual([36, 108]);
  });

  it('3/4 waltz: oom-pah-pah', () => {
    const h = drumBar('waltz', 3, ts('3/4'));
    expect(at(h, 'kick')).toEqual([0]);
    expect(at(h, 'snare')).toEqual([12, 24]);
  });

  it('works in odd meters', () => {
    expect(beatCells(7, ts('7/8'))).toEqual([0, 2, 4]);
    expect(beatCells(5, ts('5/4'))).toEqual([0, 1, 2, 3, 4]);
    const h = drumBar('rock', 7, ts('7/8'));
    expect(at(h, 'kick')[0]).toBe(0);
    expect(at(h, 'snare')).toEqual([24]);
    expect(Math.max(...h.map((x) => x.tick))).toBeLessThan(7 * TPC);
  });

  it('fills the end of a section and crashes into the next', () => {
    const fill = drumBar('rock', 4, ts('4/4'), { fill: true });
    const late = fill.filter((h) => h.tick >= 24 && h.inst !== 'kick');
    expect(late.map((h) => h.tick)).toEqual([24, 27, 30, 33, 36, 39, 42, 45]);
    expect(late.at(-1)!.inst).toBe('tomLo');
    expect(late[0].vel).toBeLessThan(late.at(-1)!.vel);
    const crash = drumBar('rock', 4, ts('4/4'), { crash: true });
    expect(at(crash, 'crash')).toEqual([0]);
    expect(crash.some((h) => h.tick === 0 && h.inst === 'hat')).toBe(false);
    const fill68 = drumBar('six8', 6, ts('6/8'), { fill: true }).filter((h) => h.tick >= 36 && h.inst !== 'kick');
    expect(fill68.map((h) => h.tick)).toEqual([36, 42, 48, 54, 60, 66]);
  });

  it('plays percussion: shaker sixteenths, tambourine backbeats', () => {
    expect(at(percBar('shaker', 4, ts('4/4')), 'shaker')).toHaveLength(16);
    expect(at(percBar('tambourine', 4, ts('4/4')), 'tambourine').filter((t) => t % 12 === 0)).toEqual([12, 36]);
    expect(at(percBar('cowbell', 6, ts('6/8')), 'cowbell')).toEqual([0, 36]);
    expect(percBar('off', 4, ts('4/4'))).toEqual([]);
  });

  it('picks grooves for the time signature and feel', () => {
    expect(defaultPattern('drums', ts('6/8'), 'straight')).toBe('six8');
    expect(defaultPattern('drums', ts('3/4'), 'straight')).toBe('waltz');
    expect(defaultPattern('drums', ts('4/4'), 'shuffle')).toBe('shuffle');
    expect(defaultPattern('drums', ts('4/4'), 'straight')).toBe('rock');
    expect(defaultPattern('guitar', ts('6/8'), 'straight')).toBe('six8');
    expect(defaultPattern('perc', ts('4/4'), 'straight')).toBe('off');
  });

  it('swings off-beats later, leaving beats alone', () => {
    expect(swingTick(6, 'straight', ts('4/4'))).toBe(6);
    expect(swingTick(6, 'shuffle', ts('4/4'))).toBe(8);
    expect(swingTick(18, 'shuffle', ts('4/4'))).toBe(20);
    expect(swingTick(12, 'swing', ts('4/4'))).toBe(12);
    expect(swingTick(6, 'swing', ts('4/4'))).toBeGreaterThan(6);
    expect(swingTick(6, 'swing', ts('4/4'))).toBeLessThan(8);
    expect(swingTick(6, 'shuffle', ts('6/8'))).toBe(6);
  });
});

describe('jam plan', () => {
  const st: DraftStructure = {
    v: 2,
    sections: [
      sec({
        id: 'v',
        kind: 'verse',
        repeat: 2,
        chords: [
          ['G', '', '', ''],
          ['', '', 'D', ''],
        ],
      }),
      sec({
        id: 'c',
        kind: 'chorus',
        chords: [['C', '', '', '']],
        jam: { drums: 'four', fill: false },
      }),
      sec({ id: 'c2', kind: 'chorus', of: 'c' }),
      sec({
        id: 'w',
        kind: 'bridge',
        lyrics: [
          {
            text: 'la la',
            chords: [
              { at: 0, chord: 'Em' },
              { at: 3, chord: 'A' },
            ],
          },
        ],
      }),
      sec({ id: 'e', kind: 'outro' }),
    ],
  };

  it('lays sections out as bars', () => {
    const tl = timeline(st, '4/4');
    expect(tl.map((b) => b.sectionId)).toEqual(['v', 'v', 'v', 'v', 'c', 'c2', 'w', 'w']);
    expect(tl.map((b) => [b.first, b.last])).toEqual([
      [true, false],
      [false, false],
      [false, false],
      [false, true],
      [true, true],
      [true, true],
      [true, false],
      [false, true],
    ]);
    // A chord rings on into the next bar until it changes.
    expect(tl[1].chords).toEqual(['G', 'G', 'D', 'D']);
    expect(tl[2].chords).toEqual(['G', 'G', 'G', 'G']);
    expect(tl[1].starts).toEqual([true, false, true, false]);
    expect(tl[5].chords[0]).toBe('C'); // "of" plays its source
    expect(tl.slice(6).map((b) => b.chords[0])).toEqual(['Em', 'A']); // lyric chords, a bar each
    expect(tl[3].next).toBe('C');
    expect(sectionRange(tl, 0)).toEqual([0, 4]);
    expect(sectionRange(tl, 4)).toBeNull();
    expect(timeline(st, '3/4')[0].cells).toBe(3);
  });

  it('resolves patterns: the section, then the song, then the default', () => {
    const tl = timeline(st, '4/4');
    const jam = {
      count_in: 0,
      click: false,
      fills: true,
      parts: { drums: { vol: 1, pattern: 'halftime' } },
    };
    expect(resolvePattern('drums', tl[0], jam, ts('4/4'), 'straight')).toBe('halftime');
    expect(resolvePattern('drums', tl[4], jam, ts('4/4'), 'straight')).toBe('four');
    expect(resolvePattern('bass', tl[0], jam, ts('4/4'), 'straight')).toBe('rootfifth');
  });

  it('makes a bar of events: crash into a section, fill out of one unless turned off', () => {
    const tl = timeline(st, '4/4');
    const ctx = {
      ts: ts('4/4'),
      feel: 'straight' as const,
      jam: undefined,
      click: false,
    };
    const last = barEvents(tl[3], ctx);
    expect(last.some((e) => e.part === 'drums' && e.hit === 'tomLo')).toBe(true);
    const chorus = barEvents(tl[4], ctx);
    expect(chorus.some((e) => e.part === 'drums' && e.hit === 'crash')).toBe(true);
    expect(chorus.some((e) => e.part === 'drums' && e.hit === 'tomLo')).toBe(false);
    expect(barEvents(tl[0], ctx).some((e) => e.part === 'drums' && e.hit === 'crash')).toBe(false);
    for (let i = 1; i < last.length; i++) expect(last[i].tick).toBeGreaterThanOrEqual(last[i - 1].tick);
  });

  it('strums the pattern with the chord sounding at each stroke', () => {
    const tl = timeline(st, '4/4');
    const ev = barEvents(tl[1], {
      ts: ts('4/4'),
      feel: 'straight',
      jam: undefined,
      click: false,
    }).filter((e) => e.part === 'guitar');
    expect(ev.map((e) => e.tick)).toEqual([0, 12, 18, 24, 30, 36, 42]); // D - D U - U D U, and the change to D on three
    expect(ev.map((e) => (e.part === 'guitar' ? e.chord : ''))).toEqual(['G', 'G', 'G', 'D', 'D', 'D', 'D']);
    // A change on a silent slot still sounds.
    const sparse = timeline(
      {
        v: 2,
        sections: [
          sec({
            chords: [
              ['G', '', '', ''],
              ['G', 'C', '', ''],
            ],
          }),
        ],
      },
      '4/4',
    );
    const t = barEvents(sparse[1], {
      ts: ts('4/4'),
      feel: 'straight',
      jam: {
        count_in: 0,
        click: false,
        fills: false,
        parts: { guitar: { vol: 1, pattern: 'downs' } },
      },
      click: false,
    });
    expect(t.filter((e) => e.part === 'guitar').map((e) => (e.part === 'guitar' ? e.chord : ''))).toEqual(['G', 'C', 'C', 'C']);
  });

  it('plays bass lines: root and fifth, walking, held roots', () => {
    expect(bassNotes('G')).toEqual({ root: 31, third: 35, fifth: 38 });
    expect(bassNotes('Am')).toEqual({ root: 33, third: 36, fifth: 40 });
    expect(bassNotes('D/F#')!.root).toBe(30);
    expect(bassNotes('Bdim')!.fifth - bassNotes('Bdim')!.root).toBe(6);
    const tl = timeline(
      {
        v: 2,
        sections: [
          sec({
            chords: [
              ['G', '', '', ''],
              ['C', '', '', ''],
            ],
          }),
        ],
      },
      '4/4',
    );
    const notes = (id: string) =>
      barEvents(tl[0], {
        ts: ts('4/4'),
        feel: 'straight',
        jam: {
          count_in: 0,
          click: false,
          fills: false,
          parts: {
            bass: { vol: 1, pattern: id },
            drums: { vol: 1, pattern: 'off' },
          },
        },
        click: false,
      })
        .filter((e) => e.part === 'bass')
        .map((e) => (e.part === 'bass' ? [e.tick, e.midi] : []));
    expect(notes('rootfifth')).toEqual([
      [0, 31],
      [24, 38],
    ]);
    expect(notes('root')).toEqual([[0, 31]]);
    expect(notes('walk').map((n) => n[1])).toEqual([31, 35, 38, 35]); // G B D, then B: a half step under C
    expect(notes('eighths')).toHaveLength(8);
  });

  it('mixes: mute, solo and volume', () => {
    expect(partGains(undefined).guitar).toBeGreaterThan(0);
    const g = partGains({
      count_in: 0,
      click: false,
      fills: true,
      parts: {
        drums: { vol: 0.5, solo: true },
        bass: { vol: 1, solo: true, mute: true },
        guitar: { vol: 1 },
      },
    });
    expect(g.guitar).toBe(0);
    expect(g.drums).toBe(0.5);
    expect(g.bass).toBe(1);
    expect(
      partGains({
        count_in: 0,
        click: false,
        fills: true,
        parts: { keys: { vol: 1, mute: true } },
      }).keys,
    ).toBe(0);
  });
});

describe('jam clock (lookahead scheduling)', () => {
  it('counts cells in seconds the way tempo is tapped', () => {
    expect(cellSeconds(120, ts('4/4'))).toBeCloseTo(0.5);
    expect(cellSeconds(60, ts('6/8'))).toBeCloseTo(1 / 3); // dotted quarter = 60
    expect(cellSeconds(120, ts('7/8'))).toBeCloseTo(0.5);
  });

  it('hands out the cells that start within the lookahead, each once, at exact times', () => {
    const clock = new JamClock(
      {
        cells: () => 4,
        cellSeconds: () => 0.5,
        next: (b) => nextBar(b, { from: 0, to: 2, loop: false }),
      },
      10,
      0,
    );
    const first = clock.take(10 + LOOKAHEAD);
    expect(first).toEqual([{ bar: 0, cell: 0, time: 10, dur: 0.5 }]);
    expect(clock.take(10 + LOOKAHEAD)).toEqual([]); // nothing twice
    // A late timer catches up: everything due is handed out, on time.
    const late = clock.take(11.35 + LOOKAHEAD);
    expect(late.map((c) => [c.bar, c.cell, c.time])).toEqual([
      [0, 1, 10.5],
      [0, 2, 11],
      [0, 3, 11.5],
    ]);
    const rest = clock.take(100);
    expect(rest.map((c) => `${c.bar}.${c.cell}`)).toEqual(['1.0', '1.1', '1.2', '1.3']);
    expect(clock.done).toBe(true);
  });

  it('applies a tempo change from the next cell', () => {
    let sec = 0.5;
    const clock = new JamClock({ cells: () => 4, cellSeconds: () => sec, next: () => 0 }, 0, 0);
    clock.take(0.6);
    sec = 0.25;
    const after = clock.take(1.6);
    expect(after.map((c) => c.time)).toEqual([1, 1.25, 1.5]);
  });

  it('counts in, then loops a range', () => {
    const o = { from: 2, to: 4, loop: true };
    const clock = new JamClock({ cells: () => 2, cellSeconds: () => 1, next: (b) => nextBar(b, o) }, 0, -2);
    const bars = clock.take(14).map((c) => c.bar);
    expect(bars).toEqual([-2, -2, -1, -1, 2, 2, 3, 3, 2, 2, 3, 3, 2, 2]);
    expect(nextBar(5, { from: 0, to: 6, loop: false })).toBeNull();
    expect(nextBar(-1, { from: 3, to: 6, loop: false })).toBe(3);
  });

  it('jumps to a bar from the next cell handed out', () => {
    const clock = new JamClock({ cells: () => 4, cellSeconds: () => 0.5, next: (b) => b + 1 }, 0, 0);
    clock.take(0.4);
    clock.jump(7);
    expect(clock.take(0.9)[0]).toMatchObject({ bar: 7, cell: 0, time: 0.5 });
  });

  it('finds the cell being heard for the playhead', () => {
    const q = [{ time: 1 }, { time: 1.5 }, { time: 2 }];
    expect(cellAt(q, 0.5)).toBeNull();
    expect(cellAt(q, 1.7)).toBe(q[1]);
    expect(cellAt(q, 5)).toBe(q[2]);
  });
});

describe('drum synth and bounce', () => {
  it('renders every sound, bounded and not silent', () => {
    for (const inst of DRUM_INSTS) {
      const x = renderDrum(22050, inst);
      let peak = 0;
      for (const v of x) peak = Math.max(peak, Math.abs(v));
      expect(peak, inst).toBeGreaterThan(0.1);
      expect(peak, inst).toBeLessThanOrEqual(1);
      expect(Math.abs(x[x.length - 1])).toBe(0);
    }
    expect(renderDrum(22050, 'snare')).toEqual(renderDrum(22050, 'snare')); // deterministic
    expect(kitBytes(44100)).toBeLessThan(2_000_000);
  });

  it('writes 16-bit PCM WAV', () => {
    const l = new Float32Array([0, 0.5, -1, 2]);
    const wav = new DataView(
      encodeWav({
        numberOfChannels: 2,
        sampleRate: 44100,
        length: 4,
        getChannelData: () => l,
      }),
    );
    const s = (o: number) => String.fromCharCode(...[0, 1, 2, 3].map((i) => wav.getUint8(o + i)));
    expect(s(0)).toBe('RIFF');
    expect(s(8)).toBe('WAVE');
    expect(wav.getUint16(22, true)).toBe(2);
    expect(wav.getUint32(40, true)).toBe(16);
    expect(wav.byteLength).toBe(44 + 16);
    expect(wav.getInt16(44 + 4 * 2, true)).toBe(-32768);
    expect(wav.getInt16(44 + 6 * 2, true)).toBe(32767); // clipped
  });
});
