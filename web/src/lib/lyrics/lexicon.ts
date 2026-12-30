// Looking words up: the pronouncing dictionary first, then what can be
// worked out from it (numbers, hyphenated words, "-in'" for "-ing",
// endings on a known stem), then a guess from the spelling (lts.ts).

import { RARE_TIER, type DictData } from './codec';
import { guessPron } from './lts';
import { stresses, sym, symName, vowelCount, withStress } from './phones';

export type How = 'dict' | 'stem' | 'parts' | 'number' | 'guess';

export interface Pron {
  word: string;
  /** Encoded pronunciations, the usual one first. */
  prons: string[];
  tier: number;
  how: How;
  /** Not in the dictionary as such: worked out, or a guess from the spelling. */
  guessed: boolean;
}

/** Short words that go unstressed in a line ("the", "of", "and", "my"…). */
export const FUNCTION_WORDS = new Set(
  `a an the and or but nor so yet if as than then that this these those of to in on at by for from with into onto
  upon off out up down over via is am are was were be been being it its it's i i'm i'd i'll i've me my mine you
  your you're you'd you'll you've he him his he's she her hers she's we us our we're they them their they're
  there's do does did can could will would shall should may might must has have had just not no nor oh o
  'cause cause 'til til till 'em em a' o' some what who whom whose which when where while how why`
    .split(/\s+/)
    .filter(Boolean),
);

const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

/** A number as words ("1999" → "nineteen ninety nine", "101" → "one hundred one"). */
export function numberWords(n: number): string[] {
  if (!Number.isFinite(n) || n < 0) return [];
  if (n < 20) return [ONES[n]];
  if (n < 100) return [TENS[Math.floor(n / 10)], ...(n % 10 ? [ONES[n % 10]] : [])];
  // Years the way they're sung: 1999, 1969, 2020 (but 2000–2009 as "two thousand…").
  if (n >= 1100 && n < 2000 && n % 100 !== 0) return [...numberWords(Math.floor(n / 100)), ...(n % 100 < 10 ? ['oh'] : []), ...numberWords(n % 100)];
  if (n >= 2010 && n < 2100) return [...numberWords(Math.floor(n / 100)), ...numberWords(n % 100)];
  if (n < 1000) return [ONES[Math.floor(n / 100)], 'hundred', ...(n % 100 ? numberWords(n % 100) : [])];
  if (n < 1_000_000) return [...numberWords(Math.floor(n / 1000)), 'thousand', ...(n % 1000 ? numberWords(n % 1000) : [])];
  return [...numberWords(Math.floor(n / 1_000_000)), 'million', ...(n % 1_000_000 ? numberWords(n % 1_000_000) : [])];
}

/** A word as the dictionary spells it: lower case, straight apostrophes, no quotes round it. */
export function normalize(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[\u2018\u2019\u02bc`]/g, "'")
    .replace(/^[^a-z0-9']+|[^a-z0-9']+$/g, '');
}

const s = (n: string, stress = 0) => sym(n, stress);
const lastPh = (p: string) => symName(p[p.length - 1] ?? '');
const VOICELESS = new Set(['P', 'T', 'K', 'F', 'TH']);
const SIBILANT = new Set(['S', 'Z', 'SH', 'ZH', 'CH', 'JH']);

function plural(p: string) {
  const l = lastPh(p);
  return p + (SIBILANT.has(l) ? s('IH') + s('Z') : VOICELESS.has(l) ? s('S') : s('Z'));
}
function past(p: string) {
  const l = lastPh(p);
  return p + (l === 'T' || l === 'D' ? s('IH') + s('D') : VOICELESS.has(l) || l === 'S' || l === 'SH' || l === 'CH' ? s('T') : s('D'));
}

// Endings to try on a known stem: [ending, how the stem may be spelt, what's added].
type Suffix = { end: string; stems: (b: string) => string[]; add: (p: string) => string };
const undouble = (b: string) => (b.length > 2 && b[b.length - 1] === b[b.length - 2] ? [b.slice(0, -1)] : []);
const SUFFIXES: Suffix[] = [
  { end: "'s", stems: (b) => [b], add: plural },
  { end: "s'", stems: (b) => [b], add: plural },
  { end: "'ll", stems: (b) => [b], add: (p) => p + s('L') },
  { end: "'re", stems: (b) => [b], add: (p) => p + s('ER') },
  { end: "'ve", stems: (b) => [b], add: (p) => p + s('V') },
  { end: "'d", stems: (b) => [b], add: (p) => p + s('D') },
  { end: "n't", stems: (b) => [b], add: (p) => p + s('AH') + s('N') + s('T') },
  { end: 'ies', stems: (b) => [b + 'y'], add: (p) => p + s('Z') },
  { end: 'ied', stems: (b) => [b + 'y'], add: (p) => p + s('D') },
  { end: 'es', stems: (b) => [b, b + 'e'], add: plural },
  { end: 's', stems: (b) => [b], add: plural },
  { end: 'ed', stems: (b) => [b, b + 'e', ...undouble(b)], add: past },
  { end: 'd', stems: (b) => [b], add: past },
  { end: 'ing', stems: (b) => [b, b + 'e', ...undouble(b)], add: (p) => p + s('IH') + s('NG') },
  { end: "in'", stems: (b) => [b, b + 'e', ...undouble(b)], add: (p) => p + s('IH') + s('N') },
  { end: 'er', stems: (b) => [b, b + 'e', ...undouble(b)], add: (p) => p + s('ER') },
  { end: 'est', stems: (b) => [b, b + 'e', ...undouble(b)], add: (p) => p + s('AH') + s('S') + s('T') },
  { end: 'ly', stems: (b) => [b, b + 'le'], add: (p) => p + s('L') + s('IY') },
  { end: 'ness', stems: (b) => [b, b.endsWith('i') ? b.slice(0, -1) + 'y' : b], add: (p) => p + s('N') + s('AH') + s('S') },
  { end: 'less', stems: (b) => [b], add: (p) => p + s('L') + s('AH') + s('S') },
  { end: 'ful', stems: (b) => [b], add: (p) => p + s('F') + s('AH') + s('L') },
  { end: 'ment', stems: (b) => [b], add: (p) => p + s('M') + s('AH') + s('N') + s('T') },
  { end: 'y', stems: (b) => [b, b + 'e', ...undouble(b)], add: (p) => p + s('IY') },
];

export class Lexicon {
  readonly data: DictData;
  readonly index = new Map<string, number>();

  constructor(data: DictData) {
    this.data = data;
    for (let i = 0; i < data.words.length; i++) this.index.set(data.words[i], i);
  }

  get size() {
    return this.data.words.length;
  }

  has(word: string) {
    return this.index.has(word);
  }

  /** Straight from the dictionary, or null. */
  entry(word: string): { prons: string[]; tier: number } | null {
    const i = this.index.get(word);
    if (i === undefined) return null;
    return { prons: this.data.prons[i].split(','), tier: this.data.tiers[i] };
  }

  tierOf(word: string): number {
    const i = this.index.get(word);
    return i === undefined ? RARE_TIER : this.data.tiers[i];
  }

  pronounce(raw: string): Pron {
    const word = normalize(raw);
    return this.cached(word);
  }

  private cache = new Map<string, Pron>();
  private cached(word: string): Pron {
    let p = this.cache.get(word);
    if (!p) {
      p = this.work(word, 0);
      if (this.cache.size > 20000) this.cache.clear();
      this.cache.set(word, p);
    }
    return p;
  }

  private work(word: string, depth: number): Pron {
    const e = this.entry(word);
    if (e) return { word, prons: e.prons, tier: e.tier, how: 'dict', guessed: false };
    if (!word) return { word, prons: [], tier: RARE_TIER, how: 'guess', guessed: true };
    // 'cause, goin', 'em, rock'n'roll
    const bare = word.replace(/^'+|'+$/g, '');
    if (bare !== word && bare) {
      if (word.endsWith("in'") && this.entry(bare + 'g')) {
        const ps = this.entry(bare + 'g')!.prons.map((p) => (p.endsWith(s('NG')) ? p.slice(0, -1) + s('N') : p));
        return { word, prons: ps, tier: this.tierOf(bare + 'g'), how: 'stem', guessed: false };
      }
      const b = this.entry(bare);
      if (b) return { word, prons: b.prons, tier: b.tier, how: 'dict', guessed: false };
    }
    // Numbers: "21", "1999", "4th" (as its number).
    const num = /^(\d+)(?:st|nd|rd|th|s)?$/.exec(word);
    if (num) {
      const parts = numberWords(Number(num[1]));
      const p = this.join(parts, depth);
      if (p) return { word, prons: [p.pron], tier: 0, how: 'number', guessed: p.guessed };
    }
    // Hyphenated or run together with a slash: each part.
    if (/[-/]/.test(word)) {
      const parts = word.split(/[-/]+/).filter(Boolean);
      const p = this.join(parts, depth);
      if (p) return { word, prons: [p.pron], tier: Math.max(...parts.map((x) => this.tierOf(x))), how: 'parts', guessed: p.guessed };
    }
    if (depth < 2) {
      for (const suf of SUFFIXES) {
        if (!word.endsWith(suf.end) || word.length - suf.end.length < 2) continue;
        const base = word.slice(0, -suf.end.length);
        for (const stem of suf.stems(base)) {
          const e2 = this.entry(stem);
          if (e2) return { word, prons: e2.prons.map(suf.add), tier: Math.min(RARE_TIER, e2.tier + 1), how: 'stem', guessed: true };
        }
      }
    }
    // Two words run together ("heartbreakers"): the longest known first part.
    if (depth < 1 && /^[a-z]{6,}$/.test(word)) {
      for (let k = word.length - 3; k >= 3; k--) {
        const a = word.slice(0, k);
        const ea = this.entry(a);
        if (!ea || ea.tier > 5) continue;
        const b = this.work(word.slice(k), depth + 1);
        if (b.how === 'guess' || b.tier > 5) continue;
        const p = this.join([a, word.slice(k)], depth);
        if (p) return { word, prons: [p.pron], tier: Math.max(ea.tier, b.tier), how: 'parts', guessed: true };
      }
    }
    const g = guessPron(word);
    return { word, prons: g ? [g] : [], tier: RARE_TIER, how: 'guess', guessed: true };
  }

  private join(parts: string[], depth: number): { pron: string; guessed: boolean } | null {
    if (!parts.length) return null;
    let pron = '';
    let guessed = false;
    for (const part of parts) {
      const p = this.work(part, depth + 1);
      if (!p.prons.length) return null;
      // Each part keeps its own stress; a one-syllable part is stressed.
      const first = p.prons[0];
      pron += vowelCount(first) === 1 && !FUNCTION_WORDS.has(part) ? withStress(first, 1) : first;
      guessed ||= p.guessed;
    }
    return { pron, guessed };
  }
}

/** Syllables in a word: the usual pronunciation's, and the range over all of them. */
export function syllableCount(p: Pron): { n: number; min: number; max: number } {
  if (!p.prons.length) return { n: 0, min: 0, max: 0 };
  const counts = p.prons.map(vowelCount);
  return { n: counts[0], min: Math.min(...counts), max: Math.max(...counts) };
}

/**
 * Each syllable's stress as sung in a line: one-syllable function words go
 * unstressed, other one-syllable words are stressed.
 */
export function lineStresses(p: Pron, pron = p.prons[0] ?? ''): number[] {
  const st = stresses(pron);
  if (st.length === 1) return [FUNCTION_WORDS.has(p.word) ? 0 : 1];
  return st;
}

/** The encoded pronunciation with one-syllable function words unstressed (for phrases). */
export function inLine(p: Pron, pron = p.prons[0] ?? ''): string {
  if (vowelCount(pron) !== 1) return pron;
  return withStress(pron, FUNCTION_WORDS.has(p.word) ? 0 : 1);
}
