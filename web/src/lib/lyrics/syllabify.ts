// Where a word's syllables sit in its spelling: for a stress dot under the
// right vowel and for the syllables shown on the beat (prosody). From the
// letters' vowel groups, fitted to the number of syllables it has.

export interface SylSpan {
  /** Offset in the word where the syllable's letters start. */
  start: number;
  /** Offset of its vowel letter (where the dot goes). */
  nucleus: number;
}

const VOWEL = /[aeiouy]/;

function vowelGroups(w: string): [number, number][] {
  const out: [number, number][] = [];
  let i = 0;
  while (i < w.length) {
    const isV = VOWEL.test(w[i]) && !(w[i] === 'y' && (i === 0 || VOWEL.test(w[i + 1] ?? '')));
    if (!isV) {
      i++;
      continue;
    }
    let j = i + 1;
    while (j < w.length && /[aeiou]/.test(w[j])) j++;
    if (j < w.length && w[j] === 'y' && !VOWEL.test(w[j + 1] ?? '')) j++;
    out.push([i, j]);
    i = j;
  }
  return out;
}

export function syllabify(word: string, n: number): SylSpan[] {
  if (n <= 0) return [];
  const w = word.toLowerCase();
  let g = vowelGroups(w);
  // Silent endings first: final e, -es, -ed (when there are too many groups).
  const drop = (test: (a: number, b: number) => boolean) => {
    if (g.length > n && g.length > 1) {
      const [a, b] = g[g.length - 1];
      if (test(a, b)) g = g.slice(0, -1);
    }
  };
  drop((a, b) => b === w.length && b - a === 1 && w[a] === 'e' && !/[^aeiou]le$/.test(w));
  drop((a, b) => w[a] === 'e' && b - a === 1 && /e[sd]$/.test(w.slice(a)) && b === w.length - 1);
  // Too few groups: split two-vowel groups ("being", "idea").
  for (let k = 0; g.length < n && k < g.length; k++) {
    const [a, b] = g[k];
    if (b - a >= 2 && !/^(ee|oo|ou|ai|ay|oa|ea|ey|oy|ow|au|aw)/.test(w.slice(a, b))) {
      g = [...g.slice(0, k), [a, a + 1], [a + 1, b], ...g.slice(k + 1)];
    }
  }
  if (!g.length) return Array.from({ length: n }, () => ({ start: 0, nucleus: 0 }));
  // Fit to n: pick groups spread across the word.
  const picked: [number, number][] = [];
  for (let k = 0; k < n; k++) {
    const idx = n === 1 ? 0 : Math.round((k * (g.length - 1)) / (n - 1));
    picked.push(g[Math.min(g.length - 1, idx)]);
  }
  return picked.map(([a], k) => {
    if (k === 0) return { start: 0, nucleus: a };
    const prevEnd = picked[k - 1][1];
    if (a <= prevEnd) return { start: a, nucleus: a };
    // Consonants between: V|CV with one, VC|CV with more.
    const between = a - prevEnd;
    return { start: between >= 2 ? prevEnd + 1 : prevEnd, nucleus: a };
  });
}

/** The letters of each syllable ("re", "mem", "ber"). */
export function syllableTexts(word: string, spans: SylSpan[]): string[] {
  return spans.map((s, k) => word.slice(s.start, k + 1 < spans.length ? Math.max(s.start + 1, spans[k + 1].start) : word.length));
}
