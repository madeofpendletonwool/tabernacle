// View modes: the same song shown four ways. Pure block transforms, so the
// reader, stage mode, print sheet and PDF all get the same thing.
//
//   full    everything: chords over lyrics, chord lines, tab staffs, text
//   chords  chords + lyrics (Ultimate Guitar's "Chords" view): tab staffs
//           go, chord names written above them stay as chord lines
//   chart   chords only: per section, each chord line as one compact row,
//           no lyrics or text; identical consecutive rows collapse to "×2"
//   lyrics  lyrics only, for singers: no chords, no tabs

import type { Block, Token } from './tabparse';

export type ViewMode = 'full' | 'chords' | 'chart' | 'lyrics';

export const VIEW_MODES: { id: ViewMode; label: string; short: string }[] = [
  { id: 'full', label: 'Full', short: 'Full' },
  { id: 'chords', label: 'Chords + lyrics', short: 'Chords + lyrics' },
  { id: 'chart', label: 'Chords only', short: 'Chords only' },
  { id: 'lyrics', label: 'Lyrics only', short: 'Lyrics' },
];

export function isViewMode(v: unknown): v is ViewMode {
  return v === 'full' || v === 'chords' || v === 'chart' || v === 'lyrics';
}

/** One chord line in a chart. `repeat` > 1 when identical lines in a row were merged. */
export interface ChartRow {
  tokens: Token[];
  repeat: number;
  line: number;
}

// Non-chord tokens worth keeping on a chart row on their own: repeats and "no chord".
const KEEP_EXTRA = /^(x\d+|\d+x|\(x?\d+\)|N\.?C\.?|%)$/i;

/** "x2", "2x", "(x2)", "(2)" → 2; anything else → 0. */
function repeatCount(text: string): number {
  const m = /^\(?x?(\d+)x?\)?$/i.exec(text);
  return m && /x|\(/i.test(text) ? Math.min(99, Number(m[1])) : 0;
}

const hasContent = (tokens: Token[]) => tokens.some((t) => t.chord || KEEP_EXTRA.test(t.text));

/** Drop sections left with nothing under them, and leading, trailing and doubled blanks. */
function tidy(blocks: Block[]): Block[] {
  const out: Block[] = [];
  const empty = (i: number) => {
    for (let j = i + 1; j < blocks.length; j++) {
      if (blocks[j].kind === 'section') return true;
      if (blocks[j].kind !== 'blank') return false;
    }
    return true;
  };
  for (const [i, b] of blocks.entries()) {
    if (b.kind === 'section' && empty(i)) continue;
    if (b.kind === 'blank' && (!out.length || out[out.length - 1].kind === 'blank')) continue;
    out.push(b);
  }
  while (out.length && out[out.length - 1].kind === 'blank') out.pop();
  return out;
}

/** Chord lines without tab staffs or lyrics. */
function chordsOnlyLines(b: Block): { tokens: Token[]; line: number }[] {
  if (b.kind === 'chords') return [{ tokens: b.tokens, line: b.line }];
  if (b.kind === 'pair') return [{ tokens: b.tokens, line: b.line }, ...extrasLine(b.lyric, b.line + 1)];
  if (b.kind === 'tab') return b.lines.flatMap((l) => (l.kind === 'chords' ? [{ tokens: l.tokens, line: l.line }] : []));
  if (b.kind === 'text') return extrasLine(b.text, b.line);
  return [];
}

/** A line of just "N.C." or "x2" (not tagged as chords, maybe read as a lyric) still belongs on the chart. */
function extrasLine(text: string, line: number): { tokens: Token[]; line: number }[] {
  const words = text.trim().split(/\s+/);
  if (!words[0] || !words.every((w) => KEEP_EXTRA.test(w))) return [];
  return [{ tokens: words.map((t) => ({ col: 0, text: t, chord: false })), line }];
}

/**
 * Group chord lines into chart blocks: one per section (or per paragraph,
 * for songs without section labels), merging identical consecutive lines.
 * `rename` decides what counts as identical, so lines that only differed in
 * chords simplification merged (Cmaj7 vs C) collapse too.
 */
export function chartBlocks(blocks: Block[], rename: (name: string) => string = (n) => n): Block[] {
  const out: Block[] = [];
  let rows: ChartRow[] = [];
  let sig = '';
  const flush = () => {
    if (rows.length) out.push({ kind: 'chart', rows, line: rows[0].line });
    rows = [];
    sig = '';
  };
  for (const b of blocks) {
    if (b.kind === 'section') {
      flush();
      out.push(b);
      continue;
    }
    if (b.kind === 'blank') {
      flush();
      continue;
    }
    for (const l of chordsOnlyLines(b)) {
      const tokens = l.tokens;
      if (!hasContent(tokens)) continue;
      // A written repeat at the end ("x2") becomes the row's count, so two
      // "C G x2" lines read as C G ×4 rather than "x2 ×2".
      const times = repeatCount(tokens[tokens.length - 1]?.text ?? '');
      const body = times && tokens.some((t) => t.chord) ? tokens.slice(0, -1) : tokens;
      const n = body === tokens ? 1 : times;
      const s = body.map((t) => (t.chord ? rename(t.text) : t.text)).join(' ');
      if (rows.length && s === sig) rows[rows.length - 1].repeat += n;
      else {
        rows.push({ tokens: body, repeat: n, line: l.line });
        sig = s;
      }
    }
  }
  flush();
  // Sections with nothing under them (a lyric-only verse) are dropped; a
  // section followed directly by another keeps nothing to show.
  const kept = out.filter((b, i) => b.kind !== 'section' || out[i + 1]?.kind === 'chart');
  // Space between sections.
  const spaced: Block[] = [];
  for (const b of kept) {
    if (b.kind === 'section' && spaced.length) spaced.push({ kind: 'blank' });
    spaced.push(b);
  }
  return spaced;
}

/** The blocks to show in a view mode. */
export function viewBlocks(blocks: Block[], view: ViewMode, rename: (name: string) => string = (n) => n): Block[] {
  switch (view) {
    case 'full':
      return blocks;
    case 'chords':
      return tidy(
        blocks.flatMap((b): Block[] =>
          b.kind === 'tab' ? b.lines.flatMap((l): Block[] => (l.kind === 'chords' ? [{ kind: 'chords', tokens: l.tokens, line: l.line }] : [])) : [b],
        ),
      );
    case 'chart':
      return chartBlocks(blocks, rename);
    case 'lyrics':
      return tidy(
        blocks.flatMap((b): Block[] => {
          if (b.kind === 'pair') return b.lyric.trim() ? [{ kind: 'text', text: b.lyric, line: b.line + 1 }] : [];
          if (b.kind === 'chords' || b.kind === 'tab') return [];
          // "N.C.", "x2" on their own line are for players.
          if (b.kind === 'text' && extrasLine(b.text, b.line).length) return [];
          return [b];
        }),
      );
  }
}

/** Does this view show chord names at all? */
export const viewHasChords = (view: ViewMode) => view !== 'lyrics';
