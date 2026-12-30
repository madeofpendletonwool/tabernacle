import { describe, expect, it } from 'vitest';
import type { Song } from './api';
import {
  buildOfflineIndex,
  chordKey,
  chordish,
  clearRecent,
  clipAround,
  groupHref,
  loadRecent,
  MARK_CLOSE as C,
  MARK_OPEN as O,
  markText,
  parseQuery,
  plainText,
  progression,
  pushRecent,
  searchOffline,
  snippetHTML,
  snippetParts,
  type SearchGroup,
} from './search';

let next = 1;
const song = (over: Partial<Song>): Song =>
  ({
    id: next++,
    owner_id: 1,
    ug_id: null,
    title: 'Song',
    artist: 'Someone',
    type: 'Chords',
    format: 'ug',
    key: '',
    artist_id: 1,
    ug_song_id: null,
    version: null,
    rating: null,
    votes: null,
    favorite: false,
    notes: '',
    access: 'owner',
    created_at: '2026-01-01T00:00:00Z',
    last_opened_at: null,
    ...over,
  }) as Song;

const WONDERWALL = `[Intro]
[ch]Em7[/ch]  [ch]G[/ch]  [ch]Dsus4[/ch]  [ch]A7sus4[/ch]

[Verse 1]
[ch]Em7[/ch]            [ch]G[/ch]
Sunday is gonna be the one
           [ch]Dsus4[/ch]              [ch]A7sus4[/ch]
That they're gonna bring it home to you`;

describe('parseQuery', () => {
  it('reads words, phrases, fields and filters like the server', () => {
    const q = parseQuery('hey "let it be" artist:beatles -live type:bass key:Am in:band is:fav chords:"G D Em C" foo:bar');
    expect(q.types).toEqual(['Bass Tabs']);
    expect(q.key).toBe('Am');
    expect(q.in).toBe('band');
    expect(q.fav).toBe(true);
    expect(q.terms).toEqual([
      { text: 'hey', field: '', phrase: false, neg: false },
      { text: 'let it be', field: '', phrase: true, neg: false },
      { text: 'beatles', field: 'artist', phrase: false, neg: false },
      { text: 'live', field: '', phrase: false, neg: true },
      { text: 'G D Em C', field: 'chords', phrase: true, neg: false },
      { text: 'foo:bar', field: '', phrase: false, neg: false },
    ]);
  });

  it('never fails on odd input', () => {
    for (const s of ['"', '""', '***', 'title:', '"unclosed phrase', '-', '--x', '()', 'NEAR(', '🎸', 'é'.repeat(2000)]) {
      expect(() => parseQuery(s)).not.toThrow();
    }
    expect(parseQuery('"unclosed phrase').terms).toEqual([{ text: 'unclosed phrase', field: '', phrase: true, neg: false }]);
    expect(parseQuery('*** ( ) " - :').terms).toEqual([]);
    expect(parseQuery('type:banjo').types).toHaveLength(1); // matches nothing rather than everything
  });

  it('spots chords and progressions', () => {
    expect(chordish('Cadd9')).toBe(true);
    expect(chordish('cadd9')).toBe(true);
    expect(chordish('F#m')).toBe(true);
    expect(chordish('am')).toBe(false); // a word
    expect(chordish('hello')).toBe(false);
    expect(progression(parseQuery('G D Em C'))).toEqual(['G', 'D', 'Em', 'C']);
    expect(progression(parseQuery('G'))).toBeNull();
    expect(progression(parseQuery('hello world'))).toBeNull();
    expect(chordKey('CM7')).toBe(chordKey('Cmaj7'));
    expect(chordKey('C♯m')).toBe(chordKey('C#m'));
  });
});

describe('snippets', () => {
  it('splits marked text into parts', () => {
    expect(snippetParts(`a ${O}b${C} c`)).toEqual([
      { text: 'a ', hit: false },
      { text: 'b', hit: true },
      { text: ' c', hit: false },
    ]);
    expect(snippetParts('')).toEqual([]);
    expect(snippetParts(null)).toEqual([]);
    // Unbalanced or stray markers are dropped, never shown.
    expect(snippetParts(`${C}x ${O}y`)).toEqual([
      { text: 'x ', hit: false },
      { text: 'y', hit: true },
    ]);
    expect(plainText(`${O}Wonder${C}wall`)).toBe('Wonderwall');
  });

  it('escapes HTML: song text is never markup', () => {
    const s = `<img src=x onerror=alert(1)> & ${O}<b>"x"</b>${C}`;
    expect(snippetHTML(s)).toBe('&lt;img src=x onerror=alert(1)&gt; &amp; <mark>&lt;b&gt;&quot;x&quot;&lt;/b&gt;</mark>');
    // Parts keep the raw text, for rendering as text nodes.
    expect(snippetParts(s)[0].text).toBe('<img src=x onerror=alert(1)> & ');
  });

  it('marks prefixes in the word’s own spelling, accents folded', () => {
    expect(markText('Wonderwall', ['wonder'])).toBe(`${O}Wonder${C}wall`);
    expect(markText('Beyoncé Halo', ['beyonce'])).toBe(`${O}Beyoncé${C} Halo`);
    expect(markText('nothing here', ['zzz'])).toBe('nothing here');
  });

  it('clips long lines around the match', () => {
    const long = 'word '.repeat(60) + `${O}hit${C} ` + 'more '.repeat(60);
    const c = clipAround(long, 60);
    expect(plainText(c).length).toBeLessThan(70);
    expect(c).toContain(`${O}hit${C}`);
    expect(c.startsWith('…')).toBe(true);
    expect(c.endsWith('…')).toBe(true);
  });

  it('links lyric matches to their line, titles to the instrument pick', () => {
    const g = { open: 4, line: 7 } as SearchGroup;
    expect(groupHref(g, 'lyrics')).toBe('/song/4?line=7');
    expect(groupHref(g, 'songs')).toBe('/song/4?pick=1');
  });
});

describe('recent searches', () => {
  const mem = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
  };
  it('keeps the newest first, once, per person', () => {
    const st = mem();
    pushRecent(1, 'wonderwall', st);
    pushRecent(1, 'G D Em C', st);
    pushRecent(1, 'Wonderwall', st);
    pushRecent(2, 'other person', st);
    expect(loadRecent(1, st)).toEqual(['Wonderwall', 'G D Em C']);
    for (let i = 0; i < 20; i++) pushRecent(1, 'q' + i, st);
    expect(loadRecent(1, st)).toHaveLength(8);
    clearRecent(1, st);
    expect(loadRecent(1, st)).toEqual([]);
    expect(loadRecent(2, st)).toEqual(['other person']);
  });
  it('survives junk in storage', () => {
    const st = mem();
    st.setItem('tbn.search.recent.u1', '{nope');
    expect(loadRecent(1, st)).toEqual([]);
  });
});

describe('offline search', () => {
  const ww = song({ title: 'Wonderwall', artist: 'Oasis', artist_id: 10, content: WONDERWALL });
  const wwTab = song({ title: 'Wonderwall', artist: 'Oasis', artist_id: 10, type: 'Tabs', content: 'e|--0--|' });
  const halo = song({ title: 'Halo', artist: 'Beyoncé', artist_id: 11, content: '[ch]A[/ch]\nRemember those walls we painted', notes: 'Capo on the bridge' });
  const prog = song({ title: 'Four Chords', artist: 'Axis', artist_id: 12, content: '[ch]G[/ch] [ch]D[/ch] [ch]Em[/ch] [ch]C[/ch]\nall the songs' });
  const band = song({ title: 'Band Song', artist: 'Axis', artist_id: 12, owner_id: 2, access: 'view', via_groups: [{ id: 1, name: 'Hounds', emoji: '', color: '' }], content: 'Plain words only' });
  const noText = song({ title: 'Not Saved', artist: 'Axis', artist_id: 12 });
  const idx = buildOfflineIndex([ww, wwTab, halo, prog, band, noText]);
  const run = (q: string, o: Partial<Parameters<typeof searchOffline>[2]> = {}) => searchOffline(idx, q, { me: 1, ...o });

  it('finds titles by prefix, versions grouped', () => {
    const r = run('wonde');
    expect(r.offline).toBe(true);
    expect(r.songs).toHaveLength(1);
    expect(r.songs[0].versions.map((v) => v.id).sort()).toEqual([ww.id, wwTab.id].sort());
    expect(r.songs[0].title_hl).toBe(`${O}Wonde${C}rwall`);
    expect(run('not saved').songs[0].open).toBe(noText.id); // matched without its text
  });

  it('finds lyrics with the line the reader shows', () => {
    const r = run('gonna bring');
    expect(r.lyrics).toHaveLength(1);
    expect(r.lyrics[0].line).toBe(7);
    expect(r.lyrics[0].snippet).toBe(`That they're ${O}gonna${C} ${O}bring${C} it home to you`);
    expect(run('"bring it home"').lyrics[0].line).toBe(7);
    expect(run('"home it bring"').lyrics).toHaveLength(0);
  });

  it('folds accents and needs every word', () => {
    expect(run('beyonce').songs.map((g) => g.open)).toEqual([halo.id]);
    expect(run('remember walls').lyrics.map((g) => g.open)).toEqual([halo.id]);
    expect(run('remember zebra').lyrics).toHaveLength(0);
    expect(run('wonderwall -oasis').songs).toHaveLength(0);
  });

  it('finds chord progressions in order, and single chords', () => {
    const r = run('G D Em C');
    expect(r.chords.map((g) => g.open)).toEqual([prog.id]);
    expect(r.chords[0].snippet).toBe(`${O}G D Em C${C}`);
    expect(r.chords[0].line).toBe(0);
    expect(r.chords[0].title_hl).not.toContain(O);
    expect(run('C Em D G').chords).toHaveLength(0);
    expect(run('Dsus4').chords.map((g) => g.open)).toEqual([ww.id]);
  });

  it('applies filters and the artist scope', () => {
    expect(run('wonderwall type:tab').songs[0].versions.map((v) => v.id)).toEqual([wwTab.id]);
    expect(run('in:band').songs.map((g) => g.open)).toEqual([band.id]);
    expect(run('in:mine words').lyrics).toHaveLength(0);
    expect(run('songs', { artistId: 12 }).lyrics.map((g) => g.open)).toEqual([prog.id]);
    expect(run('wonderwall', { artistId: 12 }).songs).toHaveLength(0);
  });

  it('searches the person’s notes', () => {
    const r = run('bridge');
    expect(r.notes).toEqual([{ song_id: halo.id, title: 'Halo', artist: 'Beyoncé', snippet: `Capo on the ${O}bridge${C}` }]);
  });

  it('returns nothing for nothing', () => {
    const r = run('   ');
    expect(r.songs.length + r.lyrics.length + r.chords.length).toBe(0);
    expect(run('"').songs).toHaveLength(0);
  });
});
