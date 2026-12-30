import { describe, expect, it, vi } from 'vitest';
import { audioHolder, claimAudio, releaseAudio } from './exclusive';

describe('claimAudio', () => {
  it('pauses the previous holder, once', () => {
    const a = Symbol('a'), b = Symbol('b');
    const pa = vi.fn(), pb = vi.fn();
    claimAudio(a, pa);
    claimAudio(a, pa); // the same one again: nothing to pause
    expect(pa).not.toHaveBeenCalled();
    claimAudio(b, pb);
    expect(pa).toHaveBeenCalledTimes(1);
    expect(audioHolder()).toBe(b);
    // a pausing in response doesn't take it back from b
    releaseAudio(a);
    expect(audioHolder()).toBe(b);
    const release = claimAudio(a, pa);
    expect(pb).toHaveBeenCalledTimes(1);
    release();
    expect(audioHolder()).toBeNull();
  });
  it('survives a pause that throws', () => {
    const a = Symbol('a'), b = Symbol('b');
    claimAudio(a, () => {
      throw new Error('gone');
    });
    expect(() => claimAudio(b, () => {})).not.toThrow();
    expect(audioHolder()).toBe(b);
  });
});
