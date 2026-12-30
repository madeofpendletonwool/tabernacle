// Search: the server's results (GET /api/search, see search.go), the pieces
// of a result the palette shows, recent searches, and a small search over
// the songs saved on this device for when the server can't be reached.
// Pure functions, so they're tested and work offline.

import type { GroupRef, Person, Song } from './api';
import { looksLikeChord } from './music';
import { parseTab, type Token } from './tabparse';
import { groupLibrary } from './library';
import { canonicalType } from './parts';

/** Matched words in titles and snippets sit between these (never in song text). */
export const MARK_OPEN = '\u0001';
export const MARK_CLOSE = '\u0002';

export interface SearchGroup {
  key: string;
  title: string;
  artist: string;
  artist_id: number | null;
  /** The version to open, and (lyrics and chord matches) the source line of the match. */
  open: number;
  line?: number;
  title_hl: string;
  artist_hl: string;
  snippet?: string;
  versions: Song[];
  score: number;
}

export interface SearchSetlist {
  id: number;
  name: string;
  name_hl: string;
  song_count: number;
  owner: Person;
  access: string;
  via_groups?: GroupRef[];
  /** Found through this song in it. */
  contains?: string;
}

export interface SearchArtist {
  id: number;
  name: string;
  name_hl: string;
  image_url: string;
  song_count: number;
}

export interface SearchBand {
  id: number;
  name: string;
  name_hl: string;
  emoji: string;
  color: string;
  member_count: number;
}

export interface SearchNote {
  song_id: number;
  title: string;
  artist: string;
  snippet: string;
}

export interface SearchResult {
  query: string;
  songs: SearchGroup[];
  lyrics: SearchGroup[];
  chords: SearchGroup[];
  setlists: SearchSetlist[];
  artists: SearchArtist[];
  bands: SearchBand[];
  notes: SearchNote[];
  /** Nothing matched as typed: `songs` holds close matches. */
  fuzzy: boolean;
  suggestion?: string;
  took_ms: number;
  /** Searched the songs saved on this device (the server couldn't be reached). */
  offline?: boolean;
}

export const emptyResult = (query = ''): SearchResult => ({
  query,
  songs: [],
  lyrics: [],
  chords: [],
  setlists: [],
  artists: [],
  bands: [],
  notes: [],
  fuzzy: false,
  took_ms: 0,
});

export const resultCount = (r: SearchResult) =>
  r.songs.length + r.lyrics.length + r.chords.length + r.setlists.length + r.artists.length + r.bands.length + r.notes.length;

// ---- Showing marked text ----

export interface Part {
  text: string;
  hit: boolean;
}

/**
 * Splits marked text into plain and matched parts, for rendering as text
 * nodes (so it's escaped like any other text: a song with "<b>" in it shows
 * "<b>"). Stray or unbalanced markers are tolerated and dropped.
 */
export function snippetParts(s: string | undefined | null): Part[] {
  const out: Part[] = [];
  let hit = false;
  let cur = '';
  const push = () => {
    if (!cur) return;
    const last = out[out.length - 1];
    if (last && last.hit === hit) last.text += cur;
    else out.push({ text: cur, hit });
    cur = '';
  };
  for (const ch of s ?? '') {
    if (ch === MARK_OPEN || ch === MARK_CLOSE) {
      push();
      hit = ch === MARK_OPEN;
    } else cur += ch;
  }
  push();
  return out;
}

/** The text without markers. */
export const plainText = (s: string | undefined | null) => (s ?? '').replace(/[\u0001\u0002]/g, '');

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
/** Marked text as safe HTML: everything escaped, matches in <mark>. */
export function snippetHTML(s: string | undefined | null): string {
  return snippetParts(s)
    .map((p) => {
      const t = p.text.replace(/[&<>"']/g, (c) => ESC[c]);
      return p.hit ? `<mark>${t}</mark>` : t;
    })
    .join('');
}

// ---- Where a result opens ----

export type Section = 'songs' | 'lyrics' | 'chords';

/** A song result's link: title matches open the person's instrument (?pick), lyric and chord matches the exact version at the line. */
export function groupHref(g: SearchGroup, section: Section): string {
  if (section !== 'songs' && g.line != null) return `/song/${g.open}?line=${g.line}`;
  return `/song/${g.open}?pick=1`;
}

// ---- Parsing (mirrors parseSearch in search.go) ----

export interface Term {
  text: string;
  field: '' | 'title' | 'artist' | 'lyrics' | 'chords';
  phrase: boolean;
  neg: boolean;
}

export interface ParsedQuery {
  terms: Term[];
  types: string[];
  key: string;
  in: '' | 'mine' | 'shared' | 'band';
  fav: boolean;
}

const TYPE_FILTERS: Record<string, string[]> = {
  chords: ['Chords'],
  chord: ['Chords'],
  tab: ['Tabs'],
  tabs: ['Tabs'],
  guitar: ['Chords', 'Tabs'],
  bass: ['Bass Tabs'],
  uke: ['Ukulele Chords'],
  ukulele: ['Ukulele Chords'],
  drums: ['Drum Tabs'],
  drum: ['Drum Tabs'],
};

const FIELDS: Record<string, string> = {
  title: 'title',
  artist: 'artist',
  by: 'artist',
  lyrics: 'lyrics',
  lyric: 'lyrics',
  chords: 'chords',
  chord: 'chords',
  type: 'type',
  key: 'key',
  in: 'in',
  is: 'is',
};

const isWordChar = (c: string) => /[\p{L}\p{N}]/u.test(c);
const hasWordChars = (s: string) => /[\p{L}\p{N}]/u.test(s);

export function parseQuery(q: string): ParsedQuery {
  const out: ParsedQuery = { terms: [], types: [], key: '', in: '', fav: false };
  const rs = [...q.trim()].slice(0, 300);
  let i = 0;
  const space = (c: string | undefined) => c !== undefined && /\s/.test(c);
  while (i < rs.length) {
    if (space(rs[i])) {
      i++;
      continue;
    }
    let neg = false;
    if (rs[i] === '-' && i + 1 < rs.length && !space(rs[i + 1]) && rs[i + 1] !== '-') {
      neg = true;
      i++;
    }
    let field = '';
    let j = i;
    while (j < rs.length && /\p{L}/u.test(rs[j])) j++;
    if (j < rs.length && j > i && rs[j] === ':') {
      field = FIELDS[rs.slice(i, j).join('').toLowerCase()] ?? '';
      if (field) i = j + 1;
    }
    let val: string;
    let phrase = false;
    if (rs[i] === '"') {
      let k = i + 1;
      while (k < rs.length && rs[k] !== '"') k++;
      val = rs.slice(i + 1, k).join('');
      phrase = true;
      i = k + 1;
    } else {
      let k = i;
      while (k < rs.length && !space(rs[k])) k++;
      val = rs.slice(i, k).join('');
      i = k;
    }
    val = val.trim();
    if (!val) continue;
    const lower = val.toLowerCase();
    if (field === 'type') {
      out.types.push(...(TYPE_FILTERS[lower] ?? ['\u0000none']));
      continue;
    }
    if (field === 'key') {
      out.key = val;
      continue;
    }
    if (field === 'in') {
      if (['mine', 'me', 'my', 'own'].includes(lower)) out.in = 'mine';
      else if (lower === 'shared') out.in = 'shared';
      else if (['band', 'bands', 'group', 'groups'].includes(lower)) out.in = 'band';
      continue;
    }
    if (field === 'is') {
      if (['fav', 'favorite', 'favourite', 'starred'].includes(lower)) out.fav = true;
      continue;
    }
    if (!hasWordChars(val)) continue;
    out.terms.push({ text: val, field: field as Term['field'], phrase, neg });
  }
  return out;
}

/** A word naming a chord: as written ("Am", "F#m7"), or lower case when it can't be a word ("cadd9"). */
export function chordish(w: string): boolean {
  if (looksLikeChord(w)) return true;
  if (!w || w.length > 10) return false;
  return looksLikeChord(w[0].toUpperCase() + w.slice(1)) && /[0-9#/+]/.test(w.slice(1));
}

/** The query is only chord names, two or more: a progression. */
export function progression(q: ParsedQuery): string[] | null {
  const out: string[] = [];
  for (const t of q.terms) {
    if (t.neg) continue;
    if (t.field && t.field !== 'chords') return null;
    for (const w of t.text.split(/\s+/).filter(Boolean)) {
      if (!chordish(w)) return null;
      out.push(w);
    }
  }
  return out.length >= 2 ? out : null;
}

/** One spelling per chord (mirrors chordToken in search_text.go). */
export function chordKey(name: string): string {
  let n = name.trim().replace(/♯/g, '#').replace(/♭/g, 'b');
  if (!looksLikeChord(n) && chordish(n)) n = n[0].toUpperCase() + n.slice(1);
  const m = /^([A-G](?:#|b)?)((?:6\/9|[^/\s])*)(?:\/([A-G](?:#|b)?))?$/.exec(n);
  if (m) {
    let suf = m[2];
    if (suf.startsWith('M') && !suf.startsWith('Maj')) suf = 'maj' + suf.slice(1);
    n = m[1] + suf + (m[3] ? '/' + m[3] : '');
  }
  return n.toLowerCase().replace(/[^a-z0-9#/+]/g, '');
}

/** Lower case without accents (like the server's tokenizer). */
export const foldText = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase();

const wordsOf = (s: string) => foldText(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Marks the words of text starting with one of the (folded) query words. */
export function markText(text: string, words: string[]): string {
  if (!words.length) return text;
  return text.replace(/[\p{L}\p{N}]+/gu, (w) => {
    const f = foldText(w);
    let n = 0;
    for (const q of words) if (q && f.startsWith(q)) n = Math.max(n, q.length);
    if (!n) return w;
    // The fold keeps length for nearly everything; if not, mark the whole word.
    const cut = f.length === w.length ? n : w.length;
    return MARK_OPEN + w.slice(0, cut) + MARK_CLOSE + w.slice(cut);
  });
}

/** Shortens a marked line to about n characters around its first match. */
export function clipAround(line: string, n = 120): string {
  const cs = [...line];
  if (cs.length <= n) return line;
  const at = Math.max(0, cs.indexOf(MARK_OPEN));
  let from = Math.max(0, at - Math.floor(n / 3));
  const to = Math.min(cs.length, from + n);
  from = Math.max(0, to - n);
  while (from > 0 && from < at && !/\s/.test(cs[from - 1])) from++;
  let out = cs.slice(from, to).join('');
  const opens = out.split(MARK_OPEN).length - 1;
  const closes = out.split(MARK_CLOSE).length - 1;
  if (opens > closes) out += MARK_CLOSE;
  const c = out.indexOf(MARK_CLOSE);
  const o = out.indexOf(MARK_OPEN);
  if (c >= 0 && (o < 0 || c < o)) out = MARK_OPEN + out;
  return (from > 0 ? '…' : '') + out + (to < cs.length ? '…' : '');
}

// ---- Recent searches (per person, on this device) ----

const RECENT_MAX = 8;
const recentKey = (user: number) => `tbn.search.recent.u${user}`;

export function loadRecent(user: number, store: Pick<Storage, 'getItem'> = localStorage): string[] {
  try {
    const v = JSON.parse(store.getItem(recentKey(user)) ?? '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

/** Puts a search at the top of the list (once; the same words in other case count as one). */
export function pushRecent(user: number, q: string, store: Pick<Storage, 'getItem' | 'setItem'> = localStorage): string[] {
  q = q.trim();
  if (!q) return loadRecent(user, store);
  const list = [q, ...loadRecent(user, store).filter((x) => x.toLowerCase() !== q.toLowerCase())].slice(0, RECENT_MAX);
  store.setItem(recentKey(user), JSON.stringify(list));
  return list;
}

export function clearRecent(user: number, store: Pick<Storage, 'removeItem'> = localStorage) {
  store.removeItem(recentKey(user));
}

// ---- Offline: the songs saved on this device ----

interface Line {
  n: number;
  text: string;
  fold: string;
  words: string[];
}

interface Entry {
  song: Song;
  meta: string[]; // title + artist words
  metaFold: string;
  lines: Line[];
  chords: { name: string; key: string; line: number }[];
}

export interface OfflineIndex {
  entries: Entry[];
}

/** Builds the in-memory index from saved songs (those without text still match on title and artist). */
export function buildOfflineIndex(songs: Song[]): OfflineIndex {
  const entries: Entry[] = [];
  for (const song of songs) {
    const lines: Line[] = [];
    const chords: Entry['chords'] = [];
    const addChords = (tokens: Token[], line: number) => {
      for (const t of tokens) if (t.chord && t.text) chords.push({ name: t.text, key: chordKey(t.text), line });
    };
    const addLine = (n: number, text: string) => {
      if (!text.trim()) return;
      lines.push({ n, text, fold: foldText(text).replace(/\s+/g, ' '), words: wordsOf(text) });
    };
    if (song.content) {
      for (const b of parseTab(song.content, song.format)) {
        if (b.kind === 'pair') {
          addChords(b.tokens, b.line);
          addLine(b.line + 1, b.lyric);
        } else if (b.kind === 'chords') addChords(b.tokens, b.line);
        else if (b.kind === 'text') addLine(b.line, b.text);
        else if (b.kind === 'tab') for (const l of b.lines) if (l.kind === 'chords') addChords(l.tokens, l.line);
      }
    }
    const metaText = `${song.title} ${song.artist}`;
    entries.push({ song, meta: wordsOf(metaText), metaFold: foldText(metaText).replace(/\s+/g, ' '), lines, chords });
  }
  return { entries };
}

type Matcher = (words: string[], fold: string) => boolean;

function termMatcher(t: Term): Matcher | null {
  const ws = wordsOf(t.text);
  if (!ws.length) return null;
  if (t.phrase || ws.length > 1) {
    const phrase = ws.join(' ');
    return (_w, fold) => fold.replace(/[^\p{L}\p{N}]+/gu, ' ').includes(phrase);
  }
  const w = ws[0];
  return (words) => (w.length >= 2 ? words.some((x) => x.startsWith(w)) : words.includes(w));
}

function findSeq(keys: string[], seq: string[]): number {
  outer: for (let i = 0; i + seq.length <= keys.length; i++) {
    for (let j = 0; j < seq.length; j++) if (keys[i + j] !== seq[j]) continue outer;
    return i;
  }
  return -1;
}

export interface OfflineOptions {
  me: number;
  limit?: number;
  artistId?: number;
}

/**
 * Searches the saved songs: every word must match (title, artist or
 * lyrics; prefixes count), phrases in a row, chord names and progressions
 * in the chords. Same shape as the server's answer, `offline: true`.
 */
export function searchOffline(index: OfflineIndex, query: string, o: OfflineOptions): SearchResult {
  const res = { ...emptyResult(query), offline: true };
  const limit = o.limit ?? 8;
  const q = parseQuery(query);
  const prog = progression(q);
  const pos = q.terms.filter((t) => !t.neg);
  const neg = q.terms.filter((t) => t.neg);
  if (!pos.length && !q.types.length && !q.key && !q.in && !q.fav) return res;
  const types = new Set(q.types.map(canonicalType));
  // A chord progression marks no title words (the D of "Down").
  const markWords = prog ? [] : pos.filter((t) => t.field !== 'lyrics' && t.field !== 'chords').flatMap((t) => wordsOf(t.text));

  type Hit = { song: Song; section: 'songs' | 'lyrics' | 'chords'; score: number; line?: number; snippet?: string };
  const hits: Hit[] = [];
  for (const e of index.entries) {
    const s = e.song;
    if (o.artistId && s.artist_id !== o.artistId) continue;
    if (types.size && !types.has(canonicalType(s.type))) continue;
    if (q.key && s.key.toLowerCase() !== q.key.toLowerCase()) continue;
    if (q.fav && !s.favorite) continue;
    if (q.in === 'mine' && s.owner_id !== o.me) continue;
    if (q.in === 'band' && (s.owner_id === o.me || !s.via_groups?.length)) continue;
    if (q.in === 'shared' && (s.owner_id === o.me || s.via_groups?.length)) continue;
    const keys = e.chords.map((c) => c.key);

    // Each term: where it matches.
    let metaAll = true;
    let ok = true;
    const lineHits = new Map<number, number>();
    let chordAt = -1;
    let chordLen = 0;
    for (const t of pos) {
      const words = t.text.split(/\s+/).filter(Boolean);
      const isChords = t.field === 'chords' || (!t.field && !t.phrase && words.every(chordish));
      if (t.field === 'chords' || (prog && isChords)) {
        metaAll = false;
        continue; // progression / chords: below
      }
      const m = termMatcher(t);
      if (!m) continue;
      const inTitle = t.field !== 'lyrics' && (t.field === 'artist' ? m(wordsOf(s.artist), foldText(s.artist)) : t.field === 'title' ? m(wordsOf(s.title), foldText(s.title)) : m(e.meta, e.metaFold));
      let inLyrics = false;
      if (!t.field || t.field === 'lyrics') {
        for (const l of e.lines) {
          if (m(l.words, l.fold)) {
            inLyrics = true;
            lineHits.set(l.n, (lineHits.get(l.n) ?? 0) + 1);
          }
        }
      }
      let inChords = false;
      if (isChords && !t.field) {
        const at = findSeq(keys, words.map(chordKey));
        if (at >= 0) {
          inChords = true;
          if (chordAt < 0) [chordAt, chordLen] = [at, words.length];
        }
      }
      if (!inTitle) metaAll = false;
      if (!inTitle && !inLyrics && !inChords) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    // A progression, or chords: terms.
    const seqs = [...(prog ? [prog] : []), ...pos.filter((t) => t.field === 'chords').map((t) => t.text.split(/\s+/).filter(Boolean))];
    for (const seq of seqs) {
      const at = findSeq(keys, seq.map(chordKey));
      if (at < 0) {
        ok = false;
        break;
      }
      if (chordAt < 0 || seq.length > chordLen) [chordAt, chordLen] = [at, seq.length];
    }
    if (!ok) continue;
    if (neg.some((t) => {
      const m = termMatcher(t);
      return !!m && (m(e.meta, e.metaFold) || e.lines.some((l) => m(l.words, l.fold)));
    }))
      continue;
    if (!pos.length) {
      hits.push({ song: s, section: 'songs', score: 1 });
      continue;
    }
    if (metaAll && !prog) {
      const t = foldText(s.title);
      const whole = foldText(pos.map((x) => x.text).join(' '));
      hits.push({ song: s, section: 'songs', score: 10 + (t === whole ? 20 : t.startsWith(whole) ? 8 : 0) + (s.favorite ? 2 : 0) + (s.owner_id === o.me ? 1 : 0) });
      continue;
    }
    // The line with the most matched words.
    let best = -1;
    let bestN = 0;
    for (const [n, c] of lineHits) if (c > bestN || (c === bestN && n < best)) [best, bestN] = [n, c];
    if (best >= 0 && !prog) {
      const text = e.lines.find((l) => l.n === best)!.text;
      const lyricWords = pos.filter((t) => !t.field || t.field === 'lyrics').flatMap((t) => wordsOf(t.text));
      hits.push({ song: s, section: 'lyrics', score: bestN + (s.favorite ? 0.5 : 0), line: best, snippet: clipAround(markText(text.trim(), lyricWords)) });
    } else if (chordAt >= 0) {
      const from = Math.max(0, chordAt - 2);
      const to = Math.min(e.chords.length, chordAt + chordLen + 3);
      const names = e.chords.slice(from, to).map((c, k) => {
        const i = from + k;
        return (i === chordAt ? MARK_OPEN : '') + c.name + (i === chordAt + chordLen - 1 ? MARK_CLOSE : '');
      });
      const snippet = (from > 0 ? '… ' : '') + names.join(' ') + (to < e.chords.length ? ' …' : '');
      hits.push({ song: s, section: 'chords', score: chordLen, line: e.chords[chordAt].line, snippet });
    }
  }

  for (const section of ['songs', 'lyrics', 'chords'] as const) {
    const list = hits.filter((h) => h.section === section);
    const byId = new Map(list.map((h) => [h.song.id, h]));
    const groups: SearchGroup[] = groupLibrary(list.map((h) => h.song)).map((versions) => {
      const best = versions.reduce((a, b) => (byId.get(b.id)!.score > byId.get(a.id)!.score ? b : a));
      const h = byId.get(best.id)!;
      return {
        key: 'g' + versions[0].id,
        title: best.title,
        artist: best.artist,
        artist_id: best.artist_id,
        open: best.id,
        line: h.line,
        title_hl: markText(best.title, markWords),
        artist_hl: markText(best.artist, markWords),
        snippet: h.snippet,
        versions,
        score: h.score,
      };
    });
    groups.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
    res[section] = groups.slice(0, limit);
  }
  // Notes: their own, saved with the song list.
  const noteWords = pos.filter((t) => !t.field).flatMap((t) => wordsOf(t.text));
  if (noteWords.length && !o.artistId) {
    for (const e of index.entries) {
      const n = e.song.notes;
      if (!n || !noteWords.every((w) => foldText(n).includes(w))) continue;
      const line = n.split('\n').find((l) => noteWords.some((w) => foldText(l).includes(w))) ?? n;
      res.notes.push({ song_id: e.song.id, title: e.song.title, artist: e.song.artist, snippet: clipAround(markText(line.trim(), noteWords)) });
      if (res.notes.length >= 5) break;
    }
  }
  return res;
}
