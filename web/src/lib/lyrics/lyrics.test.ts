import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { decodeDict, decodePron, decodeRelated, encodeDict, encodePron, encodeRelated, type DictEntry } from './codec';
import { Lexicon, numberWords, syllableCount } from './lexicon';
import { guessSyllables } from './lts';
import { compare, compareAll, findRhymes, RhymeIndex, type RhymeResult } from './rhyme';
import { analyzeSong, type SongInput } from './analysis';
import { fitLine, meter, MAX_PER_SEC } from './prosody';
import { syllabify, syllableTexts } from './syllabify';
import { answer, createHandler, LyricClient, type Envelope, type Port, type Reply } from './protocol';
import { lineEnding, selectedWords } from './tools.svelte';
import { draftContent } from '../write/content';

const DICT = gunzipSync(readFileSync(new URL('./data/cmudict.bin', import.meta.url))).toString('utf8');
const lex = new Lexicon(decodeDict(DICT));
const idx = new RhymeIndex(lex);
const syl = (w: string) => syllableCount(lex.pronounce(w)).n;
const words = (r: RhymeResult, kind: string) => r.groups.find((g) => g.kind === kind)?.bySyl.flatMap((b) => b.hits.map((h) => h.w)) ?? [];

describe('dictionary encoding', () => {
  it('round-trips: encode → decode gives the source back', () => {
    const sample: DictEntry[] = [
      { word: 'fire', tier: 0, prons: [encodePron('F AY1 ER0')!, encodePron('F AY1 R')!] },
      { word: 'firefly', tier: 3, prons: [encodePron('F AY1 ER0 F L AY2')!] },
      { word: "'cause", tier: 2, prons: [encodePron('K AH0 Z')!] },
      { word: 'zyzzyva', tier: 8, prons: [encodePron('Z IH1 Z IH0 V AH0')!] },
      { word: 'every', tier: 0, prons: [encodePron('EH1 V ER0 IY0')!, encodePron('EH1 V R IY0')!] },
    ];
    const d = decodeDict(encodeDict(sample));
    const back = d.words.map((w, i) => ({ word: w, tier: d.tiers[i], prons: d.prons[i].split(',') }));
    expect(back).toEqual([...sample].sort((a, b) => (a.word < b.word ? -1 : 1)));
    expect(decodePron(back.find((e) => e.word === 'fire')!.prons[0])).toBe('F AY1 ER0');
    expect(encodePron('Q AY1')).toBeNull();
  });
  it('round-trips related words', () => {
    const m = new Map([['happy', ['glad', 'cheerful']], ['road', ['street']]]);
    expect(decodeRelated(encodeRelated(m))).toEqual(m);
  });
  it('the shipped dictionary has the words, one symbol a phoneme', () => {
    expect(lex.size).toBeGreaterThan(120_000);
    expect(decodePron(lex.entry('chocolate')!.prons[0])).toBe('CH AO1 K L AH0 T');
    expect(() => decodeDict('nope\n')).toThrow();
  });
});

describe('syllables', () => {
  it('counts tricky dictionary words, with the range as sung', () => {
    expect(syllableCount(lex.pronounce('fire'))).toEqual({ n: 2, min: 1, max: 2 });
    expect(syllableCount(lex.pronounce('every'))).toEqual({ n: 3, min: 2, max: 3 });
    expect(syl('chocolate')).toBe(2);
    expect(syl('being')).toBe(2);
    expect(syl('orange')).toBe(2);
    expect(syl('Hallelujah')).toBe(4);
  });
  it('contractions, curly apostrophes, dropped g', () => {
    expect(syl("don't")).toBe(1);
    expect(syl('can\u2019t')).toBe(1);
    expect(syl("wouldn't")).toBe(2);
    expect(syl("goin'")).toBe(2);
    expect(lex.pronounce("goin'").guessed).toBe(false);
  });
  it('numbers as sung', () => {
    expect(numberWords(1999)).toEqual(['nineteen', 'ninety', 'nine']);
    expect(numberWords(2005)).toEqual(['two', 'thousand', 'five']);
    expect(numberWords(101)).toEqual(['one', 'hundred', 'one']);
    expect(syl('21')).toBe(3);
    expect(syl('1999')).toBe(5);
    expect(lex.pronounce('4th').how).toBe('number');
  });
  it('hyphenated words and words run together', () => {
    expect(syl('well-worn')).toBe(2);
    expect(syl('rock-and-roll')).toBe(3);
    expect(lex.pronounce('heartbreakers').how).toBe('parts');
    expect(syl('heartbreakers')).toBe(3);
  });
  it('endings on a known stem are worked out, marked guessed', () => {
    const p = lex.pronounce('tweakingly');
    expect(p.how).toBe('stem');
    expect(p.guessed).toBe(true);
    expect(syllableCount(p).n).toBe(3);
  });
  it('falls back to spelling for made-up words', () => {
    for (const [w, n] of [['blorft', 1], ['flinderated', 4], ['skronkle', 2], ['zibbly', 2], ['glimmerize', 3], ['snarfed', 1], ['snorpify', 3]] as const) {
      const p = lex.pronounce(w);
      expect(p.how, w).toBe('guess');
      expect(syllableCount(p).n, w).toBe(n);
    }
    expect(guessSyllables('make')).toBe(1);
    expect(guessSyllables('little')).toBe(2);
    expect(guessSyllables('boxes')).toBe(2);
  });
  it('maps syllables onto letters for the stress dots', () => {
    expect(syllableTexts('remember', syllabify('remember', 3))).toEqual(['re', 'mem', 'ber']);
    expect(syllabify('being', 2).map((s) => s.nucleus)).toEqual([1, 2]);
    expect(syllabify('walked', 1)).toEqual([{ start: 0, nucleus: 1 }]);
    expect(syllabify('time', 1)[0].nucleus).toBe(1);
  });
});

describe('rhymes', () => {
  const p = (w: string) => lex.pronounce(w).prons;
  it('classifies perfect, identical, near, assonance and consonance', () => {
    expect(compareAll(p('fire'), p('desire')).kind).toBe('perfect');
    expect(compareAll(p('heart'), p('apart')).kind).toBe('perfect');
    expect(compareAll(p('leave'), p('believe')).kind).toBe('identical');
    expect(compareAll(p('time'), p('mind')).kind).toBe('near');
    expect(compareAll(p('love'), p('enough')).kind).toBe('near');
    expect(compareAll(p('night'), p('like')).kind).toBe('assonance');
    expect(compareAll(p('heart'), p('short')).kind).toBe('consonance');
    expect(compareAll(p('fire'), p('river')).kind).toBe('none');
    expect(compare(p('time')[0], p('mind')[0]).score).toBeLessThan(1);
  });
  it('finds perfect rhymes, commonest first, grouped by syllables', () => {
    const r = findRhymes(idx, 'fire');
    const perfect = r.groups.find((g) => g.kind === 'perfect')!;
    expect(perfect.bySyl.map((b) => b.syl)).toEqual([...perfect.bySyl.map((b) => b.syl)].sort((a, b) => a - b));
    expect(words(r, 'perfect')).toEqual(expect.arrayContaining(['higher', 'desire', 'wire', 'tire']));
    expect(words(r, 'perfect')).not.toContain('fire');
    expect(r.tail).toBe('AY1 ER0');
  });
  it('near rhymes for slant pairs', () => {
    expect(words(findRhymes(idx, 'time'), 'near')).toEqual(expect.arrayContaining(['line', 'mine', 'fine']));
  });
  it('multi-syllable rhymes across words', () => {
    const multi = words(findRhymes(idx, 'fire away'), 'multi');
    expect(multi).toContain('higher day');
    expect(words(findRhymes(idx, 'lonely'), 'multi')).toContain('phone me');
    expect(words(findRhymes(idx, 'hold me'), 'multi')).toContain('told me');
  });
  it('common words only, unless asked', () => {
    const common = findRhymes(idx, 'night', { common: true });
    const all = findRhymes(idx, 'night', { common: false });
    const n = (r: RhymeResult) => r.groups.find((g) => g.kind === 'perfect')!.total;
    expect(n(all)).toBeGreaterThan(n(common));
    expect(common.groups.every((g) => g.bySyl.every((b) => b.hits.every((h) => h.tier <= 3)))).toBe(true);
  });
  it('a guessed word still rhymes by its spelling', () => {
    const r = findRhymes(idx, 'zibbly');
    expect(r.guessed).toBe(true);
    expect(r.groups.length).toBeGreaterThan(0);
  });
});

const L = (text: string, chords: number[] = []) => ({ text, chords });

describe('line analysis', () => {
  const song: SongInput = {
    title: 'River Night',
    bpm: 96,
    timeSig: '4/4',
    sections: [
      { id: 'v1', kind: 'verse', label: 'Verse 1', bars: 8, lines: [L('I walked along the river in the night'), L('The water held the colour of the sky'), L('And every star was burning out of sight'), L('I never even thought to wonder why')] },
      { id: 'v2', kind: 'verse', label: 'Verse 2', bars: 8, lines: [L('Now the river runs through every single part of my old town'), L('The water held the colour of the sky'), L('I gave you all my fire'), L('You gave me your desire')] },
      { id: 'c', kind: 'chorus', label: 'Chorus', bars: 8, lines: [L('Hold me in the river'), L('Fire away'), L('Higher day')] },
    ],
  };
  const a = analyzeSong(lex, song);
  it('detects rhyme schemes', () => {
    expect(a.sections.v1.scheme).toBe('ABAB');
    expect(a.sections.v2.scheme).toBe('ABCC');
    expect(a.sections.c.scheme).toBe('ABB');
    expect(a.sections.v1.lines[1].rhyme).toMatchObject({ letter: 'B', shared: true, slant: false });
    expect(a.sections.c.lines[0].rhyme?.shared).toBe(false);
  });
  it('marks slant rhymes lighter', () => {
    const s = analyzeSong(lex, { ...song, sections: [{ id: 'x', kind: 'verse', label: 'Verse', bars: 4, lines: [L('Give me some time'), L('Out of my mind')] }] });
    expect(s.sections.x.scheme).toBe('AA');
    expect(s.sections.x.lines[1].rhyme?.slant).toBe(true);
  });
  it('compares matching lines across verses', () => {
    const l1 = a.sections.v2.lines[0];
    expect(l1.syl).toBe(16);
    expect(l1.match).toMatchObject({ label: 'Verse 1', line: 1, syl: 10, diff: 6, level: 2 });
    expect(a.sections.v2.lines[1].match?.level).toBe(0);
    // The first verse is compared with the second.
    expect(a.sections.v1.lines[0].match).toMatchObject({ label: 'Verse 2', syl: 16, level: 2 });
    // "every" sings as 2 or 3: within the range isn't a mismatch.
    const r = analyzeSong(lex, { ...song, sections: [
      { id: 'a', kind: 'verse', label: 'Verse 1', bars: 4, lines: [L('every single day')] },
      { id: 'b', kind: 'verse', label: 'Verse 2', bars: 4, lines: [L('a little sunny day')] },
    ] });
    expect(r.sections.b.lines[0].match?.level).toBe(0);
  });
  it('stresses: function words weak, content words strong', () => {
    const syls = a.sections.c.lines[0].syls;
    expect(syls.map((s) => s.stress)).toEqual([1, 0, 0, 0, 1, 0]);
    expect(syls[4].text).toBe('ri');
  });
  it('hints: well-worn rhymes, repeated words, title in the chorus', () => {
    expect(a.sections.v2.hints.map((h) => h.id)).toContain('cliche:desire/fire');
    expect(a.titleInChorus).toBe(false);
    expect(a.hints[0].kind).toBe('title');
    const t = analyzeSong(lex, { ...song, title: 'Fire Away' });
    expect(t.titleInChorus).toBe(true);
    const rep = analyzeSong(lex, { ...song, sections: [{ id: 'r', kind: 'verse', label: 'Verse', bars: 4, lines: [L('baby baby'), L('oh baby')] }] });
    expect(rep.sections.r.hints.map((h) => h.id)).toContain('repeat:baby');
  });
  it('fits lines to their bars, naming the words in its hints', () => {
    const r = analyzeSong(lex, { ...song, sections: [{ id: 'f', kind: 'verse', label: 'Verse', bars: 4, lines: [L('The kitchen light is always on', [0, 15]), L('so')] }] });
    const fit = r.sections.f.lines[0].fit!;
    expect(fit.cells).toBe(8);
    expect(fit.pos[0]).toBe(0);
    expect(fit.warnings.map((w) => w.text)).toEqual(['The chord lands on “The” (unstressed): “kitchen” wants the beat']);
  });
  it('is fast: 60 lines well under 20 ms', () => {
    const lines = Array.from({ length: 10 }, (_, i) => L(song.sections[0].lines[i % 4].text, [0, 20]));
    const big = { ...song, sections: Array.from({ length: 6 }, (_, k) => ({ id: 's' + k, kind: 'verse', label: 'V' + k, bars: 20, lines })) };
    analyzeSong(lex, big);
    const t = performance.now();
    for (let k = 0; k < 10; k++) analyzeSong(lex, big);
    expect((performance.now() - t) / 10).toBeLessThan(20);
  });
});

describe('prosody fit', () => {
  const m44 = meter('4/4', 90);
  const S = (pattern: string) => pattern.split('').map((c, k) => ({ stress: c === '1' ? 1 : 0, text: 's' + k }));
  it('reads time signatures', () => {
    expect(meter('4/4', 120)).toMatchObject({ cells: 4, perBeat: 1, cellSec: 0.5, strong: [0, 2] });
    expect(meter('6/8', 60)).toMatchObject({ cells: 6, perBeat: 3, strong: [0, 3] });
    expect(meter('6/8', 60).cellSec).toBeCloseTo(1 / 3);
    expect(meter('3/4', 90).strong).toEqual([0]);
  });
  it('lays syllables an eighth apart, stressed ones up to the beat', () => {
    // "the NIGHT is YOUNG": the(0) NIGHT(1) is(1.5) YOUNG(2)
    const f = fitLine({ syls: S('0101'), anchors: [], bars: 1, meter: m44 });
    expect(f.pos).toEqual([0, 1, 1.5, 2]);
    expect(f.cells).toBe(4);
    expect(f.warnings).toEqual([]);
  });
  it('pins chords to downbeats and puts a pickup before the first', () => {
    // a chord on syllable 1 and one on syllable 3, two bars: beats 0 and 4.
    const f = fitLine({ syls: S('01010'), anchors: [1, 3], bars: 2, meter: m44 });
    expect(f.pos[0]).toBe(-0.5);
    expect(f.pos[1]).toBe(0);
    expect(f.pos[3]).toBe(4);
  });
  it('warns when a chord lands on an unstressed syllable before a stressed one', () => {
    const f = fitLine({ syls: S('01'), anchors: [0], bars: 1, meter: m44 });
    expect(f.warnings.map((w) => w.kind)).toEqual(['weak-on-chord']);
    expect(f.warnings[0].syl).toBe(0);
  });
  it('warns when a line is crowded at the tempo', () => {
    const n = 20;
    const f = fitLine({ syls: S('0'.repeat(n)), anchors: [], bars: 1, meter: meter('4/4', 120) });
    expect(f.perBeat).toBe(5);
    expect(f.perSec).toBe(10);
    expect(f.warnings[0].kind).toBe('crowded');
    const ok = fitLine({ syls: S('0'.repeat(8)), anchors: [], bars: 1, meter: meter('4/4', 90) });
    expect(ok.perSec).toBeLessThan(MAX_PER_SEC);
    expect(ok.warnings).toEqual([]);
  });
});

describe('worker protocol', () => {
  const handler = createHandler(async (url) => {
    if (url === 'dict') return DICT;
    if (url === 'rel') return encodeRelated(new Map([['happy', ['glad', 'cheerful']]]));
    throw new Error('404 ' + url);
  });
  it('answers each envelope with its id, a result or an error', async () => {
    const init = (await answer(handler, { id: 1, type: 'init', dict: 'dict', related: 'rel' })) as Extract<Reply, { ok: true }>;
    expect(init).toMatchObject({ id: 1, ok: true });
    expect((init.result as { words: number }).words).toBe(lex.size);
    const w = await answer(handler, { id: 2, type: 'word', word: 'Remember' });
    expect(w).toMatchObject({ id: 2, ok: true, result: { word: 'remember', syllables: 3, stress: [0, 1, 0], parts: ['re', 'mem', 'ber'] } });
    expect(await answer(handler, { id: 3, type: 'related', word: 'happier' })).toMatchObject({ ok: true });
    expect(await answer(handler, { id: 4, type: 'related', word: 'happy' })).toMatchObject({ result: { words: ['glad', 'cheerful'] } });
    const bad = await answer(handler, { id: 5, type: 'nope' } as unknown as Envelope);
    expect(bad).toMatchObject({ id: 5, ok: false });
    const found = (await answer(handler, { id: 6, type: 'find', pattern: 'fir*' })) as Extract<Reply, { ok: true }>;
    expect(found.result).toContain('fire');
  });
  it('refuses work before the dictionary is loaded', async () => {
    const h = createHandler(async () => DICT);
    expect(await answer(h, { id: 9, type: 'word', word: 'fire' })).toMatchObject({ ok: false, error: 'the dictionary is not loaded' });
  });
  it('the client matches replies to requests, out of order too', async () => {
    const sent: Envelope[] = [];
    const port: Port = { postMessage: (m) => sent.push(m), onmessage: null };
    const c = new LyricClient(port);
    const a = c.call({ type: 'rhymes', text: 'fire' });
    const b = c.call({ type: 'word', word: 'fire' });
    expect(sent.map((m) => m.type)).toEqual(['rhymes', 'word']);
    const replies = await Promise.all(sent.map((m) => answer(handler, m)));
    port.onmessage!({ data: replies[1] });
    port.onmessage!({ data: replies[0] });
    expect((await b).syllables).toBe(2);
    expect((await a).groups.length).toBeGreaterThan(0);
    const failing = c.call({ type: 'word', word: 'x' });
    c.fail('gone');
    await expect(failing).rejects.toThrow('gone');
    expect(c.waiting).toBe(0);
  });
});

describe('picking words in the lyrics', () => {
  it('the line ending and whole selected words', () => {
    expect(lineEnding('I will fire away,')).toBe('fire away');
    expect(selectedWords('I will fire away', 8, 13)).toBe('fire away');
    expect(selectedWords('I will fire away', 3, 3)).toBe('');
  });
});

describe('the word bank', () => {
  it("isn't part of the song's text", () => {
    const st = { v: 2 as const, sections: [{ id: 'a', name: '', kind: 'verse' as const, chords: [['G']], lyrics: [{ text: 'hello', chords: [] }], repeat: 1 }] };
    expect(draftContent({ ...st, words: ['ember', 'fire away'] })).toBe(draftContent(st));
  });
});
