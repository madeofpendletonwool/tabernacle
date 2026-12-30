// Letter-to-sound for words the dictionary doesn't have (made-up words,
// slang, names): spelling rules good enough for a syllable count and a
// rough rhyme. Anything it makes is marked "guessed".

import { sym } from './phones';

type Ph = { n: string; v: boolean };

const V = (n: string): Ph => ({ n, v: true });
const C = (n: string): Ph => ({ n, v: false });
const isV = (ch: string | undefined) => !!ch && 'aeiou'.includes(ch);
const isVy = (ch: string | undefined) => !!ch && 'aeiouy'.includes(ch);
const VOICELESS = 'pkfsxch';

// Several letters at once, longest first. `start`/`end`: only there.
const GROUPS: { g: string; ph: Ph[]; start?: boolean; end?: boolean; notStart?: boolean }[] = [
  { g: 'tion', ph: [C('SH'), V('AH'), C('N')], notStart: true },
  { g: 'sion', ph: [C('ZH'), V('AH'), C('N')], notStart: true },
  { g: 'cious', ph: [C('SH'), V('AH'), C('S')] },
  { g: 'tious', ph: [C('SH'), V('AH'), C('S')] },
  { g: 'ture', ph: [C('CH'), V('ER')], notStart: true },
  { g: 'eigh', ph: [V('EY')] },
  { g: 'augh', ph: [V('AO')] },
  { g: 'ough', ph: [V('AO')] },
  { g: 'igh', ph: [V('AY')] },
  { g: 'eau', ph: [V('OW')] },
  { g: 'tch', ph: [C('CH')] },
  { g: 'dge', ph: [C('JH')] },
  { g: 'kn', ph: [C('N')], start: true },
  { g: 'wr', ph: [C('R')], start: true },
  { g: 'mb', ph: [C('M')], end: true },
  { g: 'ph', ph: [C('F')] },
  { g: 'sh', ph: [C('SH')] },
  { g: 'ch', ph: [C('CH')] },
  { g: 'th', ph: [C('TH')] },
  { g: 'wh', ph: [C('W')] },
  { g: 'ck', ph: [C('K')] },
  { g: 'ng', ph: [C('NG')] },
  { g: 'qu', ph: [C('K'), C('W')] },
  { g: 'ee', ph: [V('IY')] },
  { g: 'ea', ph: [V('IY')] },
  { g: 'oo', ph: [V('UW')] },
  { g: 'ou', ph: [V('AW')] },
  { g: 'ow', ph: [V('OW')] },
  { g: 'oi', ph: [V('OY')] },
  { g: 'oy', ph: [V('OY')] },
  { g: 'ai', ph: [V('EY')] },
  { g: 'ay', ph: [V('EY')] },
  { g: 'au', ph: [V('AO')] },
  { g: 'aw', ph: [V('AO')] },
  { g: 'ie', ph: [V('IY')] },
  { g: 'ei', ph: [V('EY')] },
  { g: 'ey', ph: [V('IY')], end: true },
  { g: 'ue', ph: [V('UW')] },
  { g: 'ui', ph: [V('UW')] },
  { g: 'oa', ph: [V('OW')] },
  { g: 'ew', ph: [V('UW')] },
];
const R_VOWEL: Record<string, Ph[]> = { a: [V('AA'), C('R')], e: [V('ER')], i: [V('ER')], u: [V('ER')], o: [V('AO'), C('R')] };
const SHORT: Record<string, string> = { a: 'AE', e: 'EH', i: 'IH', o: 'AA', u: 'AH' };
const LONG: Record<string, string> = { a: 'EY', e: 'IY', i: 'AY', o: 'OW', u: 'UW' };
const PLAIN: Record<string, string> = { b: 'B', d: 'D', f: 'F', j: 'JH', k: 'K', l: 'L', m: 'M', n: 'N', p: 'P', r: 'R', t: 'T', v: 'V', w: 'W', z: 'Z' };

function core(w: string): Ph[] {
  const out: Ph[] = [];
  const n = w.length;
  let i = 0;
  const vowelsLeft = (from: number) => /[aeiouy]/.test(w.slice(from));
  outer: while (i < n) {
    const ch = w[i];
    for (const r of GROUPS) {
      if (!w.startsWith(r.g, i)) continue;
      if (r.start && i !== 0) continue;
      if (r.end && i + r.g.length !== n) continue;
      if (r.notStart && i === 0) continue;
      out.push(...r.ph);
      i += r.g.length;
      continue outer;
    }
    if (ch === 'g' && w[i + 1] === 'h') {
      // "gh": a G at the start ("ghost"), silent elsewhere ("night" is above).
      if (i === 0) out.push(C('G'));
      i += 2;
      continue;
    }
    if (isV(ch)) {
      // "-le" after a consonant: "little".
      // Final silent e (but "me", "be": the only vowel).
      if (ch === 'e' && i === n - 1 && out.some((p) => p.v)) break;
      // Magic e: vowel, one consonant, final e ("make", "time").
      if (i + 2 === n - 1 && w[n - 1] === 'e' && !isVy(w[i + 1]) && w[i + 1] !== 'r') {
        out.push(V(LONG[ch]));
        i++;
        continue;
      }
      if (w[i + 1] === 'r' && !isVy(w[i + 2])) {
        out.push(...R_VOWEL[ch]);
        i += 2;
        continue;
      }
      // Open vowel at the end of a word: long ("go", "me").
      out.push(V(i === n - 1 ? LONG[ch] : SHORT[ch]));
      i++;
      continue;
    }
    if (ch === 'y') {
      if (i === 0 || isV(w[i + 1])) out.push(C('Y'));
      else if (i === n - 1) out.push(V(out.some((p) => p.v) ? 'IY' : 'AY'));
      else out.push(V('IH'));
      i++;
      continue;
    }
    if (ch === 'l' && w[i + 1] === 'e' && i + 2 === n && i > 0 && !isVy(w[i - 1])) {
      out.push(V('AH'), C('L'));
      i += 2;
      continue;
    }
    // Doubled consonants sound once.
    if (i > 0 && w[i - 1] === ch) {
      i++;
      continue;
    }
    const next = w[i + 1];
    switch (ch) {
      case 'c':
        out.push(C(next && 'eiy'.includes(next) ? 'S' : 'K'));
        break;
      case 'g':
        out.push(C(next && 'eiy'.includes(next) && vowelsLeft(i + 1) ? 'JH' : 'G'));
        break;
      case 's':
        out.push(C(i > 0 && isV(w[i - 1]) && isV(next) ? 'Z' : 'S'));
        break;
      case 'x':
        out.push(C('K'), C('S'));
        break;
      case 'h':
        if (isVy(next) && (i === 0 || !isV(w[i - 1]))) out.push(C('HH'));
        break;
      case 'q':
        out.push(C('K'));
        break;
      default:
        if (PLAIN[ch]) out.push(C(PLAIN[ch]));
    }
    i++;
  }
  if (!out.some((p) => p.v)) out.unshift(V('AH'));
  return out;
}

const UNSTRESSED_PREFIX = /^(be|de|re|con|com|ex|dis|mis|per|pre|pro|un)(?=[a-z]{3})/;

/** A guessed pronunciation (encoded), with a guessed stress. */
export function guessPron(word: string): string {
  let w = word.toLowerCase().replace(/[^a-z]/g, '');
  if (!w) return '';
  let tail: Ph[] = [];
  const magicBase = (b: string) => (/[^aeiou][aeiou][bcdfgklmnpstvz]$/.test(b) && !/[aeiou]{2}.$/.test(b) && b.length <= 5 ? b + 'e' : b);
  if (w.length > 4 && w.endsWith('ing')) {
    let b = w.slice(0, -3);
    if (b.length > 2 && b[b.length - 1] === b[b.length - 2] && !'ls'.includes(b[b.length - 1])) b = b.slice(0, -1);
    else b = magicBase(b);
    w = b;
    tail = [V('IH'), C('NG')];
  } else if (w.length > 3 && w.endsWith('ed') && !isV(w[w.length - 3])) {
    const b = w.slice(0, -2);
    const last = b[b.length - 1];
    tail = 'td'.includes(last) ? [V('IH'), C('D')] : [C(VOICELESS.includes(last) || b.endsWith('sh') || b.endsWith('ch') ? 'T' : 'D')];
    w = 'td'.includes(last) ? b : magicBase(b);
  } else if (w.length > 3 && /(s|x|z|ch|sh)es$/.test(w)) {
    w = w.slice(0, -2);
    tail = [V('IH'), C('Z')];
  } else if (w.length > 4 && /[^aeiou](ge|ce|se|ze)s$/.test(w)) {
    w = w.slice(0, -1);
    tail = [V('IH'), C('Z')];
  } else if (w.length > 3 && w.endsWith('s') && !/(ss|us|is)$/.test(w)) {
    const b = w.slice(0, -1);
    const last = b.endsWith('e') ? b[b.length - 2] : b[b.length - 1];
    tail = [C(VOICELESS.includes(last) ? 'S' : 'Z')];
    w = b;
  } else if (w.length > 4 && w.endsWith('ly')) {
    w = w.slice(0, -2);
    tail = [C('L'), V('IY')];
  }
  const ph = [...core(w), ...tail];
  const vowels = ph.map((p, k) => (p.v ? k : -1)).filter((k) => k >= 0);
  let stressed = 0;
  if (vowels.length >= 2) {
    if (/(tion|sion|ic|ity)$/.test(w)) stressed = Math.max(0, vowels.length - (w.endsWith('ity') ? 3 : 2) - (tail.length && tail[0].v ? 1 : 0));
    else if (UNSTRESSED_PREFIX.test(w)) stressed = 1;
  }
  let v = 0;
  return ph.map((p) => (p.v ? sym(p.n, v++ === stressed ? 1 : 0) : sym(p.n))).join('');
}

/** A quick syllable count from spelling alone (what the guess gives). */
export function guessSyllables(word: string): number {
  const p = guessPron(word);
  let n = 0;
  for (const ch of p) if (ch.charCodeAt(0) - 48 < 45) n++;
  return n;
}
