import { describe, expect, it } from 'vitest';
import { byNearness, Pages, pagesFor, scrollTopFor, scrubSection, sectionAt, visibleRange } from './virtual';

describe('visibleRange', () => {
  it('is the rows in view plus some either side', () => {
    expect(visibleRange(0, 800, 50, 100_000, 5)).toEqual({ start: 0, end: 21 });
    expect(visibleRange(50_000, 800, 50, 100_000, 5)).toEqual({ start: 995, end: 1021 });
  });

  it('is clamped to the list', () => {
    expect(visibleRange(-300, 800, 50, 3, 5)).toEqual({ start: 0, end: 3 });
    expect(visibleRange(10_000_000, 800, 50, 100, 5)).toEqual({ start: 100, end: 100 });
    expect(visibleRange(0, 800, 50, 0)).toEqual({ start: 0, end: 0 });
  });

  it('starts counting once the list reaches the top of the view', () => {
    // The list is still 200px below the top: rows 0..(600/50) are in view.
    expect(visibleRange(-200, 800, 50, 1000, 0)).toEqual({ start: 0, end: 12 });
  });
});

describe('pages', () => {
  it('are the pages a range touches, nearest first', () => {
    expect(pagesFor({ start: 95, end: 310 }, 100)).toEqual([0, 1, 2, 3]);
    expect(pagesFor({ start: 0, end: 0 }, 100)).toEqual([]);
    expect(byNearness([0, 1, 2, 3], { start: 95, end: 310 }, 100)).toEqual([2, 1, 3, 0]);
  });

  it('keeps rows put at any offset, and knows when a page is complete', () => {
    const p = new Pages<number>(10);
    p.put(5, [5, 6, 7, 8, 9, 10, 11]);
    expect(p.get(7)).toBe(7);
    expect(p.get(11)).toBe(11);
    expect(p.get(4)).toBeUndefined();
    expect(p.complete(0, 100)).toBe(false);
    p.put(0, [0, 1, 2, 3, 4]);
    expect(p.complete(0, 100)).toBe(true);
    // The last page is complete at the total.
    p.put(20, [20, 21]);
    expect(p.complete(2, 22)).toBe(true);
    expect(p.loaded).toBe(14);
    p.update((r) => r === 21, () => 99);
    expect(p.get(21)).toBe(99);
    p.clear();
    expect(p.loaded).toBe(0);
  });
});

describe('jumping', () => {
  const sections = [
    { label: 'A', index: 0 },
    { label: 'B', index: 120 },
    { label: 'C', index: 400 },
    { label: '#', index: 990 },
  ];

  it('finds the section a row is in', () => {
    expect(sectionAt(sections, 0)?.label).toBe('A');
    expect(sectionAt(sections, 119)?.label).toBe('A');
    expect(sectionAt(sections, 120)?.label).toBe('B');
    expect(sectionAt(sections, 5000)?.label).toBe('#');
    expect(sectionAt([], 3)).toBeNull();
  });

  it('maps a finger on the scrubber to a letter', () => {
    expect(scrubSection(sections, 0, 400)?.label).toBe('A');
    expect(scrubSection(sections, 150, 400)?.label).toBe('B');
    expect(scrubSection(sections, 399, 400)?.label).toBe('#');
    expect(scrubSection(sections, 9000, 400)?.label).toBe('#');
    expect(scrubSection(sections, -5, 400)?.label).toBe('A');
  });

  it('scrolls a row to just under the sticky header', () => {
    expect(scrollTopFor(120, 50, 300, 100)).toBe(6200);
    expect(scrollTopFor(0, 50, 30, 100)).toBe(0);
  });
});
