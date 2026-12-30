import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tempoMapOf, timeline } from '../jam/plan';
import type { DraftStructure, Track } from '../types';
import { keyId, keyName, type Pedal, PEDALS, pedalOf, PedalTimer, teach, teachable, TWICE } from './pedals';
import { layTakes, placeOf } from './place';
import { marked, nextPart, nextStretch, partsOf, press, stretches } from './tracking';

const track = (id: string, p: Partial<Track> = {}): Track => ({ id, name: id, kind: 'other', vol: 1, pan: 0, regions: [], ...p });
const sec = (id: string, kind: 'verse' | 'chorus') => ({ id, name: '', kind, repeat: 1, chords: [['G', '', '', ''], ['C', '', '', '']], lyrics: [] });
const song = (tracks: Track[]): DraftStructure => ({
  v: 2,
  sections: [sec('v', 'verse'), sec('c', 'chorus')],
  arrangement: [{ id: 'i1', section: 'v' }, { id: 'i2', section: 'c' }, { id: 'i3', section: 'v' }],
  tracks,
});
const at = (st: DraftStructure) => {
  const tl = timeline(st, '4/4', 120);
  return placeOf(tl, tempoMapOf(tl));
};

describe('what to record next', () => {
  const st = song([track('gtr'), track('bass', { unused: true }), track('vox'), track('keys')]);
  const p = at(st);
  const all = stretches(st, p);

  it('goes by song or by section', () => {
    expect(all.map((s) => [s.label, s.from, s.to])).toEqual([['Whole song', 0, 6], ['Verse (1 of 2)', 0, 2], ['Chorus', 2, 4], ['Verse (2 of 2)', 4, 6]]);
  });
  it('is the next part with nothing on it, round from this one', () => {
    const x = structuredClone(st);
    layTakes(x, p, 'gtr', 0, 12, [{ take: 'takeaaaa', at: 0 }], 0);
    const parts = partsOf(x, p, all[0], ['vox@']);
    expect(parts.map((k) => k.state)).toEqual(['has', 'unused', 'skipped', 'needs']);
    expect(nextPart(parts, 'gtr')!.id).toBe('keys');
    expect(nextPart(parts, 'keys')!.id).toBe('keys');
    expect(nextPart(partsOf(x, p, all[0], ['vox@', 'keys@', 'gtr@i1']), 'gtr')).toBeNull();
    expect(nextPart(partsOf(st, p, all[0], []), null)!.id).toBe('gtr');
  });
  it('by section, moves on when every part has it', () => {
    const x = structuredClone(st);
    for (const t of ['gtr', 'vox', 'keys']) layTakes(x, p, t, 0, 4, [{ take: 'takeaaaa', at: 0 }], 0);
    layTakes(x, p, 'gtr', 4, 8, [{ take: 'takebbbb', at: 0 }], 0);
    // (Something recorded elsewhere: the bass is still not needed.)
    expect(partsOf(x, p, all[1], []).map((k) => k.state)).toEqual(['has', 'unused', 'has', 'has']);
    expect(partsOf(x, p, all[2], []).map((k) => k.state)).toEqual(['has', 'unused', 'needs', 'needs']);
    expect(nextStretch(x, p, all, all[1], [])!.item).toBe('i2');
    expect(nextStretch(x, p, all, all[2], [])!.item).toBe('i3');
    expect(nextStretch(x, p, all, all[0], [])).toBeNull();
  });
  it('a mark means the pass just finished, or the one well under way', () => {
    expect(marked(0, 1, 8)).toBe(0);
    expect(marked(1, 1.5, 8)).toBe(0);
    expect(marked(1, 3, 8)).toBe(1);
    expect(marked(2, 3.9, 60)).toBe(1);
  });
});

describe('pedals', () => {
  const k = (key: string, code = key, shiftKey = false) => ({ key, code, shiftKey });
  it('a page turner works as it is', () => {
    for (const x of ['PageDown', 'ArrowRight', 'ArrowDown', 'Enter']) expect(pedalOf(k(x), PEDALS)).toBe('go');
    for (const x of ['PageUp', 'ArrowLeft', 'ArrowUp', 'Backspace']) expect(pedalOf(k(x), PEDALS)).toBe('again');
    expect(pedalOf(k(' ', 'Space'), PEDALS)).toBe('go');
    expect(pedalOf(k('b', 'KeyB'), PEDALS)).toBeNull();
  });
  it('any other key can be taught, and does one thing', () => {
    let m = teach(PEDALS, 'go', k('b', 'KeyB'));
    m = teach(m, 'again', k('ArrowRight'));
    expect(pedalOf(k('b', 'KeyB'), m)).toBe('go');
    expect(pedalOf(k('ArrowRight'), m)).toBe('again');
    m = teach(m, 'again', k('b', 'KeyB'));
    expect(m).toMatchObject({ go: null, again: 'KeyB' });
    expect(keyName(m.again, 'again')).toBe('B');
    expect(keyName('Shift+PageDown', 'go')).toBe('Shift Page Down');
    expect(keyId(k('F13'))).toBe('F13');
    expect(teachable(k('Escape'))).toBe(false);
  });
  it('one pedal does everything', () => {
    const one = { ...PEDALS, count: 1 as const };
    expect(pedalOf(k('ArrowLeft'), one)).toBe('go');
    expect(pedalOf(k('PageDown'), one)).toBe('go');
  });

  let t = 0;
  let did: Pedal[] = [];
  beforeEach(() => {
    vi.useFakeTimers();
    t = 0;
    did = [];
  });
  afterEach(() => void vi.useRealTimers());
  const go = (ms: number) => {
    t += ms;
    vi.advanceTimersByTime(ms);
  };
  it('pressed twice is "again" with one pedal; a bounce is nothing', () => {
    const p = new PedalTimer((x) => did.push(x), () => t);
    p.press('go', true);
    go(200);
    p.press('go', true);
    expect(did).toEqual(['again']);
    go(1000);
    p.press('go', true);
    expect(did).toEqual(['again']);
    go(TWICE);
    expect(did).toEqual(['again', 'go']);
    // Stopping doesn't wait.
    p.press('go', false);
    go(20);
    p.press('go', false);
    expect(did).toEqual(['again', 'go', 'go']);
  });
  it('gets through a part with two keys, and with one', () => {
    expect((['ready', 'recording', 'review'] as const).map((s) => press(s, 'go'))).toEqual(['record', 'stop', 'keep']);
    expect((['ready', 'recording', 'review'] as const).map((s) => press(s, 'again'))).toEqual(['skip', 'mark', 'redo']);
    expect(press('counting', 'go')).toBe('cancel');
    expect(press('saving', 'go')).toBeNull();
    expect(press('done', 'go', true)).toBe('on');
  });
});
