import { describe, expect, it } from 'vitest';
import { parseKey } from './keys';
import { breakdown, energies, energyTarget, groupByTuning, keyCost, orderCost, rng, suggestOrder, type OrderItem } from './setorder';

const item = (key: string, bpm: number | null, capo = 0, tuning = ''): OrderItem => ({ key: parseKey(key), bpm, capo, tuning });

function randomSet(n: number, seed: number): OrderItem[] {
  const r = rng(seed);
  const keys = ['C', 'G', 'D', 'A', 'E', 'F', 'Bb', 'Am', 'Em', 'Dm', 'F#m', 'Eb'];
  return Array.from({ length: n }, () =>
    item(keys[Math.floor(r() * keys.length)], 70 + Math.round(r() * 100), Math.floor(r() * 4), r() < 0.2 ? 'DADGBE' : ''),
  );
}

describe('order cost', () => {
  it('ranks key changes', () => {
    const k = (n: string) => parseKey(n);
    expect(keyCost(k('G'), k('G'))).toBe(0);
    expect(keyCost(k('C'), k('Am'))).toBeLessThan(keyCost(k('C'), k('G')));
    expect(keyCost(k('C'), k('G'))).toBeLessThan(keyCost(k('C'), k('D')));
    expect(keyCost(k('C'), k('Eb'))).toBeLessThan(keyCost(k('C'), k('F#')));
  });

  it('wants a strong open, a dip and a big finish', () => {
    expect(energyTarget(0)).toBeGreaterThan(energyTarget(0.5));
    expect(energyTarget(1)).toBeGreaterThan(energyTarget(0));
    expect(energies([item('C', 80), item('C', 120), item('C', null), item('C', 100)])).toEqual([0, 1, 0.5, 0.5]);
  });

  it('counts what changes between songs', () => {
    const items = [item('G', 100, 0), item('G', 100, 2), item('C', 100, 2, 'DADGBE'), item('F#', 100, 0, 'DADGBE')];
    const b = breakdown(items, [0, 1, 2, 3]);
    expect(b.tuningChanges).toBe(1);
    expect(b.capoChanges).toBe(2);
    expect(b.capoFrets).toBe(4);
    expect(b.distantKeys).toBe(1);
    expect(b.total).toBeCloseTo(orderCost(items, [0, 1, 2, 3]));
  });
});

describe('suggestOrder', () => {
  it('groups tunings and capos when that is cheaper', () => {
    const items = [item('D', 100, 0, 'DADGBE'), item('G', 100), item('D', 100, 0, 'DADGBE'), item('G', 100), item('D', 100, 0, 'DADGBE')];
    const s = suggestOrder(items, { seed: 3 });
    expect(s.changed).toBe(true);
    expect(s.cost).toBeLessThan(s.inputCost);
    expect(s.after.tuningChanges).toBe(1);
    expect([...s.order].sort()).toEqual([0, 1, 2, 3, 4]);
  });

  it('reduces the cost of random sets and never makes them worse', () => {
    for (let seed = 1; seed <= 8; seed++) {
      const items = randomSet(30, seed);
      const s = suggestOrder(items, { seed });
      expect(s.cost).toBeLessThanOrEqual(s.inputCost);
      expect(s.cost).toBeLessThan(s.inputCost * 0.8);
      expect(orderCost(items, s.order)).toBeCloseTo(s.cost);
      expect(new Set(s.order).size).toBe(30);
    }
  });

  it('respects pins', () => {
    const items = randomSet(20, 42);
    const s = suggestOrder(items, { pinFirst: true, pinLast: true, pinned: [7, 12], seed: 5 });
    expect(s.order[0]).toBe(0);
    expect(s.order[19]).toBe(19);
    expect(s.order[7]).toBe(7);
    expect(s.order[12]).toBe(12);
    expect(s.cost).toBeLessThanOrEqual(s.inputCost);
  });

  it('is deterministic for a seed', () => {
    const items = randomSet(25, 9);
    const a = suggestOrder(items, { seed: 11, budgetMs: 10_000 });
    const b = suggestOrder(items, { seed: 11, budgetMs: 10_000 });
    expect(a.order).toEqual(b.order);
    expect(a.iterations).toBe(b.iterations);
  });

  it('stays within its time budget', () => {
    const items = randomSet(30, 77);
    const s = suggestOrder(items, { seed: 1 });
    expect(s.ms).toBeLessThan(120);
    // A clock that jumps: stops early, still returns a valid order.
    let t = 0;
    const slow = suggestOrder(items, { seed: 1, iterations: 1e9, budgetMs: 50, now: () => (t += 1) });
    expect(slow.iterations).toBeLessThan(1e5);
    expect(new Set(slow.order).size).toBe(30);
  });

  it('leaves tiny or fully pinned sets alone', () => {
    expect(suggestOrder([]).order).toEqual([]);
    expect(suggestOrder([item('C', 90)]).changed).toBe(false);
    expect(suggestOrder([item('C', 90), item('F#', 90)], { pinFirst: true }).order).toEqual([0, 1]);
  });
});

describe('groupByTuning', () => {
  it('puts standard first, keeps order within a tuning and keeps pins', () => {
    const items = [item('D', 1, 0, 'DADGBE'), item('G', 1), item('C', 1, 0, 'Eb Ab Db Gb Bb Eb'), item('A', 1), item('D', 1, 0, 'DADGBE')];
    expect(groupByTuning(items)).toEqual([1, 3, 0, 4, 2]);
    expect(groupByTuning(items, { pinFirst: true })).toEqual([0, 4, 1, 3, 2]);
  });
});
