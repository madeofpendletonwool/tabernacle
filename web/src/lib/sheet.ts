// Page layout for PDF export: turns parsed song blocks into "units" (pieces
// that must stay together: a chord line with its lyric, a tab staff group, a
// section label with what follows) and paginates them into columns.
//
// Text measuring is injected so the same code runs against jsPDF's font
// metrics in the browser and a fake measure in tests.

import { layoutTokens, pairToGroups, type Block, type Cell, type Token } from './tabparse';

export type Font = 'sans' | 'sansBold' | 'mono' | 'monoBold';
export type Role = 'chord' | 'lyric' | 'extra' | 'section' | 'tab' | 'text' | 'heading';
export type Measure = (text: string, font: Font, size: number) => number;

export interface Run {
  x: number;
  text: string;
  font: Font;
  role: Role;
}

export interface Row {
  /** Offset of the row's top from the unit's top. */
  dy: number;
  size: number;
  height: number;
  runs: Run[];
}

export type UnitKind = 'section' | 'pair' | 'chords' | 'text' | 'tab' | 'space' | 'block';

export interface Unit {
  kind: UnitKind;
  rows: Row[];
  height: number;
  /** Don't end a column right after this unit (section labels). */
  keepWithNext?: boolean;
  /** Free-form payload for units the renderer draws itself (e.g. diagram rows). */
  data?: unknown;
}

export interface SheetOptions {
  /** Column width in points. */
  width: number;
  /** Body font size in points. */
  size: number;
  /** Proportional, wrapping chord-over-lyric layout (false: exact monospace). */
  wrap: boolean;
  rename: (name: string) => string;
  /** Turn a chord name into what's printed (e.g. F#m → F♯m). Must keep its length. */
  label?: (name: string) => string;
  measure: Measure;
}

const LINE = 1.32; // lyric/text line height, in font sizes
const CHORD_SCALE = 0.92; // chord labels are a touch smaller than lyrics
const TAB_MIN_SCALE = 0.5; // tabs shrink to fit, but never below half size

function row(dy: number, size: number, height: number, runs: Run[]): Row {
  return { dy, size, height, runs };
}

/** Lay out a whole song body. */
export function buildUnits(blocks: Block[], o: SheetOptions): Unit[] {
  const units: Unit[] = [];
  for (const b of blocks) {
    switch (b.kind) {
      case 'section':
        units.push(sectionUnit(b.label, o));
        break;
      case 'blank':
        units.push({ kind: 'space', rows: [], height: o.size * 0.6 });
        break;
      case 'text':
        units.push(...textUnits(b.text, o));
        break;
      case 'chords':
        units.push(...chordLineUnits(b.tokens, o));
        break;
      case 'pair': {
        const lines = o.wrap ? pairProportional(b.tokens, b.lyric, o) : pairMono(b.tokens, b.lyric, o);
        // A wrapped line stays with its continuation, so a lyric is never split across columns.
        lines.slice(0, -1).forEach((u) => (u.keepWithNext = true));
        units.push(...lines);
        break;
      }
      case 'tab':
        units.push(tabUnit(b, o));
        break;
      case 'chart':
        units.push(...chartUnits(b, o));
        break;
    }
  }
  return units;
}

export function sectionUnit(label: string, o: Pick<SheetOptions, 'size'>): Unit {
  const size = o.size * 0.78;
  const top = o.size * 0.55;
  return {
    kind: 'section',
    keepWithNext: true,
    rows: [row(top, size, size * 1.5, [{ x: 0, text: label.toUpperCase(), font: 'sansBold', role: 'section' }])],
    height: top + size * 1.5,
  };
}

/** Word-wrap a string to a width. */
export function wrapWords(text: string, fits: (s: string) => boolean): string[] {
  const words = text.split(/(\s+)/).filter((w) => w !== '');
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const next = cur + w;
    if (cur.trim() !== '' && !/^\s+$/.test(w) && !fits(next.trimEnd())) {
      lines.push(cur.trimEnd());
      cur = w;
    } else {
      cur = next;
    }
  }
  if (cur.trim() !== '' || lines.length === 0) lines.push(cur.trimEnd());
  return lines;
}

function textUnits(text: string, o: SheetOptions): Unit[] {
  const font: Font = o.wrap ? 'sans' : 'mono';
  const h = o.size * LINE;
  const lines = wrapWords(text, (s) => o.measure(s, font, o.size) <= o.width);
  return lines.map((l) => ({ kind: 'text', rows: [row(0, o.size, h, [{ x: 0, text: l, font, role: 'text' }])], height: h }));
}

const charWidth = (o: SheetOptions, size: number) => o.measure('M', 'mono', size);

/** Runs for one monospace chord line (tokens already laid out). */
function monoChordRuns(tokens: Token[], charW: number, o: SheetOptions): Run[] {
  return tokens.map((t) => ({
    x: t.col * charW,
    text: t.chord ? (o.label ? o.label(t.text) : t.text) : t.text,
    font: t.chord ? 'monoBold' : 'mono',
    role: t.chord ? 'chord' : 'extra',
  }));
}

function chordLineUnits(tokens: Token[], o: SheetOptions): Unit[] {
  const size = o.size;
  const charW = charWidth(o, size);
  const maxChars = Math.max(8, Math.floor(o.width / charW));
  const laid = layoutTokens(tokens, o.rename);
  // Break between tokens when the line is too long.
  const lines: Token[][] = [];
  let cur: Token[] = [];
  let offset = 0;
  for (const t of laid) {
    if (cur.length && t.col - offset + t.text.length > maxChars) {
      lines.push(cur);
      cur = [];
      offset = t.col;
    }
    cur.push({ ...t, col: t.col - offset });
  }
  if (cur.length) lines.push(cur);
  const h = size * LINE;
  return lines.map((l) => ({ kind: 'chords', rows: [row(0, size, h, monoChordRuns(l, charW, o))], height: h }));
}

/**
 * Chords-only chart: each source line is a group of chords (plus "×2" when
 * repeated); groups flow along a line with a wider gap between them and wrap
 * as a whole when they fit, else between chords.
 */
export function chartUnits(b: Extract<Block, { kind: 'chart' }>, o: SheetOptions): Unit[] {
  const size = o.size * 1.05;
  const chordGap = size * 0.9;
  const groupGap = size * 1.8;
  type Piece = { text: string; font: Font; role: Role; w: number };
  const groups: Piece[][] = b.rows.map((r) => {
    const pieces: Piece[] = r.tokens.map((t) => {
      const text = t.chord ? (o.label ? o.label(o.rename(t.text)) : o.rename(t.text)) : t.text;
      const font: Font = t.chord ? 'sansBold' : 'sans';
      return { text, font, role: t.chord ? 'chord' : 'extra', w: o.measure(text, font, size) };
    });
    if (r.repeat > 1) {
      const text = `×${r.repeat}`;
      pieces.push({ text, font: 'sansBold', role: 'extra', w: o.measure(text, 'sansBold', size) });
    }
    return pieces;
  });
  const lines: Run[][] = [];
  let cur: Run[] = [];
  let x = 0;
  const groupWidth = (g: Piece[]) => g.reduce((w, p, i) => w + p.w + (i ? chordGap : 0), 0);
  for (const g of groups) {
    const gw = groupWidth(g);
    if (cur.length && x + groupGap + gw > o.width) {
      lines.push(cur);
      cur = [];
      x = 0;
    }
    g.forEach((p, i) => {
      let at = cur.length ? x + (i ? chordGap : groupGap) : 0;
      if (cur.length && at + p.w > o.width) {
        lines.push(cur);
        cur = [];
        at = 0;
      }
      cur.push({ x: at, text: p.text, font: p.font, role: p.role });
      x = at + p.w;
    });
  }
  if (cur.length) lines.push(cur);
  const h = size * 1.6;
  return lines.map((l) => ({ kind: 'chords', rows: [row(0, size, h, l)], height: h }));
}

/** Exact monospace chord-over-lyric, wrapped at a word boundary only when too wide. */
function pairMono(tokens: Token[], lyric: string, o: SheetOptions): Unit[] {
  const size = o.size;
  const charW = charWidth(o, size);
  const maxChars = Math.max(10, Math.floor(o.width / charW));
  let laid = layoutTokens(tokens, o.rename);
  let rest = lyric;
  const units: Unit[] = [];
  const chordH = size * 1.15;
  const lyricH = size * LINE;
  for (let guard = 0; guard < 200; guard++) {
    const lineLen = Math.max(rest.length, ...laid.map((t) => t.col + t.text.length));
    let cut = lineLen;
    if (lineLen > maxChars) {
      cut = findMonoBreak(laid, rest, maxChars);
    }
    const here = laid.filter((t) => t.col < cut);
    const runs: Run[][] = [];
    if (here.length) runs.push(monoChordRuns(here, charW, o));
    const text = rest.slice(0, cut).trimEnd();
    const rows: Row[] = [];
    let dy = 0;
    if (here.length) {
      rows.push(row(dy, size, chordH, runs[0]));
      dy += chordH;
    }
    if (text !== '') {
      rows.push(row(dy, size, lyricH, [{ x: 0, text, font: 'mono', role: 'lyric' }]));
      dy += lyricH;
    }
    if (rows.length) units.push({ kind: 'pair', rows, height: dy + size * 0.2 });
    if (cut >= lineLen) break;
    // Carry on with the rest, dropping the spaces we broke at.
    const remaining = rest.slice(cut);
    const lead = remaining.length - remaining.trimStart().length;
    const shift = cut + lead;
    rest = remaining.slice(lead);
    laid = laid.filter((t) => t.col >= cut).map((t) => ({ ...t, col: Math.max(0, t.col - shift) }));
    laid = layoutTokens(laid, (n) => n);
  }
  return units;
}

/** Column to break a monospace pair at: a space in the lyric that no chord straddles. */
export function findMonoBreak(tokens: Token[], lyric: string, maxChars: number): number {
  const straddles = (c: number) => tokens.some((t) => t.col < c && c < t.col + t.text.length);
  for (let c = maxChars; c > maxChars / 2; c--) {
    const atSpace = c >= lyric.length || lyric[c] === ' ' || lyric[c - 1] === ' ';
    if (atSpace && !straddles(c)) return c;
  }
  for (let c = maxChars; c > 0; c--) if (!straddles(c)) return c;
  return maxChars;
}

/**
 * Proportional chord-over-lyric: the same word groups as the on-screen
 * wrapping layout, measured with real font metrics, wrapped between words.
 */
function pairProportional(tokens: Token[], lyric: string, o: SheetOptions): Unit[] {
  const size = o.size;
  const cs = size * CHORD_SCALE;
  const pad = size * 0.4;
  const groups = pairToGroups(tokens, lyric, o.rename);
  type Placed = { x: number; chord: string | null; extra: string | null; text: string };
  const lines: Placed[][] = [];
  let line: Placed[] = [];
  let x = 0;
  // Where the last label on this line ends: the next one never starts before it.
  let labelEnd = 0;

  /** Place a group's cells from x; returns them, the new x and label end, and how far right anything reaches. */
  const place = (g: ReturnType<typeof measureGroup>, x0: number, end0: number, lineStart: boolean) => {
    let cx = x0;
    let le = end0;
    let reach = x0;
    const out: Placed[] = [];
    g.forEach((c, i) => {
      let text = c.text;
      let tw = c.textW;
      if (lineStart && i === 0 && /^\s/.test(text)) {
        text = text.trimStart();
        tw = o.measure(text, 'sans', size);
      }
      if (c.labelW) {
        cx = Math.max(cx, le); // a squeezed-in label pushes its text right
        le = cx + c.labelW;
      }
      out.push({ x: cx, chord: c.chord, extra: c.extra, text });
      const w = c.labelW && !c.hang ? Math.max(c.labelW, tw + c.tailW) : tw;
      // The spare room of a reserving cell goes before its tail (the start of the next chord's word).
      if (c.tail) out.push({ x: cx + w - c.tailW, chord: null, extra: null, text: c.tail });
      cx += w;
      const inkEnd = c.tail ? cx : cx - (tw - o.measure(text.trimEnd(), 'sans', size));
      reach = Math.max(reach, inkEnd, c.labelW ? le - pad : 0);
    });
    return { out, x: cx, labelEnd: le, reach };
  };
  const measureGroup = (g: Cell[]) =>
    g.map((c) => {
      const name = c.chord ? o.rename(c.chord) : null;
      const shown = name ? (o.label ? o.label(name) : name) : null;
      const labelW = shown ? o.measure(shown, 'sansBold', cs) + pad : c.extra ? o.measure(c.extra, 'sans', cs) + pad : 0;
      return {
        chord: shown,
        extra: c.extra,
        text: c.text,
        tail: c.tail,
        hang: c.hang,
        labelW,
        textW: o.measure(c.text, 'sans', size),
        tailW: c.tail ? o.measure(c.tail, 'sans', size) : 0,
      };
    });

  for (const g of groups.map(measureGroup)) {
    let r = place(g, x, labelEnd, x === 0 && line.length === 0);
    if (line.length && r.reach > o.width) {
      lines.push(line);
      line = [];
      r = place(g, 0, 0, true);
    }
    line.push(...r.out);
    x = r.x;
    labelEnd = r.labelEnd;
  }
  if (line.length) lines.push(line);

  const chordH = cs * 1.25;
  const lyricH = size * LINE;
  return lines.map((l) => {
    const labels = l.filter((p) => p.chord || p.extra);
    const text = l.filter((p) => p.text.trim() !== '');
    const rows: Row[] = [];
    let dy = 0;
    if (labels.length) {
      rows.push(
        row(
          dy,
          cs,
          chordH,
          labels.map((p) => ({ x: p.x, text: (p.chord ?? p.extra)!, font: p.chord ? 'sansBold' : 'sans', role: p.chord ? 'chord' : 'extra' })),
        ),
      );
      dy += chordH;
    }
    if (text.length) {
      rows.push(row(dy, size, lyricH, text.map((p) => ({ x: p.x, text: p.text.trimEnd(), font: 'sans', role: 'lyric' }))));
      dy += lyricH;
    }
    return { kind: 'pair', rows, height: dy + size * 0.2 };
  });
}

/** Tab staffs never wrap: the whole group shrinks to fit the column instead. */
function tabUnit(b: Extract<Block, { kind: 'tab' }>, o: SheetOptions): Unit {
  const lines = b.lines.map((l) =>
    l.kind === 'staff' ? { staff: l.text, tokens: null as Token[] | null } : { staff: null, tokens: layoutTokens(l.tokens, o.rename) },
  );
  const longest = Math.max(
    1,
    ...lines.map((l) => (l.staff !== null ? l.staff.length : Math.max(0, ...l.tokens!.map((t) => t.col + t.text.length)))),
  );
  const base = o.size * 0.9;
  const perChar = o.measure('M', 'mono', 1);
  const size = Math.max(base * TAB_MIN_SCALE, Math.min(base, o.width / (longest * perChar)));
  const charW = perChar * size;
  const h = size * 1.22;
  const rows = lines.map((l, i) =>
    row(
      i * h,
      size,
      h,
      l.staff !== null ? [{ x: 0, text: l.staff, font: 'mono', role: 'tab' }] : monoChordRuns(l.tokens!, charW, o),
    ),
  );
  return { kind: 'tab', rows, height: rows.length * h + o.size * 0.5 };
}

/** A block of plain paragraphs (used for notes). */
export function paragraphUnits(text: string, o: Pick<SheetOptions, 'size' | 'width' | 'measure'>): Unit[] {
  const h = o.size * LINE;
  const out: Unit[] = [];
  for (const para of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (para.trim() === '') {
      out.push({ kind: 'space', rows: [], height: o.size * 0.6 });
      continue;
    }
    for (const l of wrapWords(para, (s) => o.measure(s, 'sans', o.size) <= o.width))
      out.push({ kind: 'text', rows: [row(0, o.size, h, [{ x: 0, text: l, font: 'sans', role: 'text' }])], height: h });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Pagination

export interface Placed {
  unit: Unit;
  y: number;
}

export interface Page {
  columns: Placed[][];
}

export interface PaginateOptions {
  columns: number;
  /** Usable column height on page i (the first page may have a title block). */
  columnHeight: (page: number) => number;
}

/**
 * Fill columns top to bottom, page by page. Units are never split, except
 * one taller than a whole column, which is cut between rows. Spacing units
 * are dropped at the top of a column; a unit marked keepWithNext moves to the
 * next column with whatever follows it.
 */
export function paginate(units: Unit[], o: PaginateOptions): Page[] {
  const pages: Page[] = [{ columns: [[]] }];
  let y = 0;
  const cur = () => pages[pages.length - 1];
  const col = () => cur().columns[cur().columns.length - 1];
  const avail = () => o.columnHeight(pages.length - 1);
  const nextColumn = () => {
    if (cur().columns.length < o.columns) cur().columns.push([]);
    else pages.push({ columns: [[]] });
    y = 0;
  };
  const place = (unit: Unit) => {
    col().push({ unit, y });
    y += unit.height;
  };

  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    if (u.kind === 'space') {
      if (y === 0) continue;
      if (y + u.height > avail()) nextColumn();
      else place(u);
      continue;
    }
    // Room for this unit and the chain it's kept with (section label, wrapped
    // lyric lines), as long as the whole chain could fit in one column.
    let need = u.height;
    for (let j = i; units[j].keepWithNext; ) {
      const k = units.findIndex((n, idx) => idx > j && n.kind !== 'space');
      if (k < 0 || need + units[k].height > avail()) break;
      need += units[k].height;
      j = k;
    }
    if (y > 0 && y + need > avail()) nextColumn();
    if (u.height > avail()) {
      for (const piece of splitUnit(u, avail(), () => avail() - y)) {
        if (y > 0 && y + piece.height > avail()) nextColumn();
        place(piece);
      }
      continue;
    }
    place(u);
  }
  // Drop a trailing empty column/page.
  const last = cur();
  if (last.columns.length > 1 && last.columns[last.columns.length - 1].length === 0) last.columns.pop();
  if (pages.length > 1 && last.columns.every((c) => c.length === 0)) pages.pop();
  return pages;
}

/** Cut an oversized unit between rows into pieces that each fit a column. */
function splitUnit(u: Unit, full: number, room: () => number): Unit[] {
  const pieces: Unit[] = [];
  let rows: Row[] = [];
  let top = 0;
  let limit = Math.max(room(), full * 0.25);
  for (const r of u.rows) {
    const h = r.dy + r.height - top;
    if (rows.length && h > limit) {
      pieces.push(piece(u, rows, top));
      top = r.dy;
      rows = [];
      limit = full;
    }
    rows.push(r);
  }
  if (rows.length) pieces.push(piece(u, rows, top));
  return pieces;
}

function piece(u: Unit, rows: Row[], top: number): Unit {
  const shifted = rows.map((r) => ({ ...r, dy: r.dy - top }));
  const last = shifted[shifted.length - 1];
  return { kind: u.kind, rows: shifted, height: last.dy + last.height };
}

/** F#m7 → F♯m7, Bb/D → B♭/D. Same length, so monospace alignment holds. */
export function prettyChord(name: string): string {
  return name.replace(/([A-G])#/g, '$1♯').replace(/([A-G])b/g, '$1♭');
}
