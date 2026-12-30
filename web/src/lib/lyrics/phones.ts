// Working with encoded pronunciations (codec.ts): one character a phoneme,
// vowels carrying their stress.

import { BASE, CONSONANTS, NV, VOWELS } from './codec';

export const isVowel = (code: number) => code - BASE < NV;
export const isVowelAt = (p: string, i: number) => isVowel(p.charCodeAt(i));
/** 0 unstressed, 1 primary, 2 secondary. */
export const stressAt = (p: string, i: number) => (p.charCodeAt(i) - BASE) % 3;

export const sym = (name: string, stress = 0): string => {
  const v = VOWELS.indexOf(name);
  if (v >= 0) return String.fromCharCode(BASE + v * 3 + stress);
  const c = CONSONANTS.indexOf(name);
  if (c < 0) throw new Error('not a phoneme: ' + name);
  return String.fromCharCode(BASE + NV + c);
};
export const symName = (ch: string): string => {
  const k = ch.charCodeAt(0) - BASE;
  return k < NV ? VOWELS[Math.floor(k / 3)] : CONSONANTS[k - NV];
};

/** Every vowel unstressed: for comparing sounds whatever the stress. */
export function strip(p: string): string {
  let out = '';
  for (let i = 0; i < p.length; i++) {
    const k = p.charCodeAt(i) - BASE;
    out += k < NV ? String.fromCharCode(BASE + k - (k % 3)) : p[i];
  }
  return out;
}

/** The same pronunciation with every vowel's stress set to `s`. */
export function withStress(p: string, s: number): string {
  let out = '';
  for (let i = 0; i < p.length; i++) {
    const k = p.charCodeAt(i) - BASE;
    out += k < NV ? String.fromCharCode(BASE + k - (k % 3) + s) : p[i];
  }
  return out;
}

export function vowelCount(p: string): number {
  let n = 0;
  for (let i = 0; i < p.length; i++) if (isVowel(p.charCodeAt(i))) n++;
  return n;
}

/** Each vowel's stress, in order. */
export function stresses(p: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < p.length; i++) if (isVowelAt(p, i)) out.push(stressAt(p, i));
  return out;
}

/** Index of the last stressed vowel (primary or secondary), else the last vowel; -1 if none. */
export function lastStress(p: string, before = p.length): number {
  let lastV = -1;
  for (let i = Math.min(before, p.length) - 1; i >= 0; i--) {
    if (!isVowelAt(p, i)) continue;
    if (lastV < 0) lastV = i;
    if (stressAt(p, i) > 0) return i;
  }
  return lastV;
}

/** The stressed vowel before the last one (for multi-syllable rhymes), or -1. */
export function prevStress(p: string): number {
  const last = lastStress(p);
  if (last <= 0) return -1;
  for (let i = last - 1; i >= 0; i--) if (isVowelAt(p, i) && stressAt(p, i) > 0) return i;
  return -1;
}

/** The rhyming part: from the last stressed vowel on, stress stripped. */
export function rhymeTail(p: string): string {
  const i = lastStress(p);
  return i < 0 ? '' : strip(p.slice(i));
}

export function vowelsOf(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; i++) if (isVowel(s.charCodeAt(i))) out += s[i];
  return out;
}
export function consonantsOf(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; i++) if (!isVowel(s.charCodeAt(i))) out += s[i];
  return out;
}

// Consonants that sound alike: voiced/voiceless pairs, the nasals.
const CLASS_OF: Record<string, string> = {
  P: 'p', B: 'p', T: 't', D: 't', K: 'k', G: 'k', F: 'f', V: 'f', TH: 'h', DH: 'h', S: 's', Z: 's', SH: 'S', ZH: 'S', CH: 'c', JH: 'c',
  M: 'n', N: 'n', NG: 'n', L: 'l', R: 'r', W: 'w', Y: 'y', HH: 'H',
};
const classTable = new Map<string, string>(CONSONANTS.map((c) => [sym(c), CLASS_OF[c]]));
export const consClass = (ch: string) => classTable.get(ch) ?? ch;
// Broader: stops, fricatives (and affricates), sonorants.
const KIND_OF: Record<string, string> = { p: 'stop', t: 'stop', k: 'stop', f: 'fric', h: 'fric', s: 'fric', S: 'fric', c: 'fric', H: 'fric', n: 'son', l: 'son', r: 'son', w: 'son', y: 'son' };
const consKind = (ch: string) => KIND_OF[consClass(ch)] ?? ch;

/**
 * How alike two consonant runs sound, 0–1: an edit distance where a
 * same-class swap (T/D, M/N) costs little and a dropped final consonant
 * ("see"/"seed") less than a dropped inner one.
 */
export function consonantSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  const n = a.length;
  const m = b.length;
  // One open, one closed ("see"/"seed"): close when it's a single consonant.
  if (!n || !m) return n + m === 1 ? 0.55 : n + m === 2 ? 0.25 : 0;
  const d: number[] = new Array((n + 1) * (m + 1));
  const at = (i: number, j: number) => i * (m + 1) + j;
  for (let i = 0; i <= n; i++) d[at(i, 0)] = i * (i === n ? 0.6 : 1);
  for (let j = 0; j <= m; j++) d[at(0, j)] = j * (j === m ? 0.6 : 1);
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const x = a[i - 1];
      const y = b[j - 1];
      const sub = x === y ? 0 : consClass(x) === consClass(y) ? 0.3 : consKind(x) === consKind(y) ? 0.6 : 1;
      const del = i === n ? 0.6 : 1;
      const ins = j === m ? 0.6 : 1;
      d[at(i, j)] = Math.min(d[at(i - 1, j - 1)] + sub, d[at(i - 1, j)] + del, d[at(i, j - 1)] + ins);
    }
  }
  return Math.max(0, 1 - d[at(n, m)] / Math.max(n, m));
}
