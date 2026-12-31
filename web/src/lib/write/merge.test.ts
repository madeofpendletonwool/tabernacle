import { describe, expect, it } from 'vitest';
import { align, mergeFields, mergeUnknown, same, takeTheirs } from './merge';
import { insertItem, materialize, moveItem, removeItems, sectionAdded, sectionRemoved } from './arrange/arrangement';
import { editText } from './lyrics';
import { regrid } from './grid';
import type { DraftFields, LyricLine, Region, Section } from './types';

const line = (text: string, ...chords: [number, string][]): LyricLine => ({ text, chords: chords.map(([at, chord]) => ({ at, chord })) });
const sec = (id: string, p: Partial<Section> = {}): Section => ({ id, name: '', kind: 'verse', chords: [['G', '', '', ''], ['C', '', '', ''], ['D', '', '', ''], ['G', '', '', '']], lyrics: [line('first line', [0, 'G']), line('second line'), line('third line')], repeat: 1, ...p });
const region = (id: string, item: string, take: string, p: Partial<Region> = {}): Region => ({ id, item, bar: 0, tick: 0, dur: 4, takes: [{ take, at: 0.5 }], pick: 0, ...p });
const song = (): DraftFields => ({
  title: 'Song',
  artist: '',
  key: 'G',
  capo: 0,
  bpm: 100,
  time_signature: '4/4',
  feel: 'straight',
  stage: '',
  structure: {
    v: 2,
    sections: [sec('v1'), sec('c1', { kind: 'chorus' }), sec('b1', { kind: 'bridge' })],
    tracks: [
      { id: 't1', name: 'Vox', kind: 'vocal', vol: 1, pan: 0, regions: [region('r1', 'v1', 'take0001'), region('r2', 'c1', 'take0002')] },
      { id: 't2', name: 'Bass', kind: 'bass', vol: 1, pan: 0, regions: [] },
    ],
  },
});
const edit = (f: DraftFields, ...changes: ((f: DraftFields) => void)[]) => {
  const x = structuredClone(f);
  for (const c of changes) c(x);
  return x;
};
const S = (f: DraftFields, id: string) => f.structure.sections.find((s) => s.id === id)!;
const texts = (f: DraftFields, id: string) => S(f, id).lyrics.map((l) => l.text);

describe('merging two versions of a song', () => {
  it('takes changes in different places from both', () => {
    const base = song();
    const mine = edit(base, (f) => (S(f, 'v1').chords[1][2] = 'Am'), (f) => (S(f, 'v1').lyrics[0].text = 'first words'), (f) => (f.title = 'Mine'));
    const theirs = edit(base, (f) => (S(f, 'v1').chords[1][3] = 'F'), (f) => S(f, 'v1').lyrics.splice(1, 0, line('between')), (f) => (f.bpm = 120), (f) => (S(f, 'c1').name = 'Hook'));
    const { fields, clashes } = mergeFields(base, mine, theirs);
    expect(clashes).toEqual([]);
    expect(S(fields, 'v1').chords[1]).toEqual(['C', '', 'Am', 'F']);
    expect(texts(fields, 'v1')).toEqual(['first words', 'between', 'second line', 'third line']);
    expect([fields.title, fields.bpm, S(fields, 'c1').name]).toEqual(['Mine', 120, 'Hook']);
  });

  it('what a rough mix set goes with whoever made one, and never asks', () => {
    const base = song();
    const mine = edit(base, (f) => (f.structure.rough = { tracks: { t1: { vol: 0.8 } } }), (f) => (f.structure.tracks![0].vol = 0.8));
    const other = edit(base, (f) => (f.structure.rough = { tracks: { t1: { vol: 0.5 } } }));
    const words = edit(base, (f) => (S(f, 'v1').lyrics[0].text = 'first words'));
    expect(mergeFields(base, mine, words).fields.structure.rough).toEqual({ tracks: { t1: { vol: 0.8 } } });
    expect(mergeFields(base, words, other).fields.structure.rough).toEqual({ tracks: { t1: { vol: 0.5 } } });
    const both = mergeFields(base, mine, other);
    expect(both.clashes).toEqual([]);
    expect(both.fields.structure.rough).toEqual({ tracks: { t1: { vol: 0.8 } } });
  });

  it('one line, changed by both: mine is in, theirs is there to take', () => {
    const base = song();
    const mine = edit(base, (f) => (S(f, 'c1').lyrics[1].text = 'we ran all night'));
    const theirs = edit(base, (f) => (S(f, 'c1').lyrics[1].text = 'we drove for days'));
    const { fields, clashes } = mergeFields(base, mine, theirs);
    expect(texts(fields, 'c1')).toEqual(['first line', 'we ran all night', 'third line']);
    expect(clashes).toHaveLength(1);
    expect(clashes[0]).toMatchObject({ what: 'a line in Chorus', mine: 'we ran all night', theirs: 'we drove for days' });
    // Survives being kept on the device.
    const c = JSON.parse(JSON.stringify(clashes[0]));
    expect(takeTheirs(fields, c)).toBe(true);
    expect(texts(fields, 'c1')[1]).toBe('we drove for days');
    expect(takeTheirs(fields, c)).toBe(false);
  });

  it('takes theirs for a chord, the key, and a chord over the words', () => {
    const base = song();
    const mine = edit(base, (f) => (S(f, 'v1').chords[0][0] = 'Em'), (f) => (S(f, 'v1').chords[0][2] = 'B7'), (f) => (f.key = 'Em'), (f) => (S(f, 'v1').lyrics[0].chords[0].chord = 'Em'));
    const theirs = edit(base, (f) => (S(f, 'v1').chords[0][0] = 'Am'), (f) => (S(f, 'v1').chords[0][3] = 'D7'), (f) => (f.key = 'Am'), (f) => (S(f, 'v1').lyrics[0].chords[0].chord = 'Am'));
    const { fields, clashes } = mergeFields(base, mine, theirs);
    expect(S(fields, 'v1').chords[0]).toEqual(['Em', '', 'B7', 'D7']);
    expect(clashes.map((c) => c.what).sort()).toEqual(['a chord in Verse', 'a chord over “first line”', 'the key']);
    for (const c of clashes) expect(takeTheirs(fields, c)).toBe(true);
    expect([S(fields, 'v1').chords[0][0], fields.key, S(fields, 'v1').lyrics[0].chords[0].chord]).toEqual(['Am', 'Am', 'Am']);
  });

  it('words from one, chords over them from the other: over the same letters', () => {
    const base = song();
    const mine = edit(base, (f) => (S(f, 'v1').lyrics[0] = editText(S(f, 'v1').lyrics[0], 'my first line')));
    const theirs = edit(base, (f) => S(f, 'v1').lyrics[0].chords.push({ at: 6, chord: 'D' }));
    const { fields, clashes } = mergeFields(base, mine, theirs);
    expect(clashes).toEqual([]);
    const l = S(fields, 'v1').lyrics[0];
    expect(l.text).toBe('my first line');
    expect(l.text.slice(l.chords.find((c) => c.chord === 'D')!.at)).toBe('line');
  });

  it('a section one deletes and the other changes stays; one nobody touched goes', () => {
    const base = song();
    const mine = edit(base, (f) => ((f.structure.sections = f.structure.sections.filter((s) => s.id === 'v1')), sectionRemoved(f.structure, 'c1'), sectionRemoved(f.structure, 'b1')));
    const theirs = edit(base, (f) => (S(f, 'c1').lyrics[0].text = 'keep me'));
    const { fields } = mergeFields(base, mine, theirs);
    expect(fields.structure.sections.map((s) => s.id)).toEqual(['v1', 'c1']);
    expect(texts(fields, 'c1')[0]).toBe('keep me');
    expect(fields.structure.tracks![0].regions.map((r) => r.id)).toEqual(['r1', 'r2']);
  });

  it('a new recording keeps the place it was made for', () => {
    const base = edit(song(), (f) => void materialize(f.structure));
    const mine = edit(base, (f) => ((f.structure.sections = f.structure.sections.filter((s) => s.id !== 'b1')), sectionRemoved(f.structure, 'b1')));
    const theirs = edit(base, (f) => f.structure.tracks![1].regions.push(region('r3', 'b1', 'take0003')));
    const { fields } = mergeFields(base, mine, theirs);
    expect(fields.structure.arrangement!.map((i) => i.id)).toContain('b1');
    expect(S(fields, 'b1')).toBeTruthy();
    expect(fields.structure.tracks![1].regions).toHaveLength(1);
  });

  it('moves, repeats and new sections, with and without an arrangement of its own', () => {
    const base = song();
    // Mine opens the arranger (written down there and then) and moves the bridge; they add a section in Write.
    const mine = edit(base, (f) => moveItem(f.structure, 2, 0));
    const theirs = edit(base, (f) => f.structure.sections.splice(1, 0, sec('p1', { kind: 'prechorus' })));
    const { fields } = mergeFields(base, mine, theirs);
    expect(fields.structure.arrangement!.map((i) => i.section)).toEqual(['b1', 'v1', 'p1', 'c1']);
    expect(mergeFields(base, theirs, mine).fields.structure.arrangement!.map((i) => i.section)).toEqual(['b1', 'v1', 'p1', 'c1']);
  });

  it('a region moved to another track by one and faded by the other', () => {
    const base = song();
    const mine = edit(base, (f) => f.structure.tracks![1].regions.push(...f.structure.tracks![0].regions.splice(0, 1)));
    const theirs = edit(base, (f) => (f.structure.tracks![0].regions[0].fade_in = 0.5));
    const { fields, clashes } = mergeFields(base, mine, theirs);
    expect(clashes).toEqual([]);
    expect(fields.structure.tracks!.map((t) => t.regions.map((r) => [r.id, r.fade_in]))).toEqual([[['r2', undefined]], [['r1', 0.5]]]);
  });

  it('a track one says isn’t needed while the other works on it', () => {
    const base = edit(song(), (f) => void (f.structure.tracks![1].regions = []));
    const no = edit(base, (f) => void (f.structure.tracks![1].unused = true));
    const louder = edit(base, (f) => void (f.structure.tracks![1].vol = 0.5));
    for (const [a, b] of [[no, louder], [louder, no]]) expect(mergeFields(base, a, b).fields.structure.tracks![1]).toMatchObject({ unused: true, vol: 0.5 });
    // Taking it back is a change too.
    expect(mergeFields(no, base, no).fields.structure.tracks![1].unused).toBeUndefined();
  });

  it('a take added by one to a region the other trimmed: lined up', () => {
    const base = song();
    const mine = edit(base, (f) => Object.assign(f.structure.tracks![0].regions[0], { bar: 1, dur: 2, takes: [{ take: 'take0001', at: 2.5 }] }));
    const theirs = edit(base, (f) => Object.assign(f.structure.tracks![0].regions[0], { takes: [{ take: 'take0001', at: 0.5 }, { take: 'take0009', at: 0.25 }], pick: 1 }));
    for (const [a, b] of [[mine, theirs], [theirs, mine]]) {
      const r = mergeFields(base, a, b).fields.structure.tracks![0].regions[0];
      expect(r).toMatchObject({ bar: 1, dur: 2, pick: 1, takes: [{ take: 'take0001', at: 2.5 }, { take: 'take0009', at: 2.25 }] });
    }
  });

  it('a new time signature and a chord somewhere', () => {
    const base = song();
    const mine = edit(base, (f) => (f.time_signature = '3/4'), (f) => f.structure.sections.forEach((s) => (s.chords = regrid(s.chords, 3))));
    const theirs = edit(base, (f) => (S(f, 'v1').chords[2][1] = 'Bm'));
    const { fields, clashes } = mergeFields(base, mine, theirs);
    expect(clashes).toEqual([]);
    expect(S(fields, 'v1').chords.every((b) => b.length === 3)).toBe(true);
    expect(S(fields, 'v1').chords[2]).toContain('Bm');
  });

  it('a section that plays one the other deleted', () => {
    const base = edit(song(), (f) => f.structure.sections.push(sec('c2', { kind: 'chorus', of: 'c1', chords: [], lyrics: [] })));
    const mine = edit(base, (f) => (f.structure.sections = f.structure.sections.filter((s) => s.id !== 'c1' && s.id !== 'c2')));
    const theirs = edit(base, (f) => (S(f, 'c2').name = 'Last chorus'));
    const { fields } = mergeFields(base, mine, theirs);
    expect(S(fields, 'c2').of).toBe('c1');
    expect(S(fields, 'c1')).toBeTruthy();
  });

  it('typing on while my own save is under way', () => {
    // The base is what the server made of my last save (tidied).
    const base = edit(song(), (f) => (S(f, 'v1').lyrics[0].text = 'hold'));
    const mine = edit(base, (f) => (S(f, 'v1').lyrics[0].text = 'hold '));
    const { fields, clashes } = mergeFields(base, mine, edit(base, (f) => (f.capo = 2)));
    expect([texts(fields, 'v1')[0], fields.capo, clashes.length]).toEqual(['hold ', 2, 0]);
  });

  it('with nothing known about the start, keeps everything', () => {
    const mine = edit(song(), (f) => (S(f, 'v1').lyrics[0].text = 'mine'), (f) => f.structure.sections.push(sec('x1')));
    const theirs = edit(song(), (f) => (S(f, 'v1').lyrics[1].text = 'theirs'), (f) => f.structure.sections.push(sec('y1')));
    const { fields, clashes } = mergeUnknown(mine, theirs);
    expect(texts(fields, 'v1')[0]).toBe('mine');
    expect(fields.structure.sections.map((s) => s.id)).toEqual(expect.arrayContaining(['v1', 'c1', 'b1', 'x1', 'y1']));
    expect(clashes).toHaveLength(1);
  });

  it('lines up lists by likeness', () => {
    const like = (a: string, b: string) => (a[0] === b[0] ? 0.8 : 0);
    expect(align(['a', 'b', 'c'], ['a', 'x', 'b2', 'c'], like)).toEqual([0, 2, 3]);
    expect(align(['a', 'b', 'c'], ['c'], like)).toEqual([-1, -1, 0]);
    expect(align(['a', 'b'], [], like)).toEqual([-1, -1]);
  });
});

// ---- property tests: whatever two people do in different places, both are there ----

function rng(seed: number) {
  let s = seed >>> 0;
  return (n: number) => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
}

interface Op {
  /** Two ops with the same place aren't given to both. */
  place: string;
  do: (f: DraftFields) => void;
  /** It's there. */
  ok: (f: DraftFields) => boolean;
}

/** A song with something of everything, no two lines alike. */
function big(r: (n: number) => number): DraftFields {
  const f = song();
  let n = 0;
  f.structure.sections = Array.from({ length: 4 + r(4) }, (_, i) =>
    sec(`s${i}`, {
      kind: (['verse', 'chorus', 'bridge'] as const)[i % 3],
      chords: Array.from({ length: 4 + r(5) }, () => ['G', 'C', 'D', 'Em'].slice(0, 4).map((c) => (r(2) ? c : ''))),
      lyrics: Array.from({ length: 3 + r(6) }, () => line(`words number ${++n} ${'abcdefgh'.repeat(r(3))}`, [0, 'G'], [6, 'C'])),
      riffs: [{ inst: 'guitar', tuning: [40, 45, 50, 55, 59, 64], capo: 0, cells: 4, den: 4, bars: 2, notes: Array.from({ length: 8 }, (_, k) => ({ start: k * 12, dur: 12, midi: 64 + (k % 5), vel: 100, string: 1, fret: k % 5 })) }],
    }),
  );
  if (r(2)) materialize(f.structure);
  f.structure.tracks = Array.from({ length: 3 }, (_, t) => ({
    id: `t${t}`,
    name: `T${t}`,
    kind: 'other' as const,
    vol: 1,
    pan: 0,
    regions: Array.from({ length: 3 }, (_, k) => region(`r${t}${k}`, `s${(t + k) % 4}`, `take00${t}${k}`)),
  }));
  f.structure.words = ['one', 'two', 'three'];
  return f;
}

function ops(f: DraftFields, r: (n: number) => number, who: string): Op[] {
  const out: Op[] = [];
  let k = 0;
  const id = () => `${who}${++k}`;
  for (const s of f.structure.sections) {
    const sid = s.id;
    s.lyrics.forEach((l, i) => {
      const t = `${l.text} ${id()}`;
      out.push({ place: `${sid}.l${i}`, do: (x) => S(x, sid) && (S(x, sid).lyrics.find((y) => y.text === l.text)!.text = t), ok: (x) => texts(x, sid).includes(t) });
      out.push({
        place: `${sid}.l${i}.c`,
        do: (x) => S(x, sid).lyrics.find((y) => y.text.startsWith(l.text))!.chords.push({ at: 9, chord: 'Bm' }),
        ok: (x) => S(x, sid).lyrics.some((y) => y.text.startsWith(l.text) && y.chords.some((c) => c.at === 9 && c.chord === 'Bm')),
      });
      const fresh = `new ${id()} zzz`;
      out.push({ place: `ins${id()}`, do: (x) => S(x, sid).lyrics.splice(S(x, sid).lyrics.findIndex((y) => y.text.startsWith(l.text)) + 1, 0, line(fresh)), ok: (x) => texts(x, sid).includes(fresh) });
    });
    s.chords.forEach((bar, b) => {
      const beat = r(4);
      const c = ['F#m', 'Bb', 'Dm7'][r(3)];
      if (bar[beat] !== c) out.push({ place: `${sid}.b${b}.${beat}`, do: (x) => (S(x, sid).chords[b][beat] = c), ok: (x) => S(x, sid).chords.length === s.chords.length && S(x, sid).chords[b][beat] === c });
    });
    out.push({ place: `${sid}.n0`, do: (x) => Object.assign(S(x, sid).riffs![0].notes.find((n) => n.start === 24)!, { fret: 9, midi: 73 }), ok: (x) => S(x, sid).riffs![0].notes.some((n) => n.start === 24 && n.fret === 9 && n.midi === 73) });
    out.push({ place: `${sid}.n1`, do: (x) => S(x, sid).riffs![0].notes.push({ start: 30, dur: 6, midi: 59, vel: 90, string: 2, fret: 0 }), ok: (x) => S(x, sid).riffs![0].notes.some((n) => n.start === 30) });
    const name = `N ${id()}`;
    out.push({ place: `${sid}.name`, do: (x) => (S(x, sid).name = name), ok: (x) => S(x, sid).name === name });
    out.push({ place: `${sid}.rep`, do: (x) => (S(x, sid).repeat = 3), ok: (x) => S(x, sid).repeat === 3 });
  }
  const ns = `n${id()}`;
  out.push({
    place: ns,
    do: (x) => (x.structure.sections.splice(1, 0, sec(ns)), sectionAdded(x.structure, ns, x.structure.sections[0].id)),
    ok: (x) => !!S(x, ns) && (!x.structure.arrangement?.length || x.structure.arrangement.some((i) => i.section === ns)),
  });
  const again = f.structure.sections[r(f.structure.sections.length)].id;
  out.push({
    place: `again${who}`,
    do: (x) => void insertItem(x.structure, 1, again, { label: `again ${who}` }),
    ok: (x) => !!x.structure.arrangement?.some((i) => i.section === again && i.label === `again ${who}`),
  });
  f.structure.tracks!.forEach((t, ti) => {
    out.push({ place: `${t.id}.vol`, do: (x) => (x.structure.tracks![ti].vol = 0.5), ok: (x) => x.structure.tracks!.find((y) => y.id === t.id)!.vol === 0.5 });
    for (const g of t.regions) {
      const find = (x: DraftFields) => x.structure.tracks!.flatMap((y) => y.regions).find((y) => y.id === g.id);
      out.push({ place: `${g.id}.gain`, do: (x) => (find(x)!.gain = -3), ok: (x) => find(x)?.gain === -3 });
      out.push({ place: `${g.id}.at`, do: (x) => (find(x)!.bar = 2), ok: (x) => find(x)?.bar === 2 });
      const tk = `take${id()}`;
      out.push({ place: `${g.id}.take`, do: (x) => find(x)!.takes.push({ take: tk, at: 0 }), ok: (x) => !!find(x)?.takes.some((y) => y.take === tk) });
    }
    const rid = `r${id()}`;
    out.push({ place: rid, do: (x) => x.structure.tracks![ti].regions.push(region(rid, 's1', `take${rid}`)), ok: (x) => x.structure.tracks!.some((y) => y.regions.some((z) => z.id === rid)) });
  });
  const w = `word ${id()}`;
  out.push({ place: w, do: (x) => x.structure.words!.push(w), ok: (x) => x.structure.words!.includes(w) });
  out.push({ place: 'key', do: (x) => (x.key = 'Bb'), ok: (x) => x.key === 'Bb' });
  out.push({ place: 'bpm', do: (x) => (x.bpm = 77), ok: (x) => x.bpm === 77 });
  return out;
}

/** What the server would turn away. */
function problems(f: DraftFields): string[] {
  const out: string[] = [];
  const st = f.structure;
  const ids = st.sections.map((s) => s.id);
  if (new Set(ids).size !== ids.length) out.push('two sections with one id');
  for (const s of st.sections) {
    const o = s.of ? st.sections.find((x) => x.id === s.of) : null;
    if (s.of && (!o || o.of || o === s)) out.push(`${s.id} plays ${s.of}`);
    for (const l of s.lyrics) if (new Set(l.chords.map((c) => c.at)).size !== l.chords.length) out.push('two chords in one place');
  }
  const items = (st.arrangement ?? []).map((i) => i.id);
  if (new Set(items).size !== items.length) out.push('two items with one id');
  for (const i of st.arrangement ?? []) if (!ids.includes(i.section)) out.push(`plays ${i.section}, which isn't there`);
  const rs = (st.tracks ?? []).flatMap((t) => t.regions);
  if (new Set(rs.map((r) => r.id)).size !== rs.length) out.push('two regions with one id');
  for (const r of rs) if (!r.takes.length || r.pick < 0 || r.pick >= r.takes.length || 'track' in r) out.push(`region ${r.id}`);
  return out;
}

describe('whatever two people do', () => {
  it('no change in a place of its own is ever lost', () => {
    for (let seed = 1; seed <= 400; seed++) {
      const r = rng(seed);
      const base = big(r);
      const pick = (l: Op[], not: Set<string>, n: number) => {
        const got: Op[] = [];
        for (let i = 0; i < n * 3 && got.length < n; i++) {
          const o = l[r(l.length)];
          if (not.has(o.place)) continue;
          not.add(o.place);
          got.push(o);
        }
        return got;
      };
      const used = new Set<string>();
      const a = pick(ops(base, r, 'A'), used, 1 + r(12));
      const b = pick(ops(base, r, 'B'), used, 1 + r(12));
      // Chord-over-words ops look lines up by how they start: after the words changed, they still do.
      const mine = edit(base, ...a.map((o) => o.do));
      const theirs = edit(base, ...b.map((o) => o.do));
      for (const [x, y] of [[mine, theirs], [theirs, mine]]) {
        const frozen = JSON.stringify([base, x, y]);
        const { fields, clashes } = mergeFields(base, x, y);
        expect(JSON.stringify([base, x, y])).toBe(frozen);
        for (const o of [...a, ...b]) expect(o.ok(fields), `seed ${seed}: ${o.place}`).toBe(true);
        expect(clashes, `seed ${seed}`).toEqual([]);
        expect(problems(fields), `seed ${seed}`).toEqual([]);
        // Merged again with what it came from, nothing moves (so two devices settle).
        expect(same(mergeFields(y, fields, y).fields, fields)).toBe(true);
        expect(same(mergeFields(x, x, fields).fields, fields)).toBe(true);
      }
    }
  });

  it('whatever happens, deletes and all: valid, and anything lost is told', () => {
    for (let seed = 1; seed <= 400; seed++) {
      const r = rng(seed * 7919);
      const base = big(r);
      const wild = (who: string) =>
        edit(base, (f) => {
          for (let i = 1 + r(8); i > 0; i--) {
            const l = ops(f, r, who + i);
            const n = f.structure.sections.length;
            switch (r(8)) {
              case 0: {
                if (n < 2) break;
                const gone = f.structure.sections.splice(r(n), 1)[0].id;
                f.structure.sections = f.structure.sections.filter((s) => s.of !== gone);
                sectionRemoved(f.structure, gone);
                const left = new Set(f.structure.sections.map((s) => s.id));
                if (f.structure.arrangement) f.structure.arrangement = f.structure.arrangement.filter((x) => left.has(x.section));
                break;
              }
              case 1:
                if ((f.structure.arrangement?.length ?? n) > 1) removeItems(f.structure, [0]);
                break;
              case 2:
                moveItem(f.structure, 0, r(4));
                break;
              case 3:
                f.structure.sections.unshift(f.structure.sections.pop()!);
                break;
              case 4: {
                const [s, o] = [f.structure.sections[r(n)], f.structure.sections[r(n)]];
                if (s !== o && !o.of && !f.structure.sections.some((x) => x.of === s.id)) s.of = o.id;
                break;
              }
              case 5:
                f.structure.sections[r(n)].lyrics.splice(r(3), 1 + r(2));
                break;
              default:
                try {
                  l[r(l.length)].do(f);
                } catch {
                  // Its place is gone.
                }
            }
          }
        });
      const mine = wild('A');
      const theirs = wild('B');
      const { fields, clashes } = mergeFields(base, mine, theirs);
      expect(problems(mine), `seed ${seed} mine`).toEqual([]);
      expect(problems(fields), `seed ${seed}`).toEqual([]);
      // Every line either of them wrote is in the song, or in a clash.
      const old = new Set(base.structure.sections.flatMap((s) => s.lyrics.map((l) => l.text)));
      const now = new Set(fields.structure.sections.flatMap((s) => s.lyrics.map((l) => l.text)));
      const told = new Set(clashes.map((c) => c.theirs));
      for (const f of [mine, theirs]) for (const l of f.structure.sections.flatMap((s) => s.lyrics)) if (!old.has(l.text)) expect(now.has(l.text) || told.has(l.text), `seed ${seed}: “${l.text}”`).toBe(true);
      const again = mergeFields(theirs, fields, theirs);
      expect(same(again.fields, fields)).toBe(true);
    }
  });
});
