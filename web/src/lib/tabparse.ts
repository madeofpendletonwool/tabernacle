// Turns UG-style markup ([ch]Am[/ch], [Verse], [tab]...[/tab]) or plain text
// into blocks the song view can render, wrap and transpose.

import { looksLikeChord } from './music';

export interface Token {
  col: number;
  text: string;
  chord: boolean;
}

/** `line` is the 0-based source line a block (or tab line) came from. */
export type TabLine = { kind: 'chords'; tokens: Token[]; line: number } | { kind: 'staff'; text: string; line: number };

export type Block =
  | { kind: 'section'; label: string; line: number }
  /** The chord line is `line`, its lyric `line + 1`. */
  | { kind: 'pair'; tokens: Token[]; lyric: string; line: number }
  | { kind: 'chords'; tokens: Token[]; line: number }
  | { kind: 'text'; text: string; line: number }
  | { kind: 'tab'; lines: TabLine[]; line: number }
  /** Chords-only view (see views.ts): a section's chord lines as compact rows. */
  | { kind: 'chart'; rows: { tokens: Token[]; repeat: number; line: number }[]; line: number }
  | { kind: 'blank' };

const SECTION_RE = /^\s*\[([^\]\[]{1,40})\]\s*$/;
const CH_RE = /\[ch\](.*?)\[\/ch\]/g;
const EXTRA_TOKENS = /^(\||\|\||x\d+|\d+x|\(x?\d+\)|N\.?C\.?|\(|\)|-+|\/|\.+|%|:\|\||\|\|:|\*+)$/i;

// A staff line's name: a string ("e", "Eb", "D#"), or a drum ("HH", "SD",
// "BD", "Cr", "T1", "FT"…): up to three letters/digits, starting with a letter.
const STAFF_HEAD = /^\s*(?:[A-Ga-g][#b]?|[A-Za-z][A-Za-z0-9]{0,2})?\s*[|:]/;
// What a staff is made of: dashes, bar lines, frets, techniques, drum hits.
const STAFF_CHARS = /[-|:0-9xXoO*#@<>^~()/\\.=sSbBhHpPrRtTvVgGfFdDlLcCzZ ]/;

/** A line of tab notation: a guitar/bass/uke string, or a drum (`HH|x-x-x-x-|`). */
export function isStaff(line: string): boolean {
  if (line.includes('[ch]')) return false;
  const dashes = (line.match(/-/g) || []).length;
  const head = STAFF_HEAD.exec(line);
  if (dashes < 4 || !head) return false;
  // Mostly notation after the name (up to the last bar line: "|  x4" or
  // "| repeat" may follow): keeps "Intro: play it like this -- --" out.
  let body = line.slice(head[0].length);
  const bar = body.lastIndexOf('|');
  if (bar > body.length / 2) body = body.slice(0, bar + 1);
  let ok = 0;
  for (const c of body) if (STAFF_CHARS.test(c)) ok++;
  return body.length > 0 && ok / body.length >= 0.85 && dashes / body.length >= 0.25;
}

/** Parse a line containing [ch] tags into positioned tokens. */
export function chordTokens(line: string): Token[] {
  const tokens: Token[] = [];
  let plain = '';
  let last = 0;
  const pushText = (s: string, start: number) => {
    const re = /\S+/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(s))) tokens.push({ col: start + m.index, text: m[0], chord: false });
  };
  CH_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CH_RE.exec(line))) {
    const before = line.slice(last, m.index);
    pushText(before, plain.length);
    plain += before;
    tokens.push({ col: plain.length, text: m[1].trim(), chord: true });
    plain += m[1];
    last = m.index + m[0].length;
  }
  pushText(line.slice(last), plain.length);
  return tokens;
}

/** For plain-text imports: wrap chord-only lines in [ch] tags. */
export function tagChordLine(line: string): string {
  const words = line.trim().split(/\s+/);
  if (!words[0]) return line;
  let chords = 0;
  for (const w of words) {
    if (looksLikeChord(w)) chords++;
    else if (!EXTRA_TOKENS.test(w)) return line;
  }
  if (chords === 0) return line;
  return line.replace(/\S+/g, (w) => (looksLikeChord(w) ? `[ch]${w}[/ch]` : w));
}

function isLyric(line: string | undefined): line is string {
  if (line === undefined || line.trim() === '') return false;
  if (line.includes('[ch]') || SECTION_RE.test(line) || isStaff(line)) return false;
  return true;
}

export function parseTab(content: string, format: string): Block[] {
  let lines = content
    .replace(/\r\n?/g, '\n')
    .replace(/\[\/?tab\]/g, '')
    .split('\n');
  if (format === 'text' || !content.includes('[ch]')) lines = lines.map(tagChordLine);

  const blocks: Block[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/\s+$/, '');

    if (line === '') {
      if (blocks.length && blocks[blocks.length - 1].kind !== 'blank') blocks.push({ kind: 'blank' });
      continue;
    }

    const sec = SECTION_RE.exec(line);
    if (sec && !line.includes('[ch]')) {
      blocks.push({ kind: 'section', label: sec[1].trim(), line: i });
      continue;
    }

    // Tab staff: gather consecutive staff lines, plus a chord line sitting right above.
    if (isStaff(line) || (line.includes('[ch]') && lines[i + 1] !== undefined && isStaff(lines[i + 1]))) {
      const tab: TabLine[] = [];
      const start = i;
      while (i < lines.length) {
        const l = lines[i].replace(/\s+$/, '');
        if (isStaff(l)) tab.push({ kind: 'staff', text: l, line: i });
        else if (l.includes('[ch]') && lines[i + 1] !== undefined && isStaff(lines[i + 1]))
          tab.push({ kind: 'chords', tokens: chordTokens(l), line: i });
        else break;
        i++;
      }
      i--;
      blocks.push({ kind: 'tab', lines: tab, line: start });
      continue;
    }

    if (line.includes('[ch]')) {
      const tokens = chordTokens(line);
      const next = lines[i + 1]?.replace(/\s+$/, '');
      if (isLyric(next)) {
        blocks.push({ kind: 'pair', tokens, lyric: next, line: i });
        i++;
      } else {
        blocks.push({ kind: 'chords', tokens, line: i });
      }
      continue;
    }

    blocks.push({ kind: 'text', text: line, line: i });
  }
  while (blocks.length && blocks[blocks.length - 1].kind === 'blank') blocks.pop();
  return blocks;
}

/** Every distinct chord name, in order of first appearance. */
export function chordsInSong(blocks: Block[]): string[] {
  const seen = new Set<string>();
  const add = (tokens: Token[]) => tokens.forEach((t) => t.chord && t.text && seen.add(t.text));
  for (const b of blocks) {
    if (b.kind === 'pair' || b.kind === 'chords') add(b.tokens);
    if (b.kind === 'tab') b.lines.forEach((l) => l.kind === 'chords' && add(l.tokens));
    if (b.kind === 'chart') b.rows.forEach((r) => add(r.tokens));
  }
  return [...seen];
}

/** Every chord in the song, in the order it's played (repeats included). */
export function chordSequence(blocks: Block[]): string[] {
  const out: string[] = [];
  const add = (tokens: Token[]) => tokens.forEach((t) => t.chord && t.text && out.push(t.text));
  for (const b of blocks) {
    if (b.kind === 'pair' || b.kind === 'chords') add(b.tokens);
    if (b.kind === 'tab') b.lines.forEach((l) => l.kind === 'chords' && add(l.tokens));
    if (b.kind === 'chart') b.rows.forEach((r) => { for (let i = 0; i < Math.max(1, r.repeat); i++) add(r.tokens); });
  }
  return out;
}

/**
 * Lay tokens out on one monospace line, keeping each at its column unless a
 * longer (transposed) chord before it pushes it right.
 */
export function layoutTokens(tokens: Token[], rename: (name: string) => string): Token[] {
  let end = 0;
  return tokens.map((t) => {
    const text = t.chord ? rename(t.text) : t.text;
    const col = Math.max(t.col, end === 0 ? 0 : end + 1);
    end = col + text.length;
    return { col, text, chord: t.chord };
  });
}

export interface Cell {
  chord: string | null;
  extra: string | null; // non-chord text on the chord line (x2, |, N.C.)
  text: string;
  /**
   * Reserving cells only: lyric after `text` (the end of a word the next
   * chord sits in). Any padding the label needs goes between the two, so it
   * lands at a space instead of inside a word.
   */
  tail: string;
  /** Lyric column of text[0]. */
  col: number;
  /**
   * For labelled cells: the label overhangs the text after it (true) instead
   * of reserving its own width (false). Only short stretches before the next
   * chord reserve, so a long chord name never pushes words apart needlessly.
   */
  hang: boolean;
}

/**
 * Does a label of `labelLen` characters comfortably fit over `room`
 * characters of lyric? Chord names are bold and a little wider per character
 * than lyric text, so require about twice the room plus a gap.
 */
export const labelFits = (labelLen: number, room: number) => room >= 2 * labelLen + 2;

/**
 * Split a chord/lyric pair into word groups, so a long line can wrap between
 * words while each chord stays above the letter it belongs to.
 *
 * A group is one unbreakable word (or a few, see below), made of cells. A
 * labelled cell starts where its chord sits, even mid-word ("t|he"): the
 * cells of a word are drawn flush against each other, so the word still
 * reads as one. Plain cells have no label at all, so they never open gaps.
 *
 * Labels overhang the following text, like UG, when there is plenty of lyric
 * before the next chord. When there isn't, the cell covers everything up to
 * the next chord and is made at least as wide as its label; the renderer puts
 * the (minimal) padding at the last space in it (between `text` and `tail`),
 * so it lands between words rather than inside one.
 */
export function pairToGroups(tokens: Token[], lyric: string, rename: (name: string) => string = (n) => n): Cell[][] {
  const pieces: Cell[] = [];
  const plain = (col: number, text: string) => text && pieces.push({ chord: null, extra: null, text, tail: '', col, hang: false });
  plain(0, lyric.slice(0, tokens.length ? tokens[0].col : lyric.length));
  tokens.forEach((t, k) => {
    const end = k + 1 < tokens.length ? tokens[k + 1].col : Math.max(lyric.length, t.col);
    const seg = lyric.slice(t.col, end);
    const label = { chord: t.chord ? t.text : null, extra: t.chord ? null : t.text };
    const hang = labelFits((t.chord ? rename(t.text) : t.text).length, seg.length);
    if (hang) {
      // Just the (rest of the) word under the chord; what follows is plain.
      const head = /^\s*\S*\s*/.exec(seg)![0];
      pieces.push({ ...label, text: head, tail: '', col: t.col, hang });
      plain(t.col + head.length, seg.slice(head.length));
    } else {
      // All of it, split at the last space if it ends inside a word.
      const m = /^(.*\s)(\S+)$/s.exec(seg);
      pieces.push({ ...label, text: m ? m[1] : seg, tail: m ? m[2] : '', col: t.col, hang });
    }
  });

  // Break into words: a group ends after whitespace, never inside a cell.
  const groups: Cell[][] = [];
  let cur: Cell[] = [];
  const close = () => {
    if (cur.length) groups.push(cur);
    cur = [];
  };
  for (const p of pieces) {
    if (p.chord !== null || p.extra !== null) {
      // Past the end of the lyric: each chord on its own, so a run of them
      // can wrap between chords instead of pushing the line off the screen.
      if (!p.text && !p.tail) {
        close();
        cur.push(p);
        close();
        continue;
      }
      cur.push(p);
      if (/\s$/.test(p.text + p.tail)) close();
      continue;
    }
    const re = /\S*\s+|\S+/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(p.text))) {
      cur.push({ ...p, text: m[0], col: p.col + m.index });
      if (/\s$/.test(m[0])) close();
    }
  }
  close();
  return groups;
}
