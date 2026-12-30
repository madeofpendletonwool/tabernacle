// The lyric tools' state on the page: on or off (remembered), which word
// the words panel is looking at, where in the words a picked rhyme goes,
// and hints dismissed (per draft, on this device).

import { tokenize } from './tokens';

export interface LyricTarget {
  section: string;
  line: number;
  /** The selection in the line (start = end: the caret). */
  start: number;
  end: number;
}

const read = (k: string) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const write = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* private mode */
  }
};

export const lyricTools = $state({
  /** Syllables, rhyme scheme, stresses and fit in the words. */
  on: read('sg.lyrics.on') === '1',
  /** The side panel's tab (and the phone sheet's). */
  tab: (read('sg.lyrics.tab') === 'words' ? 'words' : 'chords') as 'chords' | 'words',
  common: read('sg.lyrics.common') !== '0',
  target: null as LyricTarget | null,
  /** What the words panel looks up, and why (a selection, the line, typed). */
  query: '',
  source: '' as '' | 'selection' | 'line' | 'search',
  /** The line above the caret's ending, and the caret line's (for quick picks). */
  above: '',
  here: '',
  /** Asks a lyric line to take the focus (after a word went in). */
  focus: null as { section: string; line: number; caret: number; n: number } | null,
  /** Asks the panel to show (a double-click on a word). */
  reveal: 0,
});

export function setLyricToolsOn(on: boolean) {
  lyricTools.on = on;
  write('sg.lyrics.on', on ? '1' : '0');
}
export function setLyricTab(tab: 'chords' | 'words') {
  lyricTools.tab = tab;
  write('sg.lyrics.tab', tab);
}
export function setCommonOnly(on: boolean) {
  lyricTools.common = on;
  write('sg.lyrics.common', on ? '1' : '0');
}

/** The last words of a line, to rhyme with: two, so multi-syllable rhymes can work ("fire away"). */
export function lineEnding(text: string): string {
  return tokenize(text)
    .slice(-2)
    .map((t) => t.text)
    .join(' ');
}

/** The whole words a selection touches ("ire aw" in "fire away" → "fire away"). */
export function selectedWords(text: string, start: number, end: number): string {
  if (end <= start) return '';
  const toks = tokenize(text).filter((t) => t.end > start && t.start < end);
  return toks
    .slice(-3)
    .map((t) => t.text)
    .join(' ');
}

/** Where a selection or the caret is in the words: what the words panel should look up. */
export function pointAt(section: string, lines: { text: string }[], line: number, start: number, end: number, reveal = false) {
  lyricTools.target = { section, line, start, end };
  const text = lines[line]?.text ?? '';
  lyricTools.here = lineEnding(text);
  let above = '';
  for (let k = line - 1; k >= 0 && !above; k--) above = lineEnding(lines[k]?.text ?? '');
  lyricTools.above = above;
  const sel = end > start ? selectedWords(text, start, end) : '';
  if (sel) {
    lyricTools.query = sel;
    lyricTools.source = 'selection';
  } else if (lyricTools.source !== 'search' || reveal) {
    // Writing the next line: rhymes for the one above; else this one's end.
    const q = above || lyricTools.here;
    if (q) {
      lyricTools.query = q;
      lyricTools.source = 'line';
    }
  }
  if (reveal) lyricTools.reveal++;
}

// ---- dismissed hints ----

const DISMISSED = (draft: number) => `sg.lyrics.dismissed.${draft}`;

export function dismissedHints(draft: number): Set<string> {
  try {
    return new Set(JSON.parse(read(DISMISSED(draft)) || '[]') as string[]);
  } catch {
    return new Set();
  }
}
export function dismissHint(draft: number, id: string): Set<string> {
  const s = dismissedHints(draft);
  s.add(id);
  write(DISMISSED(draft), JSON.stringify([...s].slice(-200)));
  return s;
}
