import { describe, expect, it } from 'vitest';
import { rekey } from './lyrics';

describe('keys for lines of words', () => {
  let next = 100;
  const go = (was: string[], now: string[], ours = false) => rekey(was, was.map((_, i) => i), now, ours, () => next++);

  it('a line keeps its key wherever others move it', () => {
    expect(go(['a', 'b', 'c'], ['new', 'a', 'b', 'c']).slice(1)).toEqual([0, 1, 2]);
    expect(go(['a', 'b', 'c'], ['a', 'c'])).toEqual([0, 2]);
    expect(go(['a', 'b', 'c'], ['x', 'b', 'c', 'd']).slice(1, 3)).toEqual([1, 2]);
  });
  it('a reworded line keeps its place’s', () => expect(go(['a', 'b', 'c'], ['a', 'B', 'c'])).toEqual([0, 1, 2]));
  it('one’s own edits go by position', () => expect(go(['a', 'b'], ['x', 'a', 'b'], true).slice(0, 2)).toEqual([0, 1]));
  it('one key a line, and never the same twice', () => {
    for (let n = 0; n < 500; n++) {
      const some = () => Array.from({ length: Math.floor(Math.random() * 7) }, () => 'abc'[Math.floor(Math.random() * 3)]);
      const [a, b] = [some(), some()];
      const k = go(a, b);
      expect(k).toHaveLength(b.length);
      expect(new Set(k).size).toBe(b.length);
    }
  });
});
