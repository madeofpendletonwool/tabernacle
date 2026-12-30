// A draft's words, looked at line by line: syllables and stresses, lines
// that should match (verse 1 against verse 2), the rhyme scheme, how each
// line might fit its bars, and gentle hints (well-worn rhymes, a word used
// a lot, is the title in the chorus). Runs in the lyric worker.

import { FUNCTION_WORDS, lineStresses, normalize, syllableCount, type Lexicon, type Pron } from './lexicon';
import { fitLine, meter, type Fit, type Meter } from './prosody';
import { compareAll, isRhyme, phrasePron, tokenize } from './rhyme';
import { syllabify, syllableTexts } from './syllabify';
import { CLICHE_PAIRS, CLICHE_PHRASES } from './cliches';

export interface SongInput {
  title: string;
  bpm: number;
  timeSig: string;
  sections: SectionInput[];
}

export interface SectionInput {
  id: string;
  kind: string;
  /** Its label ("Verse 2"). */
  label: string;
  /** Bars in its chord grid. */
  bars: number;
  lines: { text: string; chords: number[] }[];
}

export interface SylA {
  /** Index of its word in the line. */
  w: number;
  /** Column in the line of its vowel letter (the dot), and where its letters start and end. */
  col: number;
  start: number;
  end: number;
  stress: number;
  text: string;
}

export interface WordA {
  start: number;
  end: number;
  syl: number;
  guessed: boolean;
}

export interface MatchA {
  /** The other line's section and line (1-based), and its count. */
  label: string;
  line: number;
  syl: number;
  diff: number;
  /** 0 fine, 1 a little off (2), 2 off (3 or more). */
  level: number;
  /** Matched against a rhyming partner in the same section, not another section. */
  partner?: boolean;
}

export interface LineA {
  blank: boolean;
  syl: number;
  min: number;
  max: number;
  guessed: boolean;
  words: WordA[];
  syls: SylA[];
  match?: MatchA;
  /** Rhyme letter (A, B…), whether it's only a slant rhyme, and if anything else shares it. */
  rhyme?: { letter: string; slant: boolean; shared: boolean };
  fit?: Fit;
}

export interface Hint {
  id: string;
  kind: 'cliche' | 'repeat' | 'title' | 'same-word';
  text: string;
  /** Lines it's about (0-based, in the section). */
  lines?: number[];
}

export interface SectionA {
  id: string;
  lines: LineA[];
  scheme: string;
  hints: Hint[];
}

export interface SongA {
  sections: Record<string, SectionA>;
  hints: Hint[];
  /** Whether the title is sung in a chorus; null with no title or no chorus words. */
  titleInChorus: boolean | null;
  ms: number;
}

/** A slant rhyme counts in the scheme from this close (compare's score: 0.5–0.9). */
export const SCHEME_NEAR = 0.7;

const REPEATED_OK = new Set(['chorus', 'tag', 'outro', 'intro']);

interface Ending {
  word: string;
  /** Ways to hear the end of the line: the last word as itself, and the last words as a phrase. */
  prons: string[];
}

function lineInfo(lex: Lexicon, text: string): { line: LineA; ending: Ending | null; prons: Pron[] } {
  const toks = tokenize(text);
  const line: LineA = { blank: toks.length === 0, syl: 0, min: 0, max: 0, guessed: false, words: [], syls: [] };
  const prons: Pron[] = [];
  for (const t of toks) {
    const p = lex.pronounce(t.text);
    prons.push(p);
    const c = syllableCount(p);
    line.syl += c.n;
    line.min += c.min;
    line.max += c.max;
    line.guessed ||= p.guessed;
    line.words.push({ start: t.start, end: t.end, syl: c.n, guessed: p.guessed });
    const st = lineStresses(p);
    const lower = t.text.toLowerCase();
    const spans = syllabify(lower, c.n);
    const texts = syllableTexts(t.text, spans);
    spans.forEach((s, k) =>
      line.syls.push({ w: line.words.length - 1, col: t.start + s.nucleus, start: t.start + s.start, end: k + 1 < spans.length ? t.start + spans[k + 1].start : t.end, stress: st[k] ?? 0, text: texts[k] || t.text }),
    );
  }
  let ending: Ending | null = null;
  if (prons.length) {
    const last = prons[prons.length - 1];
    const options = [...last.prons.slice(0, 2)];
    // "hold me": the last stressed word carries the rhyme.
    if (prons.length >= 2 && FUNCTION_WORDS.has(last.word)) options.push(phrasePron(prons.slice(-2)));
    ending = { word: last.word, prons: options.filter(Boolean) };
  }
  return { line, ending, prons };
}

export function analyzeSong(lex: Lexicon, song: SongInput): SongA {
  const t0 = performance.now();
  const m = meter(song.timeSig, song.bpm);
  const out: SongA = { sections: {}, hints: [], titleInChorus: null, ms: 0 };
  const byKind = new Map<string, SectionA[]>();
  const labels = new Map<string, string>();

  for (const sec of song.sections) {
    const a = analyzeSection(lex, sec, m);
    out.sections[sec.id] = a;
    labels.set(sec.id, sec.label);
    if (a.lines.some((l) => !l.blank)) byKind.set(sec.kind, [...(byKind.get(sec.kind) ?? []), a]);
  }

  // Lines that should match: the same line in the section of the same kind before (or, for the first, after).
  for (const list of byKind.values()) {
    if (list.length < 2) continue;
    list.forEach((a, k) => {
      const other = list[k === 0 ? 1 : k - 1];
      const mine = a.lines.filter((l) => !l.blank);
      const theirs = other.lines.filter((l) => !l.blank);
      mine.forEach((l, j) => {
        const o = theirs[j];
        if (!o) return;
        const diff = l.syl - o.syl;
        const overlap = l.min <= o.max && o.min <= l.max;
        const level = overlap && Math.abs(diff) <= 3 ? 0 : Math.abs(diff) >= 3 ? 2 : Math.abs(diff) === 2 ? 1 : 0;
        l.match = { label: labels.get(other.id) ?? '', line: j + 1, syl: o.syl, diff, level };
      });
    });
  }

  // The title in a chorus?
  const title = normalizeText(song.title);
  const choruses = song.sections.filter((s) => s.kind === 'chorus' && s.lines.some((l) => l.text.trim()));
  if (title && title !== 'untitled idea' && choruses.length) {
    const found = choruses.some((s) => normalizeText(s.lines.map((l) => l.text).join(' ')).includes(title));
    out.titleInChorus = found;
    if (!found) out.hints.push({ id: 'title:' + title, kind: 'title', text: `“${song.title.trim()}” isn't sung in the chorus. The title usually is: it's what people remember.` });
  }
  out.ms = performance.now() - t0;
  return out;
}

function normalizeText(s: string): string {
  return tokenize(s.toLowerCase())
    .map((t) => normalize(t.text))
    .join(' ');
}

function analyzeSection(lex: Lexicon, sec: SectionInput, m: Meter): SectionA {
  const infos = sec.lines.map((l) => lineInfo(lex, l.text));
  const lines = infos.map((x) => x.line);
  const a: SectionA = { id: sec.id, lines, scheme: '', hints: [] };

  // ---- rhyme scheme: each line against the ones before it ----
  const letters: { letter: string; slant: boolean }[] = [];
  const groups: number[][] = [];
  const groupOf: number[] = [];
  const endings = infos.map((x) => x.ending);
  infos.forEach((x, i) => {
    if (x.line.blank || !x.ending) return;
    let best = -1;
    let bestScore = 0;
    let slant = false;
    for (let j = i - 1; j >= 0 && j >= i - 6; j--) {
      const e = endings[j];
      if (!e || lines[j].blank) continue;
      const mt = e.word === x.ending.word ? { kind: 'identical' as const, score: 0.95 } : compareAll(x.ending.prons, e.prons);
      // For the scheme, slant rhymes have to be close ("time"/"mind"), and both closed (not "night"/"sky").
      if (!isRhyme(mt) || (mt.kind === 'near' && (mt.score < SCHEME_NEAR || ('open' in mt && mt.open)))) continue;
      // Nearer lines win ties; a perfect rhyme beats a slant one.
      const score = mt.score - (i - j) * 0.01;
      if (score > bestScore) {
        bestScore = score;
        best = j;
        slant = mt.kind === 'near';
      }
    }
    let g: number;
    if (best >= 0) {
      g = groupOf[best];
      groups[g].push(i);
    } else {
      g = groups.length;
      groups.push([i]);
    }
    groupOf[i] = g;
    letters[i] = { letter: String.fromCharCode(65 + (g % 26)), slant };
  });
  infos.forEach((x, i) => {
    if (letters[i]) x.line.rhyme = { ...letters[i], shared: groups[groupOf[i]].length > 1 };
  });
  a.scheme = lines.map((l) => l.rhyme?.letter ?? '').join('');

  // ---- lines in a section on its own: rhyming partners usually match in length ----
  for (const grp of groups) {
    for (let k = 1; k < grp.length; k++) {
      const l = lines[grp[k]];
      const o = lines[grp[k - 1]];
      const diff = l.syl - o.syl;
      if (Math.abs(diff) >= 3) l.match = { label: sec.label, line: grp[k - 1] + 1, syl: o.syl, diff, level: 1, partner: true };
    }
  }

  // ---- fit to the bars ----
  const sung = lines.filter((l) => !l.blank).length;
  const barsPer = sec.bars > 0 && sung ? sec.bars / sung : 2;
  infos.forEach((x, i) => {
    const l = x.line;
    if (l.blank) return;
    // A chord sits on the syllable under it (or the next one, over a space).
    const anchors = sec.lines[i].chords.map((at) => l.syls.findIndex((s) => s.end > at));
    const wordText = (k: number) => sec.lines[i].text.slice(l.words[k].start, l.words[k].end);
    l.fit = fitLine({ syls: l.syls.map((s) => ({ stress: s.stress, text: s.text, word: wordText(s.w) })), anchors, bars: barsPer, meter: m });
  });

  // ---- hints ----
  const repeatable = REPEATED_OK.has(sec.kind);
  for (const grp of groups) {
    for (let k = 1; k < grp.length; k++) {
      const wa = endings[grp[k - 1]]?.word ?? '';
      const wb = endings[grp[k]]?.word ?? '';
      const pair = [wa, wb].sort().join('/');
      if (CLICHE_PAIRS.has(pair)) {
        a.hints.push({ id: `cliche:${pair}`, kind: 'cliche', text: `${wa} / ${wb} is a well-worn rhyme: fine if you mean it, or try a fresher one`, lines: [grp[k - 1], grp[k]] });
      } else if (wa === wb && !repeatable) {
        a.hints.push({ id: `same:${wa}`, kind: 'same-word', text: `“${wa}” rhymes with itself (lines ${grp[k - 1] + 1} and ${grp[k] + 1})`, lines: [grp[k - 1], grp[k]] });
      }
    }
  }
  const text = sec.lines.map((l) => l.text.toLowerCase().replace(/[\u2018\u2019]/g, "'")).join('\n');
  for (const ph of CLICHE_PHRASES) {
    if (!text.includes(ph)) continue;
    const ls = sec.lines.map((l, i) => (l.text.toLowerCase().includes(ph) ? i : -1)).filter((i) => i >= 0);
    a.hints.push({ id: `phrase:${ph}`, kind: 'cliche', text: `“${ph}” is a stock phrase: is there a way to say it that's yours?`, lines: ls });
  }
  if (!repeatable) {
    const counts = new Map<string, number[]>();
    infos.forEach((x, i) => {
      for (const p of x.prons) {
        if (p.word.length < 3 || FUNCTION_WORDS.has(p.word)) continue;
        counts.set(p.word, [...(counts.get(p.word) ?? []), i]);
      }
    });
    for (const [w, ls] of counts) {
      if (ls.length >= 3) a.hints.push({ id: `repeat:${w}`, kind: 'repeat', text: `“${w}” comes ${ls.length} times in this section`, lines: [...new Set(ls)] });
    }
  }
  return a;
}
