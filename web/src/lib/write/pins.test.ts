import { describe, expect, it } from 'vitest';
import { timeline } from './jam/plan';
import { barMover, lineOf, pinAt, spotOf, timesThrough, whereLabel } from './pins';
import type { DraftStructure, Section } from './types';

const sec = (id: string, bars: number, kind: Section['kind'] = 'verse'): Section => ({
  id, name: '', kind, chords: Array.from({ length: bars }, () => ['G', '', '', '']), lyrics: ['one two three', 'four five six'].map((text) => ({ text, chords: [] })), repeat: 1,
});
const song = (): DraftStructure => ({
  v: 2,
  sections: [sec('verse1', 4), sec('chorus', 4, 'chorus'), sec('bridge', 2, 'bridge')],
  arrangement: [{ id: 'i1', section: 'verse1' }, { id: 'i2', section: 'chorus' }, { id: 'i3', section: 'bridge' }, { id: 'i4', section: 'chorus' }],
});
const tlOf = (st: DraftStructure) => timeline(st, '4/4', 100);

describe('comments on bars', () => {
  it('move with their section', () => {
    const st = song();
    const pin = pinAt(st, tlOf(st), 12, 14)!;
    expect(pin).toMatchObject({ item: 'i4', section: 'chorus', bar: 2, to: 3, where: 'Chorus, 2nd time, bars 3–4' });
    st.arrangement!.unshift(st.arrangement!.pop()!);
    expect(spotOf(pin, tlOf(st))).toMatchObject({ from: 2, to: 4 });
    expect(whereLabel(pin, st, tlOf(st))).toBe('Chorus, bars 3–4');
  });
  it('stay within one time through', () => {
    const st = song();
    expect(pinAt(st, tlOf(st), 3, 9)).toMatchObject({ item: 'i1', bar: 3, to: 3 });
  });
  it('find the section again when that time through is deleted, and say where they were when it all is', () => {
    const st = song();
    const pin = pinAt(st, tlOf(st), 12, 14)!;
    st.arrangement = st.arrangement!.filter((x) => x.id !== 'i4');
    expect(spotOf(pin, tlOf(st))).toMatchObject({ from: 6, to: 8, instId: 'i2' });
    st.sections = st.sections.filter((s) => s.id !== 'chorus');
    st.arrangement = st.arrangement!.filter((x) => x.section !== 'chorus');
    expect(spotOf(pin, tlOf(st))).toBeNull();
    expect(whereLabel(pin, st, tlOf(st))).toBe('Chorus, 2nd time, bars 3–4');
  });
  it('fit when the section gets shorter', () => {
    const st = song();
    const pin = pinAt(st, tlOf(st), 6, 8)!;
    st.sections[1].chords.length = 1;
    expect(spotOf(pin, tlOf(st))).toMatchObject({ from: 4, to: 5 });
  });
  it('follow a line of words', () => {
    const st = song();
    const pin = pinAt(st, tlOf(st), 0, 4, { line: 1, text: 'four five six' })!;
    expect(pin.where).toBe('Verse, line 2');
    st.sections[0].lyrics.unshift({ text: 'new', chords: [] });
    expect(lineOf(pin, st)).toBe(2);
    st.sections[0].lyrics = [{ text: 'x', chords: [] }, { text: 'four five seven', chords: [] }];
    expect(lineOf(pin, st)).toBe(1);
    st.sections[0].lyrics = [{ text: 'x', chords: [] }];
    expect(lineOf(pin, st)).toBe(-1);
    expect(timesThrough(st).map((x) => x.name)).toEqual(['Verse', 'Chorus', 'Bridge', 'Chorus, 2nd time']);
  });
});

it('a playhead stays on its bar when something is put in before it', () => {
  const st = song();
  const was = tlOf(st);
  st.arrangement!.unshift({ id: 'new', section: 'bridge' });
  let to = barMover(was, tlOf(st));
  expect([to(-1), to(0), to(5), to(was.length)]).toEqual([-1, 2, 7, was.length + 2]);
  st.arrangement = st.arrangement!.filter((x) => x.id !== 'i2');
  to = barMover(was, tlOf(st));
  expect(to(5)).toBe(6); // the chorus is gone: the bridge
});
