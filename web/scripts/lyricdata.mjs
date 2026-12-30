#!/usr/bin/env node
// Builds the lyric tools' data files from their sources (run by hand when
// the sources change; the output is committed, so `npm run build` needs no
// network):
//
//   node scripts/lyricdata.mjs --cmu cmudict.dict --scowl scowl-2020.12.07/final \
//        --moby mthesaur.txt [--out src/lib/lyrics/data]
//
// Sources (licences in src/lib/lyrics/data/):
//   - CMU Pronouncing Dictionary (cmudict.dict from github.com/cmusphinx/cmudict), BSD-style.
//   - SCOWL word lists (wordlist.aspell.net), for how common a word is: its size level.
//   - Moby Thesaurus II (Project Gutenberg #3202), public domain: related words.
//
// Out: cmudict.bin (gzip; codec.ts has the format) and related.bin (gzip).

import { readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { encodeDict, encodePron, encodeRelated, RARE_TIER } from '../src/lib/lyrics/codec.ts';

const args = Object.fromEntries(
  process.argv
    .slice(2)
    .reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []),
);
if (!args.cmu || !args.scowl) {
  console.error('usage: lyricdata.mjs --cmu cmudict.dict --scowl <scowl>/final [--moby mthesaur.txt] [--out dir]');
  process.exit(2);
}
const out = args.out ?? 'src/lib/lyrics/data';

// ---- commonness: SCOWL size levels → tiers ----
const LEVEL_TIER = { 10: 0, 20: 1, 35: 2, 40: 3, 50: 4, 55: 5, 60: 5, 70: 6, 80: 7, 95: 7 };
const KINDS = ['english-words', 'american-words', 'english-contractions', 'english-upper', 'american-upper', 'english-proper-names', 'american-proper-names'];
const tier = new Map();
for (const f of readdirSync(args.scowl)) {
  const m = /^(.+)\.(\d+)$/.exec(f);
  if (!m || !KINDS.includes(m[1]) || !(m[2] in LEVEL_TIER)) continue;
  let t = LEVEL_TIER[m[2]];
  for (const raw of readFileSync(join(args.scowl, f), 'latin1').split('\n')) {
    const w = raw.trim();
    if (!w) continue;
    const lower = w.toLowerCase();
    // Names and other capitalised words count a little rarer than plain words.
    const wt = w === lower || w === 'I' ? t : Math.min(7, t + 1);
    if (!tier.has(lower) || tier.get(lower) > wt) tier.set(lower, wt);
  }
}

// ---- pronunciations ----
const prons = new Map();
for (const line of readFileSync(args.cmu, 'utf8').split('\n')) {
  const body = line.split('#')[0].trim();
  if (!body) continue;
  const sp = body.indexOf(' ');
  const word = body.slice(0, sp).replace(/\(\d+\)$/, '');
  if (!/^[a-z'][a-z'.-]*$/.test(word)) continue;
  const p = encodePron(body.slice(sp + 1));
  if (!p) continue;
  const list = prons.get(word) ?? [];
  if (!list.includes(p)) list.push(p);
  prons.set(word, list);
}
const entries = [...prons].map(([word, ps]) => ({ word, tier: tier.get(word) ?? RARE_TIER, prons: ps }));
mkdirSync(out, { recursive: true });
const dict = gzipSync(encodeDict(entries), { level: 9 });
writeFileSync(join(out, 'cmudict.bin'), dict);
console.log(`cmudict.bin: ${entries.length} words, ${(dict.length / 1024).toFixed(0)} KB gzipped`);

// ---- related words ----
// Moby lists a word's relatives alphabetically, loosely (whole senses at a
// time). Ranked here by how related they look: both list each other, and how
// many relatives they share; ties go to the commoner word.
if (args.moby) {
  const HEAD_TIER = 3;
  const WORD_TIER = 3;
  const MAX = 24;
  const lists = new Map();
  const ok = (w) => /^[a-z][a-z'-]*$/.test(w) && (tier.get(w) ?? RARE_TIER) <= WORD_TIER;
  for (const line of readFileSync(args.moby, 'latin1').split(/\r?\n/)) {
    const parts = line.split(',').map((x) => x.trim().toLowerCase());
    const head = parts[0];
    if (!ok(head)) continue;
    lists.set(head, new Set(parts.slice(1).filter((w) => w !== head && ok(w))));
  }
  const rel = new Map();
  for (const [head, set] of lists) {
    if ((tier.get(head) ?? RARE_TIER) > HEAD_TIER || !prons.has(head)) continue;
    const scored = [];
    for (const w of set) {
      const other = lists.get(w);
      let shared = 0;
      if (other) for (const x of other) if (set.has(x)) shared++;
      const mutual = other?.has(head) ? 1 : 0;
      const score = mutual * 4 + shared / Math.sqrt(1 + (other?.size ?? 0)) - (tier.get(w) ?? RARE_TIER) * 0.15;
      scored.push({ w, score });
    }
    scored.sort((a, b) => b.score - a.score);
    if (scored.length) rel.set(head, scored.slice(0, MAX).map((x) => x.w));
  }
  const data = gzipSync(encodeRelated(rel), { level: 9 });
  writeFileSync(join(out, 'related.bin'), data);
  console.log(`related.bin: ${rel.size} words, ${(data.length / 1024).toFixed(0)} KB gzipped`);
}
