// Client-side PDF export with jsPDF: one song, or a whole setlist with a
// contents page. jsPDF was picked over pdf-lib because it draws vector shapes
// (lines, circles, rounded rects) and embeds Unicode TTF fonts out of the box;
// pdf-lib would need fontkit plus hand-rolled text helpers.
//
// Layout and pagination live in sheet.ts; this file only measures and draws.

import { jsPDF } from 'jspdf';
import { loadDiagrams, lookupChord, type Instrument, type Shape } from './chorddb';
import type { ExportOptions } from './exportopts';
import { isStandardTuning, type Accidentals } from './music';
import { isBlack, pianoChord, whiteIndex } from './piano';
import { buildUnits, paginate, paragraphUnits, prettyChord, sectionUnit, wrapWords, type Font, type Measure, type Page, type Role, type Unit } from './sheet';
import { prepareSong, type PreparedSong, type SongSource } from './songprep';
import { normalizePatterns, printLines, type PrintLine, type StrumPattern } from './strum';
import type { SimplifyLevel } from './simplify';
import type { ViewMode } from './views';

export interface PdfSong {
  song: SongSource & { type?: string; difficulty?: string; patterns?: StrumPattern[] | null; time_signature?: string };
  transpose: number;
  capo: number;
  /** Diagrams to draw; ukulele and piano also get the chords without capo. Default guitar. */
  instrument?: Instrument;
  notes?: string;
  /** Chord simplification and view mode; default off / full. */
  simplify?: SimplifyLevel;
  view?: ViewMode;
}

export interface ViewPrefs {
  accidentals: Accidentals | 'auto';
  lefty: boolean;
  wrap: boolean;
}

export type FontLoader = (file: string) => Promise<ArrayBuffer>;

const PAPER = { letter: [612, 792], a4: [595.28, 841.89] } as const;
const MARGIN = 44;
const GUTTER = 22;
const FOOTER = 22; // space reserved at the bottom for the page footer

const COLORS: Record<Role, string> = {
  chord: '#9c3f0c',
  lyric: '#111111',
  text: '#111111',
  extra: '#7a7a7a',
  section: '#2b5a8c',
  tab: '#1a1a1a',
  heading: '#111111',
};
const MUTED = '#6b6b6b';
const FAINT = '#9a9a9a';

const FONT_FILES: [string, string, 'normal' | 'bold'][] = [
  ['DejaVuSans.ttf', 'DejaVuSans', 'normal'],
  ['DejaVuSans-Bold.ttf', 'DejaVuSans', 'bold'],
  ['DejaVuSansMono.ttf', 'DejaVuSansMono', 'normal'],
  ['DejaVuSansMono-Bold.ttf', 'DejaVuSansMono', 'bold'],
];

const fontCache = new Map<string, string>();

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

async function addFonts(doc: jsPDF, load: FontLoader) {
  await Promise.all(
    FONT_FILES.map(async ([file]) => {
      if (!fontCache.has(file)) fontCache.set(file, toBase64(await load(file)));
    }),
  );
  for (const [file, family, style] of FONT_FILES) {
    doc.addFileToVFS(file, fontCache.get(file)!);
    doc.addFont(file, family, style);
  }
}

function useFont(doc: jsPDF, font: Font, size: number) {
  doc.setFont(font.startsWith('mono') ? 'DejaVuSansMono' : 'DejaVuSans', font.endsWith('Bold') ? 'bold' : 'normal');
  doc.setFontSize(size);
}

// ---- Chord diagrams --------------------------------------------------------

// Diagram width and grid cell width (including spacing), per instrument.
const SIZES: Record<Instrument, { w: number; cell: number }> = {
  guitar: { w: 46, cell: 62 },
  bass: { w: 36, cell: 52 },
  ukulele: { w: 36, cell: 52 },
  piano: { w: 72, cell: 86 },
};
const PIANO_KEY_H = 26;

function diagramHeight(inst: Instrument, shape: Shape | null): number {
  if (inst === 'piano') return 14 + 6 + PIANO_KEY_H + 12;
  const frets = shape ? Math.max(4, ...shape.frets.filter((f) => f > 0)) : 4;
  return 14 + 9 + frets * 9.5 + 6;
}

const firstShape = (name: string, inst: Instrument) => (inst === 'piano' ? null : (lookupChord(name, inst)?.shapes[0] ?? null));

function drawLabel(doc: jsPDF, name: string, approx: boolean, x: number, y: number, w: number) {
  useFont(doc, 'sansBold', 10);
  doc.setTextColor(COLORS.chord);
  doc.text(prettyChord(name) + (approx ? ' ≈' : ''), x + w / 2, y + 10, { align: 'center' });
}

function noDiagram(doc: jsPDF, x: number, y: number, w: number) {
  useFont(doc, 'sans', 7);
  doc.setTextColor(FAINT);
  doc.text('no diagram', x + w / 2, y + 34, { align: 'center' });
}

function drawPiano(doc: jsPDF, name: string, x: number, y: number) {
  const w = SIZES.piano.w;
  const chord = pianoChord(name);
  drawLabel(doc, name, !!chord?.approx, x, y, w);
  if (!chord) return noDiagram(doc, x, y, w);
  const top = y + 18;
  const whites = chord.octaves * 7;
  const ww = w / whites;
  const bw = ww * 0.62;
  const bh = PIANO_KEY_H * 0.62;
  const lit = new Set(chord.keys);
  const keyX = (k: number) => (isBlack(k) ? x + whiteIndex(k) * ww - bw / 2 : x + whiteIndex(k) * ww);
  doc.setLineWidth(0.4);
  doc.setDrawColor('#555555');
  for (let k = 0; k < chord.octaves * 12; k++) {
    if (isBlack(k)) continue;
    doc.setFillColor(lit.has(k) ? COLORS.chord : '#ffffff');
    doc.rect(keyX(k), top, ww, PIANO_KEY_H, 'FD');
  }
  for (let k = 0; k < chord.octaves * 12; k++) {
    if (!isBlack(k)) continue;
    doc.setFillColor(lit.has(k) ? COLORS.chord : '#222222');
    doc.rect(keyX(k), top, bw, bh, 'FD');
  }
  // The root gets a white dot.
  const r = chord.root;
  const black = isBlack(r);
  doc.setFillColor('#ffffff');
  doc.circle(keyX(r) + (black ? bw : ww) / 2, top + (black ? bh - 2.2 : PIANO_KEY_H - 2.8), Math.min(black ? bw : ww, 6) * 0.26, 'F');
  useFont(doc, 'sans', 6.5);
  doc.setTextColor(MUTED);
  doc.text(chord.notes.join(' '), x + w / 2, top + PIANO_KEY_H + 8, { align: 'center' });
}

function drawDiagram(doc: jsPDF, name: string, x: number, y: number, lefty: boolean, inst: Instrument) {
  if (inst === 'piano') return drawPiano(doc, name, x, y);
  const info = lookupChord(name, inst);
  const shape = info?.shapes[0] ?? null;
  const w = SIZES[inst].w;
  drawLabel(doc, name, !!info?.approx, x, y, w);
  if (!shape) return noDiagram(doc, x, y, w);

  const strings = shape.frets.length;
  const padX = 7;
  const gap = (w - padX * 2) / (strings - 1);
  const sx = (s: number) => x + padX + (lefty ? strings - 1 - s : s) * gap;

  const top = y + 23;
  const fretH = 9.5;
  const frets = Math.max(4, ...shape.frets.filter((f) => f > 0));
  doc.setDrawColor('#444444');
  doc.setLineWidth(0.5);
  for (let f = 0; f <= frets; f++) doc.line(x + padX, top + f * fretH, x + w - padX, top + f * fretH);
  for (let s = 0; s < strings; s++) doc.line(sx(s), top, sx(s), top + frets * fretH);
  if (shape.baseFret > 1) {
    useFont(doc, 'sans', 6.5);
    doc.setTextColor(MUTED);
    // Outside the grid, clear of a first-fret barre.
    doc.text(String(shape.baseFret), lefty ? x + w - padX + 4.2 : x + padX - 4.2, top + fretH * 0.5 + 2.3, { align: lefty ? 'left' : 'right' });
  } else {
    doc.setFillColor('#222222');
    doc.rect(x + padX - 0.3, top - 2.2, w - padX * 2 + 0.6, 2.2, 'F');
  }

  // Open / muted markers.
  doc.setLineWidth(0.6);
  shape.frets.forEach((f, s) => {
    if (f === 0) {
      doc.setDrawColor('#222222');
      doc.circle(sx(s), top - 6, 1.8, 'S');
    } else if (f === -1) {
      useFont(doc, 'sans', 6.5);
      doc.setTextColor(MUTED);
      doc.text('×', sx(s), top - 3.8, { align: 'center' });
    }
  });

  // Barres, then single dots (skipping strings a barre covers).
  doc.setFillColor(COLORS.chord);
  const covered = new Set<string>();
  for (const fret of shape.barres) {
    const strings = shape.frets.map((f, i) => (f === fret ? i : -1)).filter((i) => i >= 0);
    if (!strings.length) continue;
    const finger = shape.fingers[strings[0]];
    strings.forEach((i) => shape.fingers[i] === finger && covered.add(`${i}:${fret}`));
    const x1 = Math.min(sx(strings[0]), sx(strings[strings.length - 1]));
    const x2 = Math.max(sx(strings[0]), sx(strings[strings.length - 1]));
    const cy = top + (fret - 0.5) * fretH;
    doc.roundedRect(x1 - 3.2, cy - 3.2, x2 - x1 + 6.4, 6.4, 3.2, 3.2, 'F');
  }
  shape.frets.forEach((f, s) => {
    if (f <= 0 || covered.has(`${s}:${f}`)) return;
    // Bass boxes: the root is solid, its fifth and octave are rings.
    if (shape.root !== undefined && s !== shape.root) {
      doc.setDrawColor(COLORS.chord);
      doc.setLineWidth(0.9);
      doc.circle(sx(s), top + (f - 0.5) * fretH, 2.8, 'S');
    } else doc.circle(sx(s), top + (f - 0.5) * fretH, 3.2, 'F');
  });
}

interface DiagramRow {
  names: string[];
  height: number;
  instrument: Instrument;
}

function diagramRows(names: string[], width: number, inst: Instrument): DiagramRow[] {
  const { w, cell } = SIZES[inst];
  const perRow = Math.max(1, Math.floor((width + (cell - w)) / cell));
  const rows: DiagramRow[] = [];
  for (let i = 0; i < names.length; i += perRow) {
    const slice = names.slice(i, i + perRow);
    rows.push({ names: slice, height: Math.max(...slice.map((n) => diagramHeight(inst, firstShape(n, inst)))) + 6, instrument: inst });
  }
  return rows;
}

function drawDiagramRow(doc: jsPDF, row: DiagramRow, x: number, y: number, lefty: boolean) {
  row.names.forEach((n, i) => drawDiagram(doc, n, x + i * SIZES[row.instrument].cell, y, lefty, row.instrument));
}

// ---- Strumming patterns -------------------------------------------------------

const STRUM_LINE_H = 27;
const STRUM_LABEL_W = 64;

/** One line of a strumming pattern: arrows drawn as lines (no glyphs needed), counts under them. */
function drawStrumLine(doc: jsPDF, line: PrintLine, x: number, y: number) {
  if (line.name) {
    useFont(doc, 'sansBold', 8);
    doc.setTextColor(MUTED);
    const name = line.name.length > 14 ? line.name.slice(0, 13) + '…' : line.name;
    doc.text(name, x, y + 10);
  }
  const x0 = x + STRUM_LABEL_W;
  for (const c of line.cells) {
    const cx = x0 + c.x + line.cell / 2;
    const top = y + 2;
    const bot = y + 15;
    const b = c.beat;
    const ink = b.accent ? '#9c3f0c' : '#222222';
    doc.setDrawColor(ink);
    doc.setFillColor(ink);
    doc.setLineWidth(b.accent ? 1.3 : 0.8);
    const head = 2.6;
    if (b.stroke === 'D' || b.stroke === 'pm' || b.stroke === 'U') {
      const down = b.stroke !== 'U';
      if (b.stroke === 'pm') doc.setLineDashPattern([1.2, 1.1], 0);
      doc.line(cx, top, cx, bot);
      doc.setLineDashPattern([], 0);
      const tip = down ? bot : top;
      const back = down ? -head : head;
      doc.line(cx - head, tip + back, cx, tip);
      doc.line(cx + head, tip + back, cx, tip);
      if (b.mute) {
        const m = (top + bot) / 2;
        doc.line(cx - 2.6, m - 2.6, cx + 2.6, m + 2.6);
        doc.line(cx + 2.6, m - 2.6, cx - 2.6, m + 2.6);
      }
    } else if (b.stroke === 'rest') {
      doc.rect(cx - 2.2, (top + bot) / 2 - 0.8, 4.4, 1.6, 'F');
    } else {
      doc.setFillColor('#9a9a9a');
      doc.circle(cx, (top + bot) / 2, 0.8, 'F');
    }
    if (c.label) {
      const num = /^\d+$/.test(c.label);
      useFont(doc, num ? 'sansBold' : 'sans', 6.5);
      doc.setTextColor(num ? '#222222' : FAINT);
      doc.text(c.label, cx, y + 23, { align: 'center' });
    }
  }
}

// ---- Song layout --------------------------------------------------------------

interface LaidSong {
  input: PdfSong;
  prep: PreparedSong;
  header: { titleLines: string[]; artist: string; meta: string; strum: PrintLine[]; diagrams: DiagramRow[]; height: number };
  pages: Page[];
}

function metaLine(s: PdfSong, prep: PreparedSong): string {
  const parts: string[] = [];
  if (prep.shapesKey) {
    let k = `Key ${prettyChord(prep.shapesKey)}`;
    if (prep.capo && prep.soundingKey && prep.soundingKey !== prep.shapesKey) k += ` (sounds ${prettyChord(prep.soundingKey)})`;
    parts.push(k);
  }
  if (prep.capo) parts.push(`Capo ${prep.capo}`);
  if (prep.simplify !== 'off' && prep.view !== 'lyrics') parts.push(prep.autoCapo ? 'Shapes simplified' : 'Chords simplified');
  if (prep.instrument !== 'guitar') parts.push(prep.instrument === 'piano' ? 'Piano chords' : prep.instrument === 'bass' ? 'Bass notes' : 'Ukulele chords');
  if (prep.transpose) parts.push(`Transposed ${prep.transpose > 0 ? '+' : ''}${prep.transpose}`);
  if (!isStandardTuning(s.song.tuning)) parts.push(`Tuning ${s.song.tuning}${s.song.tuning_name ? ` (${s.song.tuning_name})` : ''}`);
  if (s.song.difficulty) parts.push(`Difficulty ${s.song.difficulty}`);
  return parts.join('   ·   ');
}

function layoutSong(
  input: PdfSong,
  o: ExportOptions,
  view: ViewPrefs,
  measure: Measure,
  pageW: number,
  pageH: number,
): LaidSong {
  const instrument = input.instrument ?? 'guitar';
  const prep = prepareSong(input.song, input.transpose, input.capo, view.accidentals, undefined, instrument, {
    simplify: input.simplify,
    view: input.view,
  });
  // Lyrics only: no chord diagrams or strumming either.
  const chordsShown = prep.view !== 'lyrics' && prep.chords.length > 0;
  const contentW = pageW - MARGIN * 2;
  const colW = o.columns === 2 ? (contentW - GUTTER) / 2 : contentW;
  const bodyH = pageH - MARGIN * 2 - FOOTER;

  // Title block on the song's first page.
  const titleLines = wrapWords(input.song.title || 'Untitled', (t) => measure(t, 'sansBold', 20) <= contentW);
  const meta = metaLine(input, prep);
  const diagrams = o.diagrams === 'top' && chordsShown ? diagramRows(prep.chords, contentW, instrument) : [];
  let headerH = titleLines.length * 24;
  if (input.song.artist) headerH += 17;
  if (meta) headerH += 15;
  headerH += 14;
  const strum = printLines(prep.view === 'lyrics' ? [] : normalizePatterns(input.song.patterns), input.song.time_signature ?? '', contentW, STRUM_LABEL_W);
  if (strum.length) headerH += strum.length * STRUM_LINE_H + 6;
  if (diagrams.length) headerH += diagrams.reduce((s, r) => s + r.height, 0) + 8;

  const units: Unit[] = buildUnits(prep.blocks, {
    width: colW,
    size: o.fontSize,
    wrap: view.wrap,
    rename: prep.rename,
    label: prettyChord,
    measure,
  });

  if (o.diagrams === 'appendix' && chordsShown) {
    units.push({ kind: 'space', rows: [], height: o.fontSize });
    units.push(sectionUnit('Chords', { size: o.fontSize }));
    for (const r of diagramRows(prep.chords, colW, instrument)) units.push({ kind: 'block', rows: [], height: r.height, data: r });
  }

  if (o.notes && input.notes?.trim()) {
    units.push({ kind: 'space', rows: [], height: o.fontSize });
    units.push(sectionUnit('Notes', { size: o.fontSize }));
    units.push(...paragraphUnits(input.notes.trim(), { size: o.fontSize * 0.95, width: colW, measure }));
  }

  const pages = paginate(units, { columns: o.columns, columnHeight: (i) => (i === 0 ? bodyH - headerH : bodyH) });
  return { input, prep, header: { titleLines, artist: input.song.artist, meta, strum, diagrams, height: headerH }, pages };
}

function drawUnit(doc: jsPDF, u: Unit, x: number, y: number, lefty: boolean) {
  if (u.kind === 'block') {
    drawDiagramRow(doc, u.data as DiagramRow, x, y, lefty);
    return;
  }
  for (const r of u.rows) {
    const baseline = y + r.dy + r.size * 0.95;
    for (const run of r.runs) {
      useFont(doc, run.font, r.size);
      doc.setTextColor(COLORS[run.role]);
      if (run.role === 'section') doc.text(run.text, x + run.x, baseline, { charSpace: r.size * 0.08 });
      else doc.text(run.text, x + run.x, baseline);
    }
  }
}

function drawSongPage(
  doc: jsPDF,
  s: LaidSong,
  pageIndex: number,
  o: ExportOptions,
  lefty: boolean,
  pageW: number,
) {
  const contentW = pageW - MARGIN * 2;
  const colW = o.columns === 2 ? (contentW - GUTTER) / 2 : contentW;
  let top = MARGIN;

  if (pageIndex === 0) {
    let y = MARGIN;
    useFont(doc, 'sansBold', 20);
    doc.setTextColor('#111111');
    for (const l of s.header.titleLines) {
      doc.text(l, MARGIN, y + 18);
      y += 24;
    }
    if (s.header.artist) {
      useFont(doc, 'sans', 12.5);
      doc.setTextColor(MUTED);
      doc.text(s.header.artist, MARGIN, y + 12);
      y += 17;
    }
    if (s.header.meta) {
      useFont(doc, 'sans', 9);
      doc.setTextColor(MUTED);
      doc.text(s.header.meta, MARGIN, y + 10);
      y += 15;
    }
    y += 4;
    doc.setDrawColor('#d6d6d6');
    doc.setLineWidth(0.6);
    doc.line(MARGIN, y, MARGIN + contentW, y);
    y += 10;
    for (const l of s.header.strum) {
      drawStrumLine(doc, l, MARGIN, y);
      y += STRUM_LINE_H;
    }
    if (s.header.strum.length) y += 6;
    for (const r of s.header.diagrams) {
      drawDiagramRow(doc, r, MARGIN, y, lefty);
      y += r.height;
    }
    top = MARGIN + s.header.height;
  } else {
    // Running head on continuation pages.
    useFont(doc, 'sans', 8);
    doc.setTextColor(FAINT);
    doc.text(`${s.input.song.title}${s.input.song.artist ? ' · ' + s.input.song.artist : ''}`, MARGIN, MARGIN - 16);
  }

  s.pages[pageIndex].columns.forEach((col, c) => {
    const x = MARGIN + c * (colW + GUTTER);
    for (const p of col) drawUnit(doc, p.unit, x, top + p.y, lefty);
  });
  if (o.columns === 2 && s.pages[pageIndex].columns.length > 1) {
    const pageH = doc.internal.pageSize.getHeight();
    doc.setDrawColor('#e2e2e2');
    doc.setLineWidth(0.5);
    const gx = MARGIN + colW + GUTTER / 2;
    doc.line(gx, top, gx, pageH - MARGIN - FOOTER + 4);
  }
}

function drawFooter(doc: jsPDF, left: string, page: number, total: number, pageW: number, pageH: number) {
  useFont(doc, 'sans', 8);
  doc.setTextColor(FAINT);
  const y = pageH - MARGIN + 6;
  if (left) doc.text(left, MARGIN, y);
  doc.text(`${page} / ${total}`, pageW - MARGIN, y, { align: 'right' });
}

// ---- Public API ---------------------------------------------------------------

export interface BuildOptions {
  /** A setlist PDF gets a contents page. */
  setlistName?: string;
  fontLoader?: FontLoader;
}

/** The badge for the setlist cover, as a data URL. Missing (tests, offline) is fine. */
async function loadLogo(): Promise<string | null> {
  if (typeof document === 'undefined') return null;
  try {
    const blob = await (await fetch('/logo-128.png')).blob();
    return await new Promise((res) => {
      const r = new FileReader();
      r.onload = () => res(typeof r.result === 'string' ? r.result : null);
      r.onerror = () => res(null);
      r.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

export async function buildPdf(songs: PdfSong[], o: ExportOptions, view: ViewPrefs, b: BuildOptions = {}): Promise<jsPDF> {
  const [w, h] = PAPER[o.paper];
  const doc = new jsPDF({ unit: 'pt', format: [w, h], compress: true });
  const loader = b.fontLoader ?? (await import('./pdffonts')).browserFontLoader;
  const instruments = new Set(songs.map((s) => s.instrument ?? 'guitar'));
  await Promise.all([addFonts(doc, loader), ...[...instruments].map(loadDiagrams)]);

  const measure: Measure = (text, font, size) => {
    useFont(doc, font, size);
    return doc.getTextWidth(text);
  };

  const laid = songs.map((s) => layoutSong(s, o, view, measure, w, h));

  // Setlist contents: one line per song, with its starting page.
  const contentsRowH = 22;
  const contentsFirst = h - MARGIN * 2 - FOOTER - 90;
  const contentsRest = h - MARGIN * 2 - FOOTER;
  let contentsPages = 0;
  if (b.setlistName !== undefined) {
    contentsPages = 1;
    let room = contentsFirst;
    for (let i = 0; i < laid.length; i++) {
      if (room < contentsRowH) {
        contentsPages++;
        room = contentsRest;
      }
      room -= contentsRowH;
    }
  }
  const starts: number[] = [];
  let next = contentsPages + 1;
  for (const s of laid) {
    starts.push(next);
    next += s.pages.length;
  }
  const total = next - 1;

  let first = true;
  const newPage = () => {
    if (!first) doc.addPage([w, h]);
    first = false;
  };

  if (b.setlistName !== undefined) {
    newPage();
    let y = MARGIN;
    const logo = await loadLogo();
    const LOGO = 56;
    if (logo) doc.addImage(logo, 'PNG', w - MARGIN - LOGO, MARGIN - 4, LOGO, LOGO);
    const titleW = w - MARGIN * 2 - (logo ? LOGO + 16 : 0);
    useFont(doc, 'sansBold', 26);
    doc.setTextColor('#111111');
    for (const l of wrapWords(b.setlistName || 'Setlist', (t) => measure(t, 'sansBold', 26) <= titleW)) {
      doc.text(l, MARGIN, y + 24);
      y += 32;
    }
    useFont(doc, 'sans', 10.5);
    doc.setTextColor(MUTED);
    doc.text(`${laid.length} ${laid.length === 1 ? 'song' : 'songs'}`, MARGIN, y + 12);
    y = MARGIN + 90;
    laid.forEach((s, i) => {
      if (y + contentsRowH > h - MARGIN - FOOTER) {
        doc.addPage([w, h]);
        y = MARGIN;
      }
      const num = `${i + 1}.`;
      const page = String(starts[i]);
      useFont(doc, 'sans', 11);
      doc.setTextColor(FAINT);
      doc.text(num, MARGIN + 18, y + 14, { align: 'right' });
      useFont(doc, 'sansBold', 11);
      doc.setTextColor('#111111');
      const titleX = MARGIN + 26;
      const right = w - MARGIN;
      const extra = [s.input.song.artist, s.prep.shapesKey ? `Key ${prettyChord(s.prep.shapesKey)}` : '', s.prep.capo ? `Capo ${s.prep.capo}` : '']
        .filter(Boolean)
        .join(' · ');
      doc.text(s.input.song.title, titleX, y + 14);
      const tw = measure(s.input.song.title, 'sansBold', 11);
      useFont(doc, 'sans', 10);
      doc.setTextColor(MUTED);
      if (extra) doc.text(extra, titleX + tw + 8, y + 14);
      useFont(doc, 'sans', 11);
      doc.setTextColor('#111111');
      doc.text(page, right, y + 14, { align: 'right' });
      doc.setDrawColor('#e6e6e6');
      doc.setLineWidth(0.5);
      doc.line(titleX, y + contentsRowH - 2, right, y + contentsRowH - 2);
      doc.link(MARGIN, y, w - MARGIN * 2, contentsRowH, { pageNumber: starts[i] });
      y += contentsRowH;
    });
  }

  laid.forEach((s) => {
    s.pages.forEach((_, i) => {
      newPage();
      drawSongPage(doc, s, i, o, view.lefty, w);
    });
  });

  // Footers once every page exists.
  const pageCount = doc.getNumberOfPages();
  for (let p = 1; p <= pageCount; p++) {
    doc.setPage(p);
    let left = b.setlistName ?? '';
    let idx = -1;
    starts.forEach((st, i) => st <= p && (idx = i));
    if (idx >= 0) {
      const song = laid[idx].input.song;
      left = b.setlistName !== undefined ? `${b.setlistName} · ${song.title}` : `${song.title}${song.artist ? ' · ' + song.artist : ''}`;
    }
    drawFooter(doc, left, p, total, w, h);
  }

  doc.setProperties({
    title: b.setlistName ?? `${songs[0]?.song.title ?? 'Song'}${songs[0]?.song.artist ? ' - ' + songs[0].song.artist : ''}`,
    creator: 'Tabernacle',
  });
  return doc;
}
