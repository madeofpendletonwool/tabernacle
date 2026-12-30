// Lyrics with chords on syllables: putting a chord over a character,
// sliding it along, keeping chords in place while the words are edited,
// and reading pasted "chords over lyrics" text (through tabparse, as the
// reader does).

import { parseTab, type Token } from '../tabparse';
import { blankBar } from './grid';
import { cleanChord } from './grid';
import { chordLine } from './content';
import type { LyricChord, LyricLine, SectionKind } from './types';

const MAX_AT = 300;

const sorted = (cs: LyricChord[]) => [...cs].sort((a, b) => a.at - b.at);

/** Puts a chord over character `at` (a chord already there is replaced). */
export function attachChord(line: LyricLine, at: number, chord: string): LyricLine {
  const pos = Math.max(0, Math.min(MAX_AT, Math.round(at)));
  return {
    text: line.text,
    chords: sorted([...line.chords.filter((c) => c.at !== pos), { at: pos, chord }]),
  };
}

/** Slides chord i to another character (it replaces one already there). */
export function moveChord(line: LyricLine, i: number, at: number): LyricLine {
  const c = line.chords[i];
  if (!c) return line;
  const pos = Math.max(0, Math.min(MAX_AT, Math.round(at)));
  const rest = line.chords.filter((_, k) => k !== i && line.chords[k].at !== pos);
  return {
    text: line.text,
    chords: sorted([...rest, { at: pos, chord: c.chord }]),
  };
}

export function removeChord(line: LyricLine, i: number): LyricLine {
  return { text: line.text, chords: line.chords.filter((_, k) => k !== i) };
}

/**
 * New words for a line, keeping each chord over the same letter: the
 * change is found as the part between the common start and end; chords after
 * it move by the length difference, chords inside it stay where it starts.
 */
export function editText(line: LyricLine, text: string): LyricLine {
  const a = line.text;
  if (a === text) return line;
  let p = 0;
  while (p < a.length && p < text.length && a[p] === text[p]) p++;
  let s = 0;
  while (s < a.length - p && s < text.length - p && a[a.length - 1 - s] === text[text.length - 1 - s]) s++;
  const oldEnd = a.length - s; // end of the changed part in the old text
  const delta = text.length - a.length;
  const chords = line.chords.map((c) => {
    if (c.at >= oldEnd && c.at > p) return { at: Math.min(MAX_AT, c.at + delta), chord: c.chord };
    if (c.at > p && c.at < oldEnd)
      return {
        at: Math.min(c.at, p + Math.max(0, text.length - p - s)),
        chord: c.chord,
      };
    return c;
  });
  return { text, chords: dedupe(chords) };
}

function dedupe(cs: LyricChord[]): LyricChord[] {
  const seen = new Set<number>();
  const out: LyricChord[] = [];
  for (const c of sorted(cs)) {
    let at = c.at;
    while (seen.has(at)) at++;
    seen.add(at);
    out.push({ at, chord: c.chord });
  }
  return out;
}

/** Splits a line at a character (Enter): chords go with their words. */
export function splitLine(line: LyricLine, at: number): [LyricLine, LyricLine] {
  return [
    {
      text: line.text.slice(0, at).replace(/ +$/, ''),
      chords: line.chords.filter((c) => c.at < at),
    },
    {
      text: line.text.slice(at).replace(/^ +/, ''),
      chords: line.chords
        .filter((c) => c.at >= at)
        .map((c) => ({
          at: Math.max(0, c.at - at - lead(line.text.slice(at))),
          chord: c.chord,
        })),
    },
  ];
}
const lead = (s: string) => s.length - s.replace(/^ +/, '').length;

/** Joins a line onto the one before (Backspace at its start). */
export function joinLines(a: LyricLine, b: LyricLine): LyricLine {
  const gap = a.text && b.text ? ' ' : '';
  const off = a.text.length + gap.length;
  return {
    text: a.text + gap + b.text,
    chords: dedupe([...a.chords, ...b.chords.map((c) => ({ at: c.at + off, chord: c.chord }))]),
  };
}

/**
 * Chords typed inline, ChordPro style: "Hold [G]on to the [Am]night" →
 * the words, with G over "on" and Am over "night". Anything in brackets
 * that isn't a chord stays as typed.
 */
export function inlineChords(line: LyricLine): LyricLine {
  if (!line.text.includes('[')) return line;
  let text = '';
  const chords = [...line.chords];
  let last = 0;
  const re = /\[([^\]\s[]{1,16})\]/g;
  let m: RegExpExecArray | null;
  let found = false;
  while ((m = re.exec(line.text))) {
    const c = cleanChord(m[1]);
    if (!c) continue;
    found = true;
    text += line.text.slice(last, m.index);
    // Chords past this point shift left by the marker's length.
    const cut = text.length;
    for (const x of chords) if (x.at > cut) x.at = Math.max(cut, x.at - m[0].length);
    chords.push({ at: cut, chord: c });
    last = m.index + m[0].length;
  }
  if (!found) return line;
  text += line.text.slice(last);
  return { text, chords: dedupe(chords) };
}

/** A tabparse chord/lyric pair as a line (chord columns are character positions). */
export function lineFromPair(tokens: Token[], lyric: string): LyricLine {
  return {
    text: lyric.replace(/\s+$/, ''),
    chords: tokens.filter((t) => t.chord && t.text).map((t) => ({ at: t.col, chord: t.text })),
  };
}

/** Lines as the song text has them: the chord line ([ch] markup) over the words. */
export function linesMarkup(lines: LyricLine[]): string {
  const out: string[] = [];
  for (const l of lines) {
    if (l.chords.length) out.push(chordLine(l.chords));
    if (l.text.trim() !== '' || !l.chords.length) out.push(l.text);
  }
  return out.join('\n');
}

/** Lines as plain "chords over lyrics" text (for copying out). */
export function linesPlain(lines: LyricLine[]): string {
  return linesMarkup(lines).replace(/\[ch\](.*?)\[\/ch\]/g, '$1');
}

export function kindFromLabel(label: string): SectionKind {
  const l = label.toLowerCase().replace(/[^a-z]/g, '');
  if (l.startsWith('pre')) return 'prechorus';
  if (l.startsWith('chorus') || l.startsWith('refrain') || l.startsWith('hook')) return 'chorus';
  if (l.startsWith('verse')) return 'verse';
  if (l.startsWith('bridge') || l.startsWith('middle')) return 'bridge';
  if (l.startsWith('intro')) return 'intro';
  if (l.startsWith('outro') || l.startsWith('ending') || l.startsWith('coda')) return 'outro';
  if (l.startsWith('solo') || l.startsWith('lead')) return 'solo';
  if (l.startsWith('interlude') || l.startsWith('instrumental') || l.startsWith('break')) return 'interlude';
  if (l.startsWith('tag')) return 'tag';
  return 'other';
}

export interface PastedSection {
  name: string;
  kind: SectionKind;
  chords: string[][];
  lyrics: LyricLine[];
}

/**
 * Pasted text: plain "chords over lyrics" (or UG markup), cut into sections
 * at "[Verse]"-style headers. Chord-only lines become bars (a chord a bar);
 * chord lines over words become lyric lines with chords on the letters.
 */
export function parsePasted(text: string, n: number): PastedSection[] {
  const blocks = parseTab(text, text.includes('[ch]') ? 'ug' : 'text');
  const out: PastedSection[] = [];
  let cur: PastedSection | null = null;
  const ensure = () => {
    if (!cur) {
      cur = { name: '', kind: 'verse', chords: [], lyrics: [] };
      out.push(cur);
    }
    return cur;
  };
  for (const b of blocks) {
    switch (b.kind) {
      case 'section':
        cur = {
          name: b.label.replace(/\s*x\s*\d+\s*$/i, ''),
          kind: kindFromLabel(b.label),
          chords: [],
          lyrics: [],
        };
        out.push(cur);
        break;
      case 'pair':
        ensure().lyrics.push(lineFromPair(b.tokens, b.lyric));
        break;
      case 'chords':
        for (const t of b.tokens) {
          if (!t.chord || !t.text) continue;
          const bar = blankBar(n);
          bar[0] = t.text;
          ensure().chords.push(bar);
        }
        break;
      case 'text':
        ensure().lyrics.push({ text: b.text, chords: [] });
        break;
      case 'blank': {
        const c = ensure();
        if (c.lyrics.length && c.lyrics[c.lyrics.length - 1].text !== '') c.lyrics.push({ text: '', chords: [] });
        break;
      }
      default:
        break;
    }
  }
  for (const s of out) while (s.lyrics.length && s.lyrics[s.lyrics.length - 1].text === '' && !s.lyrics[s.lyrics.length - 1].chords.length) s.lyrics.pop();
  return out.filter((s) => s.name || s.chords.length || s.lyrics.length);
}

/**
 * Keys for lines shown one per row, when the lines change: by position for
 * one's own edits (`ours`), else each line keeps the key it had wherever it
 * is now; a reworded one keeps its place's.
 */
export function rekey(was: string[], keys: number[], now: string[], ours: boolean, fresh: () => number): number[] {
  if (ours || was.length === 0) return now.map((_, i) => keys[i] ?? fresh());
  let a = 0;
  while (a < was.length && a < now.length && was[a] === now[a]) a++;
  let z = 0;
  while (z < was.length - a && z < now.length - a && was[was.length - 1 - z] === now[now.length - 1 - z]) z++;
  const [m, n] = [was.length - a - z, now.length - a - z];
  const mid: (number | undefined)[] = Array(n).fill(undefined);
  if (m === n) for (let i = 0; i < n; i++) mid[i] = keys[a + i];
  else {
    // Longest run of lines in common.
    const l = Array.from({ length: m + 1 }, () => Array<number>(n + 1).fill(0));
    for (let i = m - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--) l[i][j] = was[a + i] === now[a + j] ? l[i + 1][j + 1] + 1 : Math.max(l[i + 1][j], l[i][j + 1]);
    for (let i = 0, j = 0; i < m && j < n; )
      if (was[a + i] === now[a + j]) mid[j++] = keys[a + i++];
      else if (l[i + 1][j] >= l[i][j + 1]) i++;
      else j++;
  }
  return [...keys.slice(0, a), ...mid.map((k) => k ?? fresh()), ...(z ? keys.slice(was.length - z) : [])];
}
