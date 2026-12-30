// Words in a line of lyrics, with where they are (shared by the page and the worker).

export interface Token {
  text: string;
  start: number;
  end: number;
}

const WORD = /['\u2019]?[A-Za-z0-9\u00C0-\u024F]+(?:['\u2019-][A-Za-z0-9\u00C0-\u024F]+)*['\u2019]?/g;

export function tokenize(text: string): Token[] {
  const out: Token[] = [];
  for (const m of text.matchAll(WORD)) out.push({ text: m[0], start: m.index ?? 0, end: (m.index ?? 0) + m[0].length });
  return out;
}
