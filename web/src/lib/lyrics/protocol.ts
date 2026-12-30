// The lyric worker's messages, and what answers them (the handler runs in
// the worker; tests run it directly). Every request carries an id; every
// reply has the same id and either a result or an error.

import { decodeDict, decodeRelated } from './codec';
import { analyzeSong, type SongA, type SongInput } from './analysis';
import { Lexicon, normalize } from './lexicon';
import { COMMON_TIER, findRhymes, RhymeIndex, wordInfo, type RhymeResult, type WordInfo } from './rhyme';
import { RARE_TIER } from './codec';

export type LyricRequest =
  | { type: 'init'; dict: string; related?: string }
  | { type: 'word'; word: string }
  | { type: 'rhymes'; text: string; common?: boolean; limit?: number }
  | { type: 'related'; word: string }
  | { type: 'analyze'; song: SongInput }
  | { type: 'find'; pattern: string; common?: boolean };

export interface InitResult {
  words: number;
  /** Fetching and unzipping the file, and reading it. */
  loadMs: number;
  decodeMs: number;
}
export interface RelatedResult {
  word: string;
  words: string[];
}

export interface Results {
  init: InitResult;
  word: WordInfo;
  rhymes: RhymeResult;
  related: RelatedResult;
  analyze: SongA;
  find: string[];
}

export type Envelope = LyricRequest & { id: number };
export type Reply = { id: number; ok: true; result: unknown } | { id: number; ok: false; error: string };

/** How the handler gets a data file's text (the worker: fetch and gunzip). */
export type LoadText = (url: string) => Promise<string>;

export function createHandler(load: LoadText) {
  let lex: Lexicon | null = null;
  let index: RhymeIndex | null = null;
  let related: Map<string, string[]> | null = null;
  let relatedUrl = '';
  let loading: Promise<InitResult> | null = null;

  const need = () => {
    if (!lex) throw new Error('the dictionary is not loaded');
    return lex;
  };
  const rhymeIndex = () => (index ??= new RhymeIndex(need()));

  async function init(dict: string, rel = ''): Promise<InitResult> {
    relatedUrl = rel;
    loading ??= (async () => {
      const t0 = performance.now();
      const text = await load(dict);
      const t1 = performance.now();
      lex = new Lexicon(decodeDict(text));
      const t2 = performance.now();
      return { words: lex.size, loadMs: t1 - t0, decodeMs: t2 - t1 };
    })();
    try {
      return await loading;
    } catch (e) {
      loading = null;
      throw e;
    }
  }

  async function relatedFor(raw: string): Promise<RelatedResult> {
    const word = normalize(raw);
    if (!related) {
      if (!relatedUrl) return { word, words: [] };
      related = decodeRelated(await load(relatedUrl));
    }
    for (const w of [word, word.replace(/(?:'s|s|es|ed|ing|ly)$/, ''), word.replace(/(?:ied|ies)$/, 'y'), word.replace(/(?:ed|ing)$/, 'e')]) {
      const hit = related.get(w);
      if (hit) return { word: w, words: hit };
    }
    return { word, words: [] };
  }

  function find(pattern: string, common = true): string[] {
    const l = need();
    const p = pattern.trim().toLowerCase().replace(/[\u2018\u2019]/g, "'");
    if (!/^[a-z'*?-]{1,40}$/.test(p)) return [];
    const re = new RegExp('^' + p.replace(/[?]/g, '.').replace(/\*/g, '.*') + '$');
    const max = common ? COMMON_TIER : RARE_TIER - 1;
    const out: { w: string; t: number }[] = [];
    const { words, tiers } = l.data;
    for (let i = 0; i < words.length; i++) if (tiers[i] <= max && /^[a-z]/.test(words[i]) && re.test(words[i])) out.push({ w: words[i], t: tiers[i] });
    return out
      .sort((a, b) => a.t - b.t || a.w.length - b.w.length || (a.w < b.w ? -1 : 1))
      .slice(0, 120)
      .map((x) => x.w);
  }

  return async function handle(req: LyricRequest): Promise<Results[LyricRequest['type']]> {
    switch (req.type) {
      case 'init':
        return init(req.dict, req.related);
      case 'word':
        return wordInfo(need(), req.word);
      case 'rhymes':
        return findRhymes(rhymeIndex(), req.text, { common: req.common, limit: req.limit });
      case 'related':
        return relatedFor(req.word);
      case 'analyze':
        return analyzeSong(need(), req.song);
      case 'find':
        return find(req.pattern, req.common);
      default:
        throw new Error('unknown request ' + (req as { type: string }).type);
    }
  };
}

/** Answers one envelope (what the worker does with each message). */
export async function answer(handle: ReturnType<typeof createHandler>, msg: Envelope): Promise<Reply> {
  try {
    const { id, ...req } = msg;
    return { id, ok: true, result: await handle(req as LyricRequest) };
  } catch (e) {
    return { id: msg.id, ok: false, error: (e as Error).message || String(e) };
  }
}

/** Something to post messages to and hear from: a Worker, or a stand-in in tests. */
export interface Port {
  postMessage(msg: Envelope): void;
  onmessage: ((e: { data: Reply }) => void) | null;
}

/** The page's side: a promise per request. */
export class LyricClient {
  private seq = 0;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private port: Port;

  constructor(port: Port) {
    this.port = port;
    port.onmessage = (e) => {
      const r = e.data;
      const p = this.pending.get(r.id);
      if (!p) return;
      this.pending.delete(r.id);
      if (r.ok) p.resolve(r.result);
      else p.reject(new Error(r.error));
    };
  }

  call<T extends LyricRequest['type']>(req: Extract<LyricRequest, { type: T }>): Promise<Results[T]> {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.port.postMessage({ ...req, id } as Envelope);
    });
  }

  /** Every request still waiting fails (the worker died). */
  fail(error: string) {
    for (const p of this.pending.values()) p.reject(new Error(error));
    this.pending.clear();
  }

  get waiting() {
    return this.pending.size;
  }
}

/** A data file's bytes as text: gunzipped if they're gzip (whatever the server did with them). */
export async function bytesToText(bytes: Uint8Array): Promise<string> {
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
    return await new Response(stream).text();
  }
  return new TextDecoder().decode(bytes);
}
