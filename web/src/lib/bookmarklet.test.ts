import { describe, expect, it } from 'vitest';
import { bookmarkletHref, decodeImportHash } from './bookmarklet';
import { ugBookmarklet } from './ugbookmarklet';
import { UG_TABS, UG_WWW } from './ugorigins';

describe('bookmarklet', () => {
  const href = bookmarkletHref('http://10.0.0.5:8080');

  it('is a javascript: URL holding valid code', () => {
    expect(href.startsWith('javascript:')).toBe(true);
    const code = decodeURIComponent(href.slice('javascript:'.length));
    expect(() => new Function(code)).not.toThrow();
    expect(code).toContain('"http://10.0.0.5:8080"');
    // Nothing a URL bar or bookmark could mangle.
    expect(href).not.toMatch(/[\s#"<>`{}|\\^]/);
  });

  it('only works on the real Ultimate Guitar sites in a normal build', () => {
    expect(UG_WWW).toEqual(['https://www.ultimate-guitar.com']);
    expect(UG_TABS).toEqual(['https://tabs.ultimate-guitar.com']);
    const code = decodeURIComponent(href);
    expect(code).toContain('{"www":["https://www.ultimate-guitar.com"],"tabs":["https://tabs.ultimate-guitar.com"]}');
  });

  it('reads the single-import fragment it writes', () => {
    const p = { format: 'ug', content: '[ch]C[/ch] hi', title: 'T', ug_id: 5, ug_song_id: 9, version: 2, artist_url: 'https://www.ultimate-guitar.com/artist/x_1' };
    expect(decodeImportHash('#j.' + encodeURIComponent(JSON.stringify(p)))).toEqual(p);
    expect(decodeImportHash('#nope')).toBeNull();
  });

  // Single-tab mode, run against a stand-in UG page (tab_view.strummings in
  // UG's real shape; see testdata/ug-strummings-wonderwall.json).
  function runSingle(tabView: Record<string, unknown>) {
    const opened: string[] = [];
    const g = globalThis as Record<string, unknown>;
    const saved = { window: g.window, document: g.document, location: g.location };
    g.location = { origin: 'https://tabs.ultimate-guitar.com', pathname: '/tab/x/y-chords-1', href: 'https://tabs.ultimate-guitar.com/tab/x/y-chords-1' };
    g.document = { title: 'Y', querySelector: () => null };
    g.window = {
      name: '',
      open: (u: string) => (opened.push(u), {}),
      UGAPP: { store: { page: { data: { tab: { id: 1, song_name: 'Y', artist_name: 'X', type: 'Chords' }, tab_view: tabView } } } },
    };
    try {
      ugBookmarklet('http://app.test', { www: ['https://www.ultimate-guitar.com'], tabs: ['https://tabs.ultimate-guitar.com'] });
    } finally {
      Object.assign(g, saved);
    }
    expect(opened).toHaveLength(1);
    return decodeImportHash(opened[0].slice(opened[0].indexOf('#')))!;
  }
  const part = (i: number, bpm: number) => ({
    part: `Part ${i}`,
    denuminator: 8,
    bpm,
    is_triplet: 0,
    measures: Array.from({ length: 8 }, (_, j) => ({ measure: j % 2 ? 101 : 1 })),
  });

  it('sends strummings and a tempo field with a single tab', () => {
    const strummings = [part(1, 92), part(2, 92)];
    const p = runSingle({ wiki_tab: { content: '[ch]C[/ch] hi' }, meta: { capo: 2 }, strummings });
    expect(p.strummings).toEqual(strummings);
    expect(p.bpm).toBeNull();
    expect(p.content).toBe('[ch]C[/ch] hi');
    expect(runSingle({ wiki_tab: { content: 'x' }, meta: { bpm: '104' } }).bpm).toBe(104);
  });

  it('trims strummings to keep the URL fragment small, keeping a BPM', () => {
    const strummings = Array.from({ length: 400 }, (_, i) => part(i, i === 0 ? 76 : 80));
    const p = runSingle({ wiki_tab: { content: '[ch]C[/ch] hi' }, strummings });
    const kept = p.strummings as unknown[];
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.length).toBeLessThan(400);
    expect(kept[0]).toEqual(strummings[0]);
    expect(p.bpm).toBe(76);
    // A huge tab leaves no room: strummings go, the BPM hint stays.
    const q = runSingle({ wiki_tab: { content: 'x'.repeat(70000) }, strummings });
    expect(q.strummings).toBeNull();
    expect(q.bpm).toBe(76);
  });
});
