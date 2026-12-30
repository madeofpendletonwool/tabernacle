import { describe, expect, it } from 'vitest';
import { riffToAlphaTex } from '../../listen/alphatex';
import { riffLines } from '../content';
import { playNotes } from '../jam/plan';
import type { Riff } from '../types';
import {
  combineDigits,
  copyBars,
  cyclePosition,
  deleteAt,
  deleteBars,
  duplicateBar,
  emptyRiff,
  enterFret,
  enterRest,
  insertBars,
  moveToString,
  pasteBars,
  setBend,
  setDuration,
  toggleTech,
  toggleTie,
  transposeRange,
  UndoStack,
  valueOf,
  valueTicks,
} from './tabedit';

const blank = (): Riff => emptyRiff('guitar', 4, 4, 1);

describe('tab editor', () => {
  it('note values in ticks: 1 whole … 5 sixteenth, dots and triplets', () => {
    expect(valueTicks({ value: 1 }, 4)).toBe(48);
    expect(valueTicks({ value: 4 }, 4)).toBe(12);
    expect(valueTicks({ value: 16 }, 4)).toBe(3);
    expect(valueTicks({ value: 8, dot: true }, 4)).toBe(9);
    expect(valueTicks({ value: 8, triplet: true }, 4)).toBe(4);
    expect(valueTicks({ value: 16, dot: true }, 4)).toBeNull(); // 4.5 ticks
    expect(valueTicks({ value: 8 }, 8)).toBe(12);
    expect(valueOf(9, 4)).toEqual({ value: 8, dot: true });
  });

  it('types frets (two digits), stacks a chord on a beat, cuts a ringing note short', () => {
    let r = enterFret(blank(), { tick: 0, string: 6 }, 3, 12);
    expect(r.notes[0]).toMatchObject({ start: 0, dur: 12, midi: 43, string: 6, fret: 3 });
    expect(combineDigits(1, 2)).toEqual({ fret: 12, combined: true });
    expect(combineDigits(3, 2)).toEqual({ fret: 2, combined: false });
    r = enterFret(r, { tick: 0, string: 5 }, 2, 12);
    r = enterFret(r, { tick: 0, string: 4 }, 0, 12);
    expect(r.notes.filter((n) => n.start === 0).length).toBe(3);
    // A long note, then one on the same string inside it: the first stops there.
    r = enterFret(r, { tick: 12, string: 1 }, 5, 36);
    r = enterFret(r, { tick: 24, string: 1 }, 7, 12);
    expect(r.notes.find((n) => n.start === 12)!.dur).toBe(12);
    // Replacing keeps its velocity; a beat's length changes with setDuration.
    r = setDuration(r, 0, 6);
    expect(r.notes.filter((n) => n.start === 0).every((n) => n.dur === 6)).toBe(true);
    // Past the end grows the riff a bar.
    r = enterFret(r, { tick: 48, string: 3 }, 2, 12);
    expect(r.bars).toBe(2);
  });

  it('rests, deletes, ties', () => {
    let r = enterFret(blank(), { tick: 0, string: 2 }, 5, 24);
    r = enterRest(r, 12, 12);
    expect(r.notes[0].dur).toBe(12);
    r = enterFret(r, { tick: 24, string: 2 }, 8, 12);
    r = toggleTie(r, { tick: 24, string: 2 });
    expect(r.notes[1]).toMatchObject({ tie: true, fret: 5 });
    r = toggleTie(r, { tick: 24, string: 2 });
    expect(r.notes[1].tie).toBeUndefined();
    r = deleteAt(r, { tick: 24, string: 2 });
    expect(r.notes.length).toBe(1);
  });

  it('techniques: h p / \\ b r ~ x PM <>, with opposites exclusive and a bend amount', () => {
    let r = enterFret(blank(), { tick: 0, string: 3 }, 7, 12);
    const c = { tick: 0, string: 3 };
    r = toggleTech(r, c, 'h');
    r = toggleTech(r, c, 'p');
    expect(r.notes[0].tech).toEqual(['p']);
    r = toggleTech(r, c, 'p');
    r = toggleTech(r, c, 'b');
    expect(r.notes[0]).toMatchObject({ tech: ['b'], bend: 2 });
    r = setBend(r, c, 1);
    expect(r.notes[0].bend).toBe(1);
    r = toggleTech(r, c, '~');
    r = toggleTech(r, c, 'pm');
    expect(r.notes[0].tech).toEqual(['b', '~', 'pm']);
    r = toggleTech(r, c, 'b');
    expect(r.notes[0].bend).toBeUndefined();
  });

  it('transposes a selection and moves notes across strings at the same pitch', () => {
    let r = enterFret(blank(), { tick: 0, string: 6 }, 3, 12);
    r = enterFret(r, { tick: 12, string: 5 }, 2, 12);
    r = transposeRange(r, { from: 0, to: 24 }, 2);
    expect(r.notes.map((n) => [n.string, n.fret, n.midi])).toEqual([
      [6, 5, 45],
      [5, 4, 49],
    ]);
    r = moveToString(r, { from: 0, to: 12 }, -1);
    expect(r.notes[0]).toMatchObject({ string: 5, fret: 0, midi: 45 });
    // Lower than the low string: can't go further down.
    const low = moveToString(r, { from: 0, to: 12 }, 1);
    expect(low.notes[0]).toMatchObject({ string: 6, fret: 5 });
    const { riff, cursor } = cyclePosition(r, { tick: 12, string: 5 });
    expect(riff.notes[1].midi).toBe(49);
    expect(cursor.string).not.toBe(5);
  });

  it('bars: copy, paste, insert, delete, duplicate', () => {
    let r = enterFret(blank(), { tick: 0, string: 1 }, 0, 12);
    r = enterFret(r, { tick: 36, string: 1 }, 3, 12);
    r = duplicateBar(r, 0);
    expect(r.bars).toBe(2);
    expect(r.notes.map((n) => n.start)).toEqual([0, 36, 48, 84]);
    r = insertBars(r, 1);
    expect(r.bars).toBe(3);
    expect(r.notes.map((n) => n.start)).toEqual([0, 36, 96, 132]);
    r = pasteBars(r, 1, copyBars(r, 0, 1));
    expect(r.notes.map((n) => n.start)).toEqual([0, 36, 48, 84, 96, 132]);
    r = deleteBars(r, 0, 2);
    expect(r.bars).toBe(1);
    expect(r.notes.map((n) => n.start)).toEqual([0, 36]);
    expect(deleteBars(r, 0, 1)).toBe(r); // one bar stays
  });

  it('undo and redo', () => {
    const u = new UndoStack<number>();
    u.push(1);
    u.push(2);
    expect(u.undo(3)).toBe(2);
    expect(u.undo(2)).toBe(1);
    expect(u.undo(1)).toBeNull();
    expect(u.redo(1)).toBe(2);
    u.push(9);
    expect(u.canRedo).toBe(false);
  });

  it('writes techniques and ties as tab text, alphaTex, and plays them', async () => {
    let r = blank();
    const c = (tick: number, string: number) => ({ tick, string });
    r = enterFret(r, c(0, 3), 5, 6);
    r = toggleTech(r, c(0, 3), 'h');
    r = enterFret(r, c(6, 3), 7, 6);
    r = enterFret(r, c(12, 2), 8, 12);
    r = toggleTech(r, c(12, 2), 'b');
    r = enterFret(r, c(24, 2), 8, 12);
    r = toggleTie(r, c(24, 2));
    r = enterFret(r, c(36, 6), 0, 6);
    r = toggleTech(r, c(36, 6), 'pm');
    r = enterFret(r, c(42, 1), 12, 6);
    r = toggleTech(r, c(42, 1), '<>');
    const lines = riffLines(r);
    expect(lines[2]).toContain('5h7');
    expect(lines[1]).toContain('8b');
    const tex = riffToAlphaTex(r, { bpm: 100 });
    expect(tex).toContain('5.3{h}');
    expect(tex).toContain('8.2{b (0 4)}');
    expect(tex).toContain('-.2');
    expect(tex).toContain('0.6{pm}');
    expect(tex).toContain('12.1{nh}');
    const at = await import('@coderline/alphatab');
    const imp = new at.importer.AlphaTexImporter();
    imp.initFromString(tex, new at.Settings());
    const notes = imp.readScore().tracks[0].staves[0].bars[0].voices[0].beats.flatMap((b) => b.notes);
    expect(notes.some((n) => n.isHammerPullOrigin)).toBe(true);
    expect(notes.some((n) => n.bendPoints && n.bendPoints.length > 0)).toBe(true);
    expect(notes.some((n) => n.isTieDestination)).toBe(true);
    expect(notes.some((n) => n.isPalmMute)).toBe(true);
    expect(notes.some((n) => n.harmonicType !== 0)).toBe(true);
    // Played: the tie joins its note, the bend bends, the hammer-on lands softer.
    const play = playNotes(r);
    const bent = play.find((n) => n.tick === 12)!;
    expect(bent.dur).toBe(24);
    expect(bent.bend).toBe(200);
    expect(play.find((n) => n.tick === 6)!.vel).toBeLessThan(play.find((n) => n.tick === 0)!.vel);
    expect(play.find((n) => n.tick === 36)!.pm).toBe(true);
  });
});

describe('riff from a score track', () => {
  it('reads bars of a Guitar Pro track back into a riff lane, techniques and ties kept', async () => {
    const { scoreToRiff, riffTracks } = await import('./import');
    const at = await import('@coderline/alphatab');
    const settings = new at.Settings();
    const imp = new at.importer.AlphaTexImporter();
    imp.initFromString(
      '\\tempo 100 . \\track "Lead" \\staff {tabs} :4 r r r r | :8 5.3{h} 7.3 :4 8.2{b (0 4)} -.2 :8 0.6{pm} 12.1{nh} | r r r r . \\track "Kit" \\instrument percussion :4 36 38 36 38',
      settings,
    );
    // Through a Guitar Pro file, as the library keeps it.
    const score = at.importer.ScoreLoader.loadScoreFromBytes(new at.exporter.Gp7Exporter().export(imp.readScore(), settings), settings);
    expect(riffTracks(score).map((t) => t.name)).toEqual(['Lead']);
    const r = scoreToRiff(score, 0, 1, 2, 'Lead');
    expect(r).toMatchObject({ name: 'Lead', inst: 'guitar', cells: 4, den: 4, bars: 1 });
    expect(r.notes.map((n) => `${n.start}:${n.string}:${n.fret}${n.tech?.join('') ?? ''}${n.tie ? 't' : ''}`)).toEqual(['0:3:5h', '6:3:7', '12:2:8b', '24:2:8t', '36:6:0pm', '42:1:12<>']);
    expect(r.notes[2].bend).toBe(2);
  });
});
