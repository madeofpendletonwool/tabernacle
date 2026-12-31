import { describe, expect, it } from 'vitest';
import { mixedAs, mixPrint, type Playable, printText } from './print';
import fixture from './print.fixture.json';

/** `song` with values put at paths ("structure.tracks.0.vol"); null takes one away. Go's test does the same. */
function put(song: Playable, set: unknown[][]): Playable {
  const out = structuredClone(song) as unknown as Record<string, unknown>;
  for (const [path, v] of set) {
    const keys = (path as string).split('.');
    const last = keys.pop()!;
    const at = keys.reduce((o, k) => (o[k] ??= {}) as Record<string, unknown>, out);
    if (v !== null) at[last] = structuredClone(v);
    else if (Array.isArray(at)) at.splice(+last, 1);
    else delete at[last];
  }
  return out as unknown as Playable;
}

const first = fixture[0].song as unknown as Playable;
for (const c of fixture)
  describe(c.name, () => {
    const song = put(first, c.set);
    it('has the code the server works out', () => expect(mixPrint(song)).toBe(c.print));
    for (const v of c.variants)
      it(`${v.mixed}: ${v.name}`, () => {
        const now = put(song, v.set);
        expect(mixPrint(now)).toBe(v.print);
        expect(mixedAs(c.print, now), printText(now)).toBe(v.mixed);
        // Undone.
        expect(mixedAs(c.print, song)).toBe('same');
      });
  });

describe('codes', () => {
  it('don’t depend on the order things are written in', () => {
    const flip = (x: unknown): unknown => (Array.isArray(x) ? x.map(flip) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).reverse().map(([k, v]) => [k, flip(v)])) : x);
    expect(mixPrint(flip(first) as Playable)).toBe(mixPrint(first));
    const st = first.structure;
    expect(mixPrint({ ...first, structure: { ...st, tracks: [...st.tracks!].reverse() } })).toBe(mixPrint(first));
  });
  it('say nothing without one, or with another version’s', () => {
    expect(mixedAs(undefined, first)).toBeUndefined();
    expect(mixedAs('', first)).toBeUndefined();
    expect(mixedAs('0-0123456789abcdef', first)).toBeUndefined();
  });
  it('read a song from before riffs had lanes as the one it becomes', () => {
    const [v, c, ...rest] = first.structure.sections;
    const { riffs, ...bare } = c;
    const old = { ...first.structure, v: 1, arrangement: undefined, sections: [v, { ...bare, riff: riffs![0] }, ...rest] };
    expect(mixPrint({ ...first, structure: old as unknown as Playable['structure'] })).toBe(mixPrint({ ...first, structure: { ...first.structure, arrangement: undefined } }));
  });
});
