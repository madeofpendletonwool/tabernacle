// A small virtual list: rows of one height, in a list that scrolls with the
// page. Only the rows in (or near) view are in the DOM; the rest of the
// list is its height. Pure arithmetic, so it's tested; Library.svelte wires
// it to the window's scroll and size.

export interface Range {
  /** First row to render. */
  start: number;
  /** One past the last. */
  end: number;
}

/**
 * The rows to render for a viewport: `top` is how far the list's top is
 * above the viewport's top (scrollY − the list's offset; negative while
 * it's still below), `height` the viewport's height.
 */
export function visibleRange(top: number, height: number, rowHeight: number, total: number, overscan = 8): Range {
  if (total <= 0 || rowHeight <= 0) return { start: 0, end: 0 };
  const first = Math.floor(Math.max(0, top) / rowHeight);
  const last = Math.ceil(Math.max(0, top + height) / rowHeight);
  return { start: clamp(first - overscan, 0, total), end: clamp(last + overscan, 0, total) };
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** The pages (of `size` rows) a range needs, in order. */
export function pagesFor(r: Range, size: number): number[] {
  if (r.end <= r.start) return [];
  const out: number[] = [];
  for (let p = Math.floor(r.start / size); p * size < r.end; p++) out.push(p);
  return out;
}

/** The pages to fetch first: the one in the middle of the view, then outwards. */
export function byNearness(pages: number[], r: Range, size: number): number[] {
  const mid = (r.start + r.end) / 2 / size;
  return pages.slice().sort((a, b) => Math.abs(a + 0.5 - mid) - Math.abs(b + 0.5 - mid));
}

/** Where the window must scroll to put row `index` at the top (below `offset` px of sticky header). */
export function scrollTopFor(index: number, rowHeight: number, listTop: number, offset = 0): number {
  return Math.max(0, listTop + index * rowHeight - offset);
}

export interface Section {
  label: string;
  index: number;
}

/** The section a row is in (the last one starting at or before it). */
export function sectionAt(sections: Section[], index: number): Section | null {
  let lo = 0;
  let hi = sections.length - 1;
  let found: Section | null = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sections[mid].index <= index) {
      found = sections[mid];
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

/** The section under a finger at `y` on a scrubber `height` tall, its letters spread evenly. */
export function scrubSection(sections: Section[], y: number, height: number): Section | null {
  if (!sections.length || height <= 0) return null;
  const i = Math.floor((clamp(y, 0, height - 1) / height) * sections.length);
  return sections[clamp(i, 0, sections.length - 1)];
}

/** A list of rows, some not loaded yet, kept as pages. */
export class Pages<T> {
  private pages = new Map<number, T[]>();
  constructor(readonly size: number) {}

  get(index: number): T | undefined {
    return this.pages.get(Math.floor(index / this.size))?.[index % this.size];
  }

  has(page: number): boolean {
    return this.pages.has(page);
  }

  /**
   * Puts rows that start at `start` (any offset: a cursor page needn't
   * line up with the pages): whole pages are filled, partial ones merged.
   */
  put(start: number, rows: T[]) {
    for (let i = 0; i < rows.length; i++) {
      const at = start + i;
      const p = Math.floor(at / this.size);
      let page = this.pages.get(p);
      if (!page) {
        page = [];
        this.pages.set(p, page);
      }
      page[at % this.size] = rows[i];
    }
  }

  /** A page is complete when every row in it (up to `total`) is there. */
  complete(page: number, total: number): boolean {
    const rows = this.pages.get(page);
    if (!rows) return false;
    const n = Math.min(this.size, total - page * this.size);
    for (let i = 0; i < n; i++) if (rows[i] === undefined) return false;
    return true;
  }

  /** Changes a loaded row in place (a star toggled). */
  update(pred: (row: T) => boolean, f: (row: T) => T) {
    for (const page of this.pages.values()) for (let i = 0; i < page.length; i++) if (page[i] !== undefined && pred(page[i])) page[i] = f(page[i]);
  }

  clear() {
    this.pages.clear();
  }

  get loaded(): number {
    let n = 0;
    for (const p of this.pages.values()) for (const r of p) if (r !== undefined) n++;
    return n;
  }
}
