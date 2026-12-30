import { describe, expect, it } from 'vitest';
import {
  anchorScroll,
  chooseColumns,
  defaultFontSize,
  DESKTOP_BAR,
  FIT_MAX,
  FIT_MIN,
  fitFontSize,
  isSideways,
  MORE_SECTIONS,
  moreSections,
  PHONE_BAR,
  pickAnchor,
  scrollChrome,
  swipeIntent,
  type HideState,
} from './phone';

describe('fitFontSize', () => {
  it('scales so the widest line just fits', () => {
    // 600 px wide at 20 px; 300 px of room: about 10 px (under the minimum).
    expect(fitFontSize({ widths: [600, 200], available: 300, current: 20 })).toEqual({ size: FIT_MIN, fits: false });
    // 300 px wide at 17 px; 360 px of room: 17 × 360 × 0.98 / 300 = 19.99 → 19.5.
    expect(fitFontSize({ widths: [300, 120], available: 360, current: 17 })).toEqual({ size: 19.5, fits: true });
  });

  it('never goes above the maximum, nor below the minimum', () => {
    expect(fitFontSize({ widths: [100], available: 900, current: 17 }).size).toBe(FIT_MAX);
    expect(fitFontSize({ widths: [100], available: 900, current: 17, max: 22 }).size).toBe(22);
    expect(fitFontSize({ widths: [5000], available: 300, current: 17, min: 15 })).toEqual({ size: 15, fits: false });
  });

  it('is the same whichever size it was measured at', () => {
    const a = fitFontSize({ widths: [400], available: 330, current: 16 });
    const b = fitFontSize({ widths: [500], available: 330, current: 20 });
    expect(a).toEqual(b);
  });

  it('copes with nothing to measure', () => {
    expect(fitFontSize({ widths: [], available: 300, current: 17 })).toEqual({ size: FIT_MAX, fits: true });
    expect(fitFontSize({ widths: [0, NaN], available: 300, current: 17 }).size).toBe(FIT_MAX);
    expect(fitFontSize({ widths: [200], available: 0, current: 17 }).size).toBe(17);
  });
});

describe('defaultFontSize', () => {
  it('is 17 px at the standard text size', () => {
    expect(defaultFontSize(1)).toBe(17);
  });
  it('follows a larger or smaller system text size, within limits', () => {
    expect(defaultFontSize(1.25)).toBe(21);
    expect(defaultFontSize(0.85)).toBe(14);
    expect(defaultFontSize(3)).toBe(27); // capped at 1.6×
    expect(defaultFontSize(NaN)).toBe(17);
  });
});

describe('chooseColumns', () => {
  const land = { viewW: 1180, viewH: 820, contentW: 940, widest: 380, bodyH: 1000, roomH: 640 };
  it('uses two columns in landscape when the song then fits on screen', () => {
    expect(chooseColumns({ pref: 'auto', ...land })).toBe(2);
  });
  it('stays in one column when it would mean scrolling up and down', () => {
    expect(chooseColumns({ pref: 'auto', ...land, bodyH: 3000 })).toBe(1);
  });
  it('stays in one column when a line would have to wrap, or in portrait', () => {
    expect(chooseColumns({ pref: 'auto', ...land, widest: 500 })).toBe(1);
    expect(chooseColumns({ pref: 'auto', ...land, viewW: 820, viewH: 1180 })).toBe(1);
  });
  it('honours a choice, given the room', () => {
    expect(chooseColumns({ pref: '2', ...land, bodyH: 3000, widest: 900 })).toBe(2);
    expect(chooseColumns({ pref: '1', ...land })).toBe(1);
    // A phone in portrait has no room for two.
    expect(chooseColumns({ pref: '2', viewW: 390, viewH: 844, contentW: 366, widest: 100, bodyH: 100, roomH: 700 })).toBe(1);
  });
});

describe('reader control layout', () => {
  it('puts five things on the phone bar, More last', () => {
    expect(PHONE_BAR).toHaveLength(5);
    expect(PHONE_BAR[PHONE_BAR.length - 1]).toBe('more');
  });
  it('has every control somewhere on each layout', () => {
    const all = new Set(MORE_SECTIONS.flatMap((s) => s.items));
    for (const layout of ['phone', 'desktop'] as const) {
      const bar: string[] = layout === 'phone' ? ['scroll', 'transpose', 'capo', 'accidentals', 'view', 'instrument'] : [...DESKTOP_BAR];
      const reachable = new Set([...bar, ...moreSections(layout).flatMap((s) => s.items)]);
      for (const c of all) expect(reachable.has(c), `${c} on ${layout}`).toBe(true);
    }
  });
  it('leaves Key & capo out of More where the bar has it', () => {
    expect(moreSections('phone').map((s) => s.id)).not.toContain('key');
    expect(moreSections('desktop').map((s) => s.id)).toContain('key');
    expect(moreSections('desktop').find((s) => s.id === 'key')!.items).toEqual(['accidentals']);
  });
  it('lists each control once in More', () => {
    for (const layout of ['phone', 'desktop'] as const) {
      const items = moreSections(layout).flatMap((s) => s.items);
      expect(new Set(items).size).toBe(items.length);
    }
  });
});

describe('scrollChrome', () => {
  // Starting 100 px down the page, header showing.
  const run = (ys: number[], s: HideState = { hidden: false, y: 100, run: 0 }) => ys.reduce(scrollChrome, s);
  it('hides after scrolling down a little, past the top', () => {
    expect(run([110]).hidden).toBe(false);
    expect(run([110, 140]).hidden).toBe(true);
  });
  it('comes back on a small scroll up', () => {
    const down = run([300]);
    expect(down.hidden).toBe(true);
    expect(run([295], down).hidden).toBe(true); // a jiggle
    expect(run([295, 280], down).hidden).toBe(false);
  });
  it('is always there near the top', () => {
    expect(run([400]).hidden).toBe(true);
    expect(run([400, 40]).hidden).toBe(false);
  });
  it('restarts the count when the direction changes', () => {
    const s = run([200], { hidden: false, y: 200, run: 0 }); // standing at 200
    expect(run([220], s).hidden).toBe(false); // 20 down
    expect(run([220, 210, 235], s).hidden).toBe(false); // 20 down, 10 up, then 25 down: not 45
    expect(run([220, 210, 240], s).hidden).toBe(true);
  });
});

describe('swipeIntent', () => {
  const w = 390;
  it('reads a quick sideways swipe', () => {
    expect(swipeIntent({ dx: -120, dy: 10, dt: 250, width: w })).toBe('next');
    expect(swipeIntent({ dx: 120, dy: -20, dt: 250, width: w })).toBe('prev');
  });
  it('ignores short, slow or steep ones', () => {
    expect(swipeIntent({ dx: -60, dy: 0, dt: 200, width: w })).toBeNull();
    expect(swipeIntent({ dx: -150, dy: 0, dt: 900, width: w })).toBeNull();
    expect(swipeIntent({ dx: -150, dy: 100, dt: 300, width: w })).toBeNull();
    expect(swipeIntent({ dx: -150, dy: 0, dt: 0, width: w })).toBeNull();
  });
  it('needs a longer swipe on a wider screen', () => {
    expect(swipeIntent({ dx: -100, dy: 0, dt: 300, width: 390 })).toBe('next');
    expect(swipeIntent({ dx: -100, dy: 0, dt: 300, width: 800 })).toBeNull();
  });
  it('tells sideways drags from scrolling early', () => {
    expect(isSideways(30, 5)).toBe(true);
    expect(isSideways(30, 20)).toBe(false);
    expect(isSideways(10, 0)).toBe(false);
  });
});

describe('scroll anchoring', () => {
  it('holds on to the first line not hidden under the header', () => {
    // Lines at 0–20, 20–40, 40–60; the reading area starts at 30.
    expect(pickAnchor([0, 20, 40], [20, 40, 60], 30)).toBe(1);
    expect(pickAnchor([0, 20], [20, 40], 100)).toBe(-1);
  });
  it('scrolls back so the line is where it was', () => {
    // The line was 120 px from the top; after rotating it's at 400 px.
    expect(anchorScroll(1000, 400, 120, 5000)).toBe(1280);
    // Never past either end.
    expect(anchorScroll(10, -200, 120, 5000)).toBe(0);
    expect(anchorScroll(4900, 900, 0, 5000)).toBe(5000);
  });
});
