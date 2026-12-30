// Text operations behind the song editor. Everything works on the raw UG
// markup (`[ch]Am[/ch]` chords, `[Verse]` headers, `[tab]...[/tab]` blocks) and
// returns new text, so the editor can apply it as one undoable edit.

import { looksLikeChord } from './music';
import { chordTokens, tagChordLine, type Token } from './tabparse';

// ---------------------------------------------------------------------------
// Chords-over-lyrics → UG markup

const SECTION_NAMES =
  'intro|verse|pre-?chorus|chorus|post-?chorus|bridge|middle 8|outro|solo|guitar solo|interlude|instrumental|hook|refrain|coda|tag|ending|break|riff|breakdown|vamp';
const PLAIN_SECTION = new RegExp(
  `^\\s*[\\[(]?\\s*((?:${SECTION_NAMES})(?:\\s*\\d+)?(?:\\s*\\(?x\\d+\\)?)?)\\s*[\\])]?\\s*:?\\s*$`,
  'i',
);
const MARKUP_LINE = /\[ch\]|^\s*\[[^\]]{1,40}\]\s*$/;

const titleCase = (s: string) => s.replace(/\s+/g, ' ').replace(/(^|[\s-])([a-z])/g, (_, a, b) => a + b.toUpperCase());

/** "Chorus:", "(Verse 2)", "PRE-CHORUS" → "[Chorus]", "[Verse 2]", "[Pre-Chorus]"; otherwise null. */
export function plainSectionHeader(line: string): string | null {
  if (MARKUP_LINE.test(line) && !/^\s*\(/.test(line)) return null;
  const m = PLAIN_SECTION.exec(line);
  return m ? `[${titleCase(m[1].trim().toLowerCase())}]` : null;
}

const isChordOnlyLine = (line: string) => !line.includes('[ch]') && tagChordLine(line) !== line;

/** Does this text use the plain "chord line above the lyric" style? */
export function looksLikeChordsOverLyrics(text: string): boolean {
  return text.split(/\r\n?|\n/).some(isChordOnlyLine);
}

/**
 * Turn the plain format into UG markup: chord-only lines get [ch] tags and
 * plain section names ("Chorus:") become headers. Lines that already use
 * markup are left alone, so mixed text converts safely.
 */
export function convertPlain(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => {
      if (line.includes('[ch]')) return line;
      const sec = plainSectionHeader(line);
      if (sec) return sec;
      return isChordOnlyLine(line) ? tagChordLine(line).replace(/\s+$/, '') : line;
    })
    .join('\n');
}

// ---------------------------------------------------------------------------
// Chord lines

/** A line's leading/trailing [tab] tags, kept aside while editing its chords. */
function splitTabTags(line: string) {
  const m = /^((?:\s*\[\/?tab\])*)(.*?)((?:\[\/?tab\]\s*)*)$/.exec(line)!;
  return { pre: m[1], body: m[2], post: m[3] };
}

/** Write tokens back as a chord line, each at its column (pushed right only if it would touch the previous one). */
export function serializeChordLine(tokens: Token[]): string {
  let out = '';
  let end = 0;
  tokens.forEach((t, i) => {
    const col = Math.max(t.col, i === 0 ? 0 : end + 1);
    out += ' '.repeat(col - end) + (t.chord ? `[ch]${t.text}[/ch]` : t.text);
    end = col + t.text.length;
  });
  return out;
}

const lines = (text: string) => text.split('\n');

export interface Target {
  /** Source line of the chord line above the lyric, or null if there isn't one yet. */
  chordLine: number | null;
  /** Source line of the lyric. */
  lyricLine: number;
  /** Column in the lyric (after [tab] tags are stripped). */
  col: number;
}

/** Put a chord over a lyric position; one already starting there is renamed. */
export function placeChord(text: string, at: Target, name: string): string {
  const ls = lines(text);
  if (at.chordLine === null) {
    ls.splice(at.lyricLine, 0, ' '.repeat(at.col) + `[ch]${name}[/ch]`);
    return ls.join('\n');
  }
  const { pre, body, post } = splitTabTags(ls[at.chordLine]);
  const tokens = chordTokens(body);
  const same = tokens.find((t) => t.col === at.col);
  if (same) {
    same.text = name;
    same.chord = true;
  } else {
    tokens.push({ col: at.col, text: name, chord: true });
    tokens.sort((a, b) => a.col - b.col);
  }
  ls[at.chordLine] = pre + serializeChordLine(tokens) + post;
  return ls.join('\n');
}

/**
 * Rename (name) or delete (null) the index-th token of a chord line. A line
 * left with no tokens is removed (its [tab] tag moves to the next line).
 * Returns the new text and the line removed, if any.
 */
export function editChord(text: string, line: number, index: number, name: string | null): { text: string; removed: number | null } {
  const ls = lines(text);
  const { pre, body, post } = splitTabTags(ls[line] ?? '');
  const tokens = chordTokens(body);
  if (!tokens[index]) return { text, removed: null };
  if (name !== null) {
    tokens[index] = { ...tokens[index], text: name, chord: true };
    ls[line] = pre + serializeChordLine(tokens) + post;
    return { text: ls.join('\n'), removed: null };
  }
  // Keep the other chords exactly where they were.
  tokens.splice(index, 1);
  if (tokens.length) {
    ls[line] = pre + serializeChordLine(tokens) + post;
    return { text: ls.join('\n'), removed: null };
  }
  ls.splice(line, 1);
  if (pre.trim() && line < ls.length) ls[line] = pre.trim() + ls[line];
  return { text: ls.join('\n'), removed: line };
}

/** Move a chord to another lyric position (same line or another). */
export function moveChord(text: string, from: { line: number; index: number }, to: Target): string {
  const tokens = chordTokens(splitTabTags(lines(text)[from.line] ?? '').body);
  const tok = tokens[from.index];
  if (!tok) return text;
  const { text: without, removed } = editChord(text, from.line, from.index, null);
  const target = { ...to };
  if (removed !== null) {
    if (target.chordLine === removed) target.chordLine = null;
    else if (target.chordLine !== null && target.chordLine > removed) target.chordLine--;
    if (target.lyricLine > removed) target.lyricLine--;
  }
  return placeChord(without, target, tok.text);
}

// ---------------------------------------------------------------------------
// Inserting blocks

export const SECTIONS = ['Intro', 'Verse', 'Pre-Chorus', 'Chorus', 'Bridge', 'Solo', 'Interlude', 'Outro'];

/** Verse → "Verse 2" when there's already a Verse 1 (or a plain Verse). */
export function nextSectionName(text: string, base: string): string {
  if (base !== 'Verse') return base;
  const re = /^\s*\[Verse(?:\s+(\d+))?\]\s*$/gim;
  let n = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) n = Math.max(n, m[1] ? Number(m[1]) : 1);
  return n ? `Verse ${n + 1}` : 'Verse 1';
}

/** An empty tab staff, one line per string (high to low), from a tuning like "E A D G B E". */
export function tabTemplate(tuning: string, width = 24): string {
  const notes = tuning.trim() ? tuning.trim().split(/\s+/) : [];
  const strings = notes.length >= 4 && notes.length <= 8 ? [...notes].reverse() : ['e', 'B', 'G', 'D', 'A', 'E'];
  const pad = Math.max(...strings.map((s) => s.length));
  // Lowercase the top string when it shares a name with the bottom one (e/E), like most tabs.
  if (strings.length > 1 && strings[0] === strings[strings.length - 1]) strings[0] = strings[0].toLowerCase();
  return ['[tab]', ...strings.map((s) => s.padEnd(pad) + '|' + '-'.repeat(width) + '|'), '[/tab]'].join('\n');
}

/**
 * Where to put a block so it sits on lines of its own, after a blank line:
 * returns the text to insert at `pos` and where the caret goes (the line
 * after the block).
 */
export function blockInsertion(text: string, pos: number, block: string): { at: number; insert: string; caret: number } {
  const lineStart = text.lastIndexOf('\n', pos - 1) + 1;
  const nl = text.indexOf('\n', pos);
  const lineEnd = nl === -1 ? text.length : nl;
  const lineEmpty = text.slice(lineStart, lineEnd).trim() === '';
  // On an empty line: right there. Otherwise after the current line.
  const at = lineEmpty ? lineStart : lineEnd;
  const prevLine = text.slice(text.lastIndexOf('\n', lineStart - 2) + 1, Math.max(0, lineStart - 1));
  // A blank line before the block, unless it starts the text or follows one.
  const before = lineEmpty ? (lineStart === 0 || prevLine.trim() === '' ? '' : '\n') : '\n\n';
  const insert = before + block + '\n';
  return { at, insert, caret: at + insert.length };
}

// ---------------------------------------------------------------------------
// Highlighting (for the overlay behind the textarea)

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** HTML with the same characters as the text, chords and headers wrapped in spans. */
export function highlight(text: string): string {
  return (
    text
      .split('\n')
      .map((line) => {
        if (/^\s*\[(?!\/?tab\]|ch\])[^\]\[]{1,40}\]\s*$/.test(line)) return `<span class="h-sec">${esc(line)}</span>`;
        let out = '';
        let last = 0;
        const re = /\[ch\](.*?)\[\/ch\]|\[\/?tab\]/g;
        let m: RegExpExecArray | null;
        while ((m = re.exec(line))) {
          out += esc(line.slice(last, m.index));
          out +=
            m[1] !== undefined
              ? `<span class="h-tag">[ch]</span><span class="h-ch">${esc(m[1])}</span><span class="h-tag">[/ch]</span>`
              : `<span class="h-tag">${esc(m[0])}</span>`;
          last = m.index + m[0].length;
        }
        return out + esc(line.slice(last));
      })
      .join('\n') + '\n'
  );
}

// ---------------------------------------------------------------------------
// Chord suggestions

const ROOTS = ['C', 'C#', 'Db', 'D', 'D#', 'Eb', 'E', 'F', 'F#', 'Gb', 'G', 'G#', 'Ab', 'A', 'A#', 'Bb', 'B'];
const SUFFIXES = ['', 'm', '7', 'm7', 'maj7', 'sus4', 'sus2', 'add9', '7sus4', '6', 'm6', '9', 'm9', 'maj9', '5', 'dim', 'dim7', 'aug', 'm7b5', '11', '13', 'mmaj7'];

/** Every chord name the picker knows, roughly most common first. */
export const CHORD_VOCAB: string[] = SUFFIXES.flatMap((s) => ROOTS.map((r) => r + s));

/**
 * Chords for the picker's type-ahead: what was typed (if it's a chord), the
 * song's own chords, then the vocabulary, by prefix.
 */
export function suggestChords(query: string, songChords: string[], limit = 6): string[] {
  const q = query.trim();
  const out: string[] = [];
  const add = (c: string) => !out.includes(c) && out.push(c);
  if (!q) {
    songChords.forEach(add);
    return out.slice(0, limit);
  }
  // Match the root case-insensitively (people type "am"), the rest as typed.
  const norm = q[0].toUpperCase() + q.slice(1);
  const starts = (c: string) => c.startsWith(norm);
  // Exactly what was typed comes first, so Enter on "G" gives G, not the song's G7.
  if (looksLikeChord(norm)) add(norm);
  songChords.filter(starts).forEach(add);
  CHORD_VOCAB.filter(starts)
    .sort((a, b) => a.length - b.length)
    .forEach(add);
  return out.slice(0, limit);
}
