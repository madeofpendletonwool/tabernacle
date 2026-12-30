// Rhymes, from pronunciations (encoded, codec.ts):
//
// - perfect: the same sounds from the last stressed vowel on ("fire" /
//   "desire": AY-ER). "identical" when the consonant before it is the same
//   too ("leave"/"believe"): a rhyme, but a weak one.
// - near (slant): the same vowels from there, consonants that sound alike
//   (voiced/voiceless pairs, the nasals; one added or dropped at the end):
//   "time"/"mind", "love"/"enough", "see"/"seed".
// - assonance: the same vowels, other consonants ("fire"/"tiger").
// - consonance: the same consonants after other vowels ("fire"/"four").
// - multi-syllable: matched from the stressed vowel before the last one,
//   across words: "fire away" / "higher day" (AY-ER … EY), and "lonely" /
//   "phone me".

import { RARE_TIER } from './codec';
import { FUNCTION_WORDS, inLine, normalize, syllableCount, type Lexicon, type Pron } from './lexicon';
import { consonantSimilarity, consonantsOf, isVowelAt, lastStress, prevStress, stressAt, strip, sym, vowelCount, vowelsOf } from './phones';
import { decodePron } from './codec';
import { syllabify, syllableTexts } from './syllabify';

export type RhymeKind = 'perfect' | 'identical' | 'near' | 'assonance' | 'consonance' | 'none';
export type GroupKind = 'perfect' | 'near' | 'multi' | 'assonance' | 'consonance';

const RANK: Record<RhymeKind, number> = { perfect: 5, identical: 4, near: 3, assonance: 2, consonance: 1, none: 0 };

export interface Match {
  kind: RhymeKind;
  score: number;
  /** A near rhyme where one ends open and the other on a consonant ("sky"/"night"). */
  open?: boolean;
}
const NONE: Match = { kind: 'none', score: 0 };

const onset = (p: string, i: number) => (i > 0 && !isVowelAt(p, i - 1) ? p[i - 1] : '');

/** How two pronunciations rhyme (one each). */
export function compare(a: string, b: string): Match {
  const ia = lastStress(a);
  const ib = lastStress(b);
  if (ia < 0 || ib < 0) return NONE;
  const ta = strip(a.slice(ia));
  const tb = strip(b.slice(ib));
  if (ta === tb) return onset(a, ia) === onset(b, ib) ? { kind: 'identical', score: 0.9 } : { kind: 'perfect', score: 1 };
  const va = vowelsOf(ta);
  const vb = vowelsOf(tb);
  const ca = consonantsOf(ta);
  const cb = consonantsOf(tb);
  if (va === vb) {
    const sim = consonantSimilarity(ca, cb);
    if (sim < 0.5) return { kind: 'assonance', score: 0.3 + 0.2 * sim };
    return !ca !== !cb ? { kind: 'near', score: 0.5 + 0.4 * sim, open: true } : { kind: 'near', score: 0.5 + 0.4 * sim };
  }
  if (ca && ca === cb) return { kind: 'consonance', score: 0.3 };
  return NONE;
}

/** The best match over each word's pronunciations. */
export function compareAll(a: string[], b: string[]): Match {
  let best = NONE;
  for (const x of a.slice(0, 3))
    for (const y of b.slice(0, 3)) {
      const m = compare(x, y);
      if (RANK[m.kind] > RANK[best.kind] || (m.kind === best.kind && m.score > best.score)) best = m;
    }
  return best;
}

export const isRhyme = (m: Match) => m.kind === 'perfect' || m.kind === 'identical' || m.kind === 'near';

// ---- words in text ----

export { tokenize, type Token } from './tokens';
import { tokenize } from './tokens';

/**
 * A phrase's pronunciation as one string (one-syllable function words
 * unstressed, other one-syllable words stressed), or one word's own.
 */
export function phrasePron(prons: Pron[]): string {
  if (prons.length === 1) return prons[0].prons[0] ?? '';
  return prons.map((p) => inLine(p)).join('');
}

// ---- the index ----

const ELIGIBLE = /^[a-z]+(?:'(?:t|re|ve|ll|d|m))?$/;
// Never offered: articles, and abbreviations the dictionary spells as words.
const SKIP = new Set(['a', 'an', 'the', 're', 'pi']);

export class RhymeIndex {
  readonly byTail = new Map<string, number[]>();
  readonly byVowels = new Map<string, number[]>();
  readonly byCons = new Map<string, number[]>();
  readonly byMulti = new Map<string, number[]>();
  readonly syl: Uint8Array;
  readonly lex: Lexicon;
  readonly ms: number;

  constructor(lex: Lexicon) {
    const t0 = performance.now();
    this.lex = lex;
    const { words, prons } = lex.data;
    this.syl = new Uint8Array(words.length);
    const add = (m: Map<string, number[]>, k: string, i: number) => {
      const l = m.get(k);
      if (!l) m.set(k, [i]);
      else if (l[l.length - 1] !== i) l.push(i);
    };
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      if (!ELIGIBLE.test(w) || SKIP.has(w)) continue;
      const ps = prons[i].split(',');
      this.syl[i] = vowelCount(ps[0]);
      for (const p of ps.slice(0, 2)) {
        const li = lastStress(p);
        // Only stressed endings ("the" as DH AH0 rhymes with nothing).
        if (li < 0 || stressAt(p, li) === 0) continue;
        const tail = strip(p.slice(li));
        add(this.byTail, tail, i);
        add(this.byVowels, vowelsOf(tail), i);
        const c = consonantsOf(tail);
        if (c) add(this.byCons, c, i);
        const pi = prevStress(p);
        if (pi >= 0) add(this.byMulti, vowelsOf(strip(p.slice(pi))), i);
      }
    }
    this.ms = performance.now() - t0;
  }

  prons(i: number) {
    return this.lex.data.prons[i].split(',');
  }
}

// ---- looking rhymes up ----

export interface Hit {
  w: string;
  syl: number;
  tier: number;
  score: number;
  identical?: boolean;
}

export interface RhymeGroup {
  kind: GroupKind;
  total: number;
  bySyl: { syl: number; hits: Hit[] }[];
}

export interface WordInfo {
  word: string;
  arpabet: string[];
  syllables: number;
  min: number;
  max: number;
  stress: number[];
  /** The syllables' letters ("re", "mem", "ber"). */
  parts: string[];
  guessed: boolean;
  how: Pron['how'];
  tier: number;
}

export interface RhymeResult {
  query: string;
  words: WordInfo[];
  /** The rhyming part, in ARPAbet ("AY ER"). */
  tail: string;
  guessed: boolean;
  groups: RhymeGroup[];
}

export const COMMON_TIER = 3;

export function wordInfo(lex: Lexicon, raw: string): WordInfo {
  const p = lex.pronounce(raw);
  const c = syllableCount(p);
  const pron = p.prons[0] ?? '';
  const stress = [];
  for (let i = 0; i < pron.length; i++) if (isVowelAt(pron, i)) stress.push((pron.charCodeAt(i) - 48) % 3);
  const word = normalize(raw);
  return {
    word,
    arpabet: p.prons.map(decodePron),
    syllables: c.n,
    min: c.min,
    max: c.max,
    stress,
    parts: syllableTexts(word, syllabify(word, c.n)),
    guessed: p.guessed,
    how: p.how,
    tier: p.tier,
  };
}

export interface RhymeOptions {
  common?: boolean;
  /** Per group. */
  limit?: number;
}

export function findRhymes(idx: RhymeIndex, text: string, opts: RhymeOptions = {}): RhymeResult {
  const lex = idx.lex;
  const toks = tokenize(text).slice(-4);
  const maxTier = opts.common === false ? RARE_TIER : COMMON_TIER;
  const limit = opts.limit ?? 60;
  const prons = toks.map((t) => lex.pronounce(t.text));
  const own = new Set(prons.map((p) => p.word));
  const words = toks.map((t) => wordInfo(lex, t.text));
  const empty: RhymeResult = { query: text.trim(), words, tail: '', guessed: prons.some((p) => p.guessed), groups: [] };
  if (!prons.length || prons.some((p) => !p.prons.length)) return empty;
  const variants = prons.length === 1 ? prons[0].prons.slice(0, 2) : [phrasePron(prons)];
  const { words: W, tiers } = lex.data;

  const best = new Map<number, { kind: RhymeKind; score: number }>();
  const offer = (i: number, m: Match) => {
    if (m.kind === 'none' || tiers[i] > maxTier || own.has(W[i])) return;
    const b = best.get(i);
    if (!b || RANK[m.kind] > RANK[b.kind] || (m.kind === b.kind && m.score > b.score)) best.set(i, m);
  };
  let tailShown = '';
  for (const v of variants) {
    const li = lastStress(v);
    if (li < 0) continue;
    const tail = strip(v.slice(li));
    tailShown ||= decodePron(v.slice(li));
    for (const i of idx.byTail.get(tail) ?? []) if (tiers[i] <= maxTier) offer(i, compareAll([v], idx.prons(i)));
    for (const i of idx.byVowels.get(vowelsOf(tail)) ?? []) if (tiers[i] <= maxTier) offer(i, compareAll([v], idx.prons(i)));
    const c = consonantsOf(tail);
    if (c) for (const i of idx.byCons.get(c) ?? []) if (tiers[i] <= maxTier) offer(i, compareAll([v], idx.prons(i)));
  }

  const buckets: Record<GroupKind, Hit[]> = { perfect: [], near: [], multi: [], assonance: [], consonance: [] };
  for (const [i, m] of best) {
    const hit: Hit = { w: W[i], syl: idx.syl[i], tier: tiers[i], score: m.score };
    if (m.kind === 'identical') hit.identical = true;
    const g: GroupKind = m.kind === 'identical' ? 'perfect' : (m.kind as GroupKind);
    buckets[g].push(hit);
  }
  buckets.multi = multiRhymes(idx, prons, variants[0], maxTier, own);

  const groups: RhymeGroup[] = [];
  // A phrase ("fire away") is asked for its multi-syllable rhymes first.
  const order: GroupKind[] = toks.length > 1 ? ['multi', 'perfect', 'near', 'assonance', 'consonance'] : ['perfect', 'near', 'multi', 'assonance', 'consonance'];
  for (const kind of order) {
    const hits = buckets[kind];
    if (!hits.length) continue;
    hits.sort(kind === 'multi' ? (a, b) => b.score - a.score || a.tier - b.tier : byCommon);
    const top = hits.slice(0, limit);
    const bySyl = new Map<number, Hit[]>();
    for (const h of top) bySyl.set(h.syl, [...(bySyl.get(h.syl) ?? []), h]);
    groups.push({ kind, total: hits.length, bySyl: [...bySyl].sort((a, b) => a[0] - b[0]).map(([syl, hits]) => ({ syl, hits })) });
  }
  return { ...empty, tail: tailShown, groups };
}

/**
 * Commonest and closest first (a tier of commonness is worth a quarter of
 * closeness), identical rhymes last, then shorter words.
 */
export function byCommon(a: Hit, b: Hit): number {
  return (a.identical ? 1 : 0) - (b.identical ? 1 : 0) || a.tier - 4 * a.score - (b.tier - 4 * b.score) || a.w.length - b.w.length || (a.w < b.w ? -1 : 1);
}

/** Short words that finish a two-word rhyme ("phone me", "told her"). */
const ENDINGS = ['me', 'you', 'her', 'him', 'them', 'us', 'it', 'up', 'in', 'on', 'out', 'down', 'now', 'too', 'so', 'through', 'there', 'here'];

const SCHWA = new Set([sym('AH'), sym('IH')]);
const isSchwa = (ch: string) => SCHWA.has(ch);

/**
 * Multi-syllable rhymes: single words that match from the stressed vowel
 * before the last one, and two-word phrases that do ("higher day" for
 * "fire away"; "phone me" for "lonely").
 */
function multiRhymes(idx: RhymeIndex, prons: Pron[], pron: string, maxTier: number, own: Set<string>): Hit[] {
  const lex = idx.lex;
  const { words: W, tiers } = lex.data;
  const out = new Map<string, Hit>();
  const add = (h: Hit) => {
    const prev = out.get(h.w);
    if (!prev || prev.score < h.score) out.set(h.w, h);
  };
  const last = lastStress(pron);
  if (last < 0) return [];
  const finalTail = strip(pron.slice(last));
  const pi = prevStress(pron);

  if (pi >= 0) {
    const span = strip(pron.slice(pi));
    const key = vowelsOf(span);
    // (a) single words matching from there (one unstressed vowel may differ).
    const keys = new Set([key]);
    for (let k = 1; k < key.length - 1; k++) if (isSchwa(key[k])) keys.add(key.slice(0, k) + key.slice(k + 1));
    for (const k of keys)
      for (const i of idx.byMulti.get(k) ?? []) {
        if (tiers[i] > maxTier || own.has(W[i])) continue;
        const m = compareAll([pron], idx.prons(i));
        if (!isRhyme(m)) continue;
        const ip = idx.prons(i)[0];
        const sim = consonantSimilarity(consonantsOf(span), consonantsOf(strip(ip.slice(prevStress(ip)))));
        add({ w: W[i], syl: idx.syl[i], tier: tiers[i], score: 0.6 + 0.3 * sim + (m.kind === 'perfect' ? 0.1 : 0) });
      }
    // (b) two words: the first matches up to the last stress, the second rhymes with the end.
    const head = vowelsOf(strip(pron.slice(pi, last)));
    const headCons = consonantsOf(strip(pron.slice(pi, last)));
    const w2s = (idx.byTail.get(finalTail) ?? [])
      .filter((i) => tiers[i] <= Math.min(maxTier, 2) && W[i].length > 2 && !own.has(W[i]) && !FUNCTION_WORDS.has(W[i]) && prevStress(idx.prons(i)[0]) < 0)
      .sort((a, b) => tiers[a] - tiers[b] || W[a].length - W[b].length);
    const byPre = new Map<number, number[]>();
    for (const i of w2s) {
      const p = idx.prons(i)[0];
      const pre = vowelCount(p.slice(0, lastStress(p)));
      if (pre > 2) continue;
      const l = byPre.get(pre) ?? [];
      if (l.length < 10) l.push(i);
      byPre.set(pre, l);
    }
    for (const [pre, list] of byPre) {
      if (head.length - pre < 1) continue;
      const needed = head.slice(0, head.length - pre);
      const keysW1 = new Set([needed]);
      if (needed.length > 1 && isSchwa(needed[needed.length - 1])) keysW1.add(needed.slice(0, -1));
      const w1s: { i: number; sim: number }[] = [];
      for (const k of keysW1)
        for (const i of idx.byVowels.get(k) ?? []) {
          if (tiers[i] > Math.min(maxTier, 2) || own.has(W[i])) continue;
          const p = idx.prons(i)[0];
          if (vowelsOf(strip(p.slice(lastStress(p)))) !== k) continue;
          w1s.push({ i, sim: consonantSimilarity(headCons, consonantsOf(strip(p.slice(lastStress(p))))) });
        }
      w1s.sort((a, b) => b.sim - a.sim || tiers[a.i] - tiers[b.i]);
      for (const a of w1s.slice(0, 10))
        for (const b of list.slice(0, 8)) {
          const w = `${W[a.i]} ${W[b]}`;
          add({ w, syl: idx.syl[a.i] + idx.syl[b], tier: Math.max(tiers[a.i], tiers[b]), score: 0.5 + 0.4 * a.sim - 0.03 * (tiers[a.i] + tiers[b]) });
        }
    }
  }

  // (c) a word ending unstressed ("lonely", "fire"): a word for the stressed
  // part, and a short unstressed one ("me", "her") for the end.
  const tailVowels = vowelsOf(finalTail);
  if (tailVowels.length === 2) {
    let lv = finalTail.length - 1;
    while (lv >= 0 && !isVowelAt(finalTail, lv)) lv--;
    const endSyl = finalTail.slice(lv); // last vowel and its coda
    const mid = consonantsOf(finalTail.slice(0, lv));
    const smalls: { w: string; onset: string }[] = [];
    for (const fw of ENDINGS) {
      const e = lex.entry(fw);
      if (!e) continue;
      const p = strip(e.prons[0]);
      if (vowelCount(p) !== 1) continue;
      let v = 0;
      while (v < p.length && !isVowelAt(p, v)) v++;
      const ex = e.prons.map(strip);
      // The small word's vowel and coda as the end, sung reduced ("her" → ER, "me" → IY).
      if (ex.some((q) => q.slice(v) === endSyl) || (p.slice(v) === endSyl)) smalls.push({ w: fw, onset: p.slice(0, v) });
    }
    if (smalls.length) {
      const firstV = tailVowels[0];
      const w1s: { i: number; sim: number; coda: string }[] = [];
      for (const i of idx.byVowels.get(firstV) ?? []) {
        if (tiers[i] > Math.min(maxTier, 2) || own.has(W[i]) || FUNCTION_WORDS.has(W[i])) continue;
        const p = idx.prons(i)[0];
        const t = strip(p.slice(lastStress(p)));
        w1s.push({ i, sim: 0, coda: consonantsOf(t) });
      }
      const combos: Hit[] = [];
      for (const s of smalls.slice(0, 12))
        for (const a of w1s) {
          const sim = consonantSimilarity(mid, a.coda + s.onset);
          if (sim < 0.55) continue;
          combos.push({ w: `${W[a.i]} ${s.w}`, syl: idx.syl[a.i] + 1, tier: tiers[a.i], score: 0.4 + 0.5 * sim - 0.03 * tiers[a.i] });
        }
      combos.sort((a, b) => b.score - a.score || a.tier - b.tier);
      for (const h of combos.slice(0, 30)) add(h);
    }
  }
  // Variety: each further phrase with the same first (or last) word ranks a little lower.
  const sorted = [...out.values()].sort((a, b) => b.score - a.score || a.tier - b.tier);
  const used = new Map<string, number>();
  const varied = sorted.map((h) => {
    const parts = h.w.split(' ');
    if (parts.length < 2) return h;
    const k1 = '1:' + parts[0];
    const k2 = '2:' + parts[parts.length - 1];
    const n = (used.get(k1) ?? 0) + (used.get(k2) ?? 0);
    used.set(k1, (used.get(k1) ?? 0) + 1);
    used.set(k2, (used.get(k2) ?? 0) + 1);
    return { ...h, score: h.score - 0.04 * n };
  });
  return varied.sort((a, b) => b.score - a.score || a.tier - b.tier).slice(0, 80);
}
