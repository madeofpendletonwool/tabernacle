// The pronouncing dictionary's compact form, shared by the generator
// (scripts/lyricdata.mjs, run by Node straight from this file: keep it free
// of imports and of TypeScript-only syntax that Node can't strip) and the
// lyric worker that reads it.
//
// A pronunciation is a string of one character per phoneme: the 15 ARPAbet
// vowels times 3 stresses, then the 24 consonants, as the characters from
// '0' (48) on. So "F AY1 ER0" is three characters, string compares are
// phoneme compares, and the rhyme index keys are plain substrings.
//
// The file (gzip of this text):
//   TBNDICT 1 <entries>\n
//   one line per word, sorted: <shared prefix length as a char from '0'>
//   <rest of the word> ' ' <commonness tier '0'–'8'> <pron>[','<pron>…]

export const VOWELS = ['AA', 'AE', 'AH', 'AO', 'AW', 'AY', 'EH', 'ER', 'EY', 'IH', 'IY', 'OW', 'OY', 'UH', 'UW'];
export const CONSONANTS = ['B', 'CH', 'D', 'DH', 'F', 'G', 'HH', 'JH', 'K', 'L', 'M', 'N', 'NG', 'P', 'R', 'S', 'SH', 'T', 'TH', 'V', 'W', 'Y', 'Z', 'ZH'];
export const BASE = 48;
export const NV = VOWELS.length * 3; // vowel symbols (45)

/** Tiers: 0 = the most common words … 7 = rare; 8 = not in the word lists at all. */
export const RARE_TIER = 8;

export interface DictEntry {
  word: string;
  tier: number;
  /** Encoded pronunciations, the dictionary's first one first. */
  prons: string[];
}

/** "F AY1 ER0" → its symbol string; null if a phoneme isn't ARPAbet. */
export function encodePron(arpabet: string): string | null {
  let out = '';
  for (const p of arpabet.trim().split(/\s+/)) {
    const m = /^([A-Z]+)([012])?$/.exec(p);
    if (!m) return null;
    const v = VOWELS.indexOf(m[1]);
    if (v >= 0) {
      out += String.fromCharCode(BASE + v * 3 + Number(m[2] ?? 0));
      continue;
    }
    const c = CONSONANTS.indexOf(m[1]);
    if (c < 0 || m[2] !== undefined) return null;
    out += String.fromCharCode(BASE + NV + c);
  }
  return out || null;
}

/** A symbol string back to ARPAbet ("F AY1 ER0"). */
export function decodePron(sym: string): string {
  const out: string[] = [];
  for (let i = 0; i < sym.length; i++) {
    const k = sym.charCodeAt(i) - BASE;
    out.push(k < NV ? VOWELS[Math.floor(k / 3)] + (k % 3) : CONSONANTS[k - NV]);
  }
  return out.join(' ');
}

export function encodeDict(entries: DictEntry[]): string {
  const sorted = [...entries].sort((a, b) => (a.word < b.word ? -1 : a.word > b.word ? 1 : 0));
  const lines = [`TBNDICT 1 ${sorted.length}`];
  let prev = '';
  for (const e of sorted) {
    let p = 0;
    const max = Math.min(prev.length, e.word.length, 60);
    while (p < max && prev.charCodeAt(p) === e.word.charCodeAt(p)) p++;
    lines.push(String.fromCharCode(BASE + p) + e.word.slice(p) + ' ' + String.fromCharCode(BASE + e.tier) + e.prons.join(','));
    prev = e.word;
  }
  return lines.join('\n') + '\n';
}

/** The decoded dictionary: parallel arrays (sorted by word), cheap to keep. */
export interface DictData {
  words: string[];
  tiers: Uint8Array;
  /** Each word's pronunciations, joined by ','. */
  prons: string[];
}

export function decodeDict(text: string): DictData {
  const nl = text.indexOf('\n');
  const head = text.slice(0, nl).split(' ');
  if (head[0] !== 'TBNDICT' || head[1] !== '1') throw new Error('not a Tabernacle pronouncing dictionary');
  const n = Number(head[2]);
  const words: string[] = new Array(n);
  const prons: string[] = new Array(n);
  const tiers = new Uint8Array(n);
  let prev = '';
  let at = nl + 1;
  let i = 0;
  while (at < text.length && i < n) {
    let end = text.indexOf('\n', at);
    if (end < 0) end = text.length;
    const sp = text.indexOf(' ', at);
    const word = prev.slice(0, text.charCodeAt(at) - BASE) + text.slice(at + 1, sp);
    words[i] = word;
    tiers[i] = text.charCodeAt(sp + 1) - BASE;
    prons[i] = text.slice(sp + 2, end);
    prev = word;
    at = end + 1;
    i++;
  }
  if (i !== n) throw new Error(`dictionary cut short (${i} of ${n})`);
  return { words, tiers, prons };
}

// ---- Related words (a subset of the Moby thesaurus) ----
//   TBNREL 1 <heads>\n
//   <head> '\t' <word>[','<word>…]   (most common first)

export function encodeRelated(map: Map<string, string[]>): string {
  const heads = [...map.keys()].sort();
  return [`TBNREL 1 ${heads.length}`, ...heads.map((h) => h + '\t' + (map.get(h) ?? []).join(','))].join('\n') + '\n';
}

export function decodeRelated(text: string): Map<string, string[]> {
  const lines = text.split('\n');
  const head = lines[0].split(' ');
  if (head[0] !== 'TBNREL' || head[1] !== '1') throw new Error('not a Tabernacle related-words list');
  const out = new Map<string, string[]>();
  for (let i = 1; i < lines.length; i++) {
    const l = lines[i];
    const t = l.indexOf('\t');
    if (t > 0) out.set(l.slice(0, t), l.slice(t + 1).split(','));
  }
  return out;
}
