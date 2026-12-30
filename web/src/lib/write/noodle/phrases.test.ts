import { describe, expect, it } from 'vitest';
import { featuresOf, FeatureStream, RATE } from './features';
import { type Idea, seeded, session } from './fixtures';
import { findIdeas, splitPhrases } from './phrases';

const strums = (id: string, bpm: number, chords: number[][], pat = [0, 1, 1.5, 2.5, 3, 3.5]): Idea => ({
  id, kind: 'strum', bpm, beats: chords.length * 4,
  notes: chords.flatMap((midi, bar) => pat.map((p, k) => ({ b: bar * 4 + p, d: (pat[k + 1] ?? 4) - p, midi, up: p % 1 !== 0 }))),
});
const G = [43, 47, 50, 55, 59, 67];
const D = [50, 57, 62, 66];
const Em = [40, 47, 52, 55, 59, 64];
const C = [48, 52, 55, 60, 64];
const Am = [45, 52, 57, 60, 64];
const song = strums('song', 100, [G, D, Em, C]);
const other = strums('other', 84, [C, Am, G, G], [0, 1, 2, 3]);
const riff: Idea = { id: 'riff', kind: 'riff', bpm: 96, beats: 8, notes: [40, 43, 45, 47, 50, 47, 45, 43, 40, 43, 45].map((m, i) => ({ b: i * 0.7, d: 0.7, midi: [m] })) };

describe('what was played, and played again', () => {
  const r = seeded(5);
  const { x, truth } = session(
    [{ idea: song }, { idea: riff, o: { jitter: 0.02 } }, { idea: song, o: { tempo: 1.1, jitter: 0.02 } }, { idea: other }, { idea: riff, o: { tempo: 0.93, jitter: 0.02 } }, { idea: song, o: { tempo: 0.95 } }],
    r,
  );
  const f = featuresOf(x);

  it('is cut at the pauses', () => {
    const { phrases } = splitPhrases(f);
    expect(phrases).toHaveLength(truth.length);
    phrases.forEach((p, i) => {
      expect(Math.abs(p.a - truth[i].a)).toBeLessThan(0.3);
      expect(p.b).toBeGreaterThan(p.last);
    });
  });
  it('goes together when it is the same, with what came back first', () => {
    const { ideas } = findIdeas(f);
    expect(ideas.map((i) => i.times)).toEqual([3, 2, 1]);
    expect(ideas[0].phrases.map((p) => truth.findIndex((t) => Math.abs(t.a - p.a) < 0.3))).toEqual([0, 2, 5]);
    expect(ideas[0].key).toBe('G');
    expect(Math.abs(ideas[0].bpm! - 100)).toBeLessThan(12);
  });
  it('is the same whatever pieces the sound comes in', () => {
    const s = new FeatureStream();
    for (let i = 0; i < x.length; i += 7777) s.push(x.subarray(i, i + 7777));
    const g = s.finish();
    expect(g.frames).toBe(f.frames);
    expect(g.rms).toEqual(f.rms);
    expect(g.chroma).toEqual(f.chroma);
  });
  it('counts the times round of a loop', () => {
    const one = session([{ idea: song, o: { times: 4, jitter: 0.015 } }], seeded(2));
    const { ideas } = findIdeas(featuresOf(one.x));
    expect(ideas).toHaveLength(1);
    expect(ideas[0].times).toBe(4);
    expect(Math.abs(ideas[0].phrases[0].period - 9.6)).toBeLessThan(0.3);
  });
  it('is nothing in silence, a hiss, or a few loose notes', () => {
    const hiss = Float32Array.from({ length: RATE * 20 }, ((q) => () => (q() - 0.5) * 0.004)(seeded(3)));
    expect(findIdeas(featuresOf(new Float32Array(RATE * 5)))).toEqual({ ideas: [], short: 0 });
    expect(findIdeas(featuresOf(hiss)).ideas).toEqual([]);
    const loose = session([{ idea: { ...riff, notes: riff.notes.slice(0, 2), beats: 2 } }], seeded(4));
    expect(findIdeas(featuresOf(loose.x))).toMatchObject({ ideas: [], short: 1 });
  });
});
