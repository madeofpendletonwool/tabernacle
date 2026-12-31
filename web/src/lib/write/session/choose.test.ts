import { describe, expect, it } from 'vitest';
import { choose, landing, type Situation } from './choose';
import { settingsKey } from '../album/master';
import { AT, T, band, done, draft, facts, past, plan, rpm, song } from './fixtures';

const base: Situation = { now: new Date(2027, 0, 5, 20), minutes: 25, quiet: false, albums: [], drafts: [], ideas: [] };
const all = (x: Partial<Situation>) => choose({ ...base, ...x });
const says = (x: Partial<Situation>, n = 0) => {
  const s = all(x).list[n];
  return `${s.song?.title ?? '-'}: ${s.what}. ${s.why}`;
};
const feb = (d: number) => new Date(2027, 1, d, 20);
const plans = () => [plan('Slow closer', 'just voice and piano'), plan('Fast one'), plan('Waltz')];

describe('a whole album', () => {
  const early = () => [song('River Lights', AT.halfWritten), song('Paper Boats', AT.arranged), song('Low Tide', AT.idea), song('Corner Shop', facts({ sections: 2, no_chords: ['Chorus'], lines: 4, no_words: ['Chorus'] })), ...plans()];

  it('early January: writes and prepares, and never records what would count as early', () => {
    const albums = [rpm(early())];
    expect(says({ albums })).toBe('-: Noodle for a new idea. 6 songs for Kitchen Songs aren’t begun yet. It listens, and keeps the good bits.');
    expect(says({ albums, quiet: true })).toBe('Corner Shop: Find the chords for the chorus. Everything else in it has chords.');
    const { list } = all({ albums });
    expect(list.slice(0, 5).map((s) => s.kind)).not.toContain('take');
    const early1 = list.find((s) => s.kind === 'take')!;
    expect(early1.why).toMatch(/^It would count as recorded before February 1\./);
    expect(early1.score).toBeLessThan(0);
  });
  it('with ideas waiting, uses those before making more', () => {
    const ideas = [1, 2, 3].map((id) => ({ id, title: id === 1 ? 'Riff in D' : '', kind: 'audio' as const }));
    const { list } = all({ albums: [rpm(early())], ideas });
    expect(list.findIndex((s) => s.kind === 'idea')).toBeLessThan(list.findIndex((s) => s.kind === 'noodle'));
  });
  it('first day: records', () => {
    const albums = [rpm([song('Tin Roof', AT.halfWritten), song('River Lights', AT.arranged), ...plans()])];
    expect(says({ now: feb(1), albums })).toBe('River Lights: Record the acoustic guitar. After that, the bass, electric guitar and vocal.');
    expect(says({ now: feb(1), albums, quiet: true })).toBe('Tin Roof: Write words for the bridge. It’s the last section without any.');
  });
  it('mid-month and behind: finishes what’s nearest', () => {
    const albums = [rpm([done('Paper Boats'), song('Tin Roof', AT.arranged), song('River Lights', AT.noBass), song('Low Tide', AT.recorded), song('Old Coat', AT.halfWritten), ...plans()])];
    expect(says({ now: feb(15), albums })).toBe('River Lights: Record the bass. It’s the only part missing. After that it’s ready to mix. 9 songs to finish, 14 days left.');
    expect(says({ now: feb(15), albums, quiet: true })).toMatch(/^Low Tide: Make a rough mix\. Every part is recorded\./);
  });
  it('last two days: finishes, and starts nothing', () => {
    const tracks = [...'ABCDEF'].map((t) => done(t)).concat(song('River Lights', AT.mixed), song('Low Tide', AT.recorded), song('Corner Shop', AT.noBass), song('Tin Roof', AT.arranged), song('Night Bus', AT.halfWritten), plan('Waltz'));
    const albums = [rpm(tracks)];
    expect(says({ now: feb(27), albums })).toMatch(/^Corner Shop: Record the bass\..* finishing comes first\.$/);
    expect(says({ now: feb(27), albums, minutes: 10 })).toMatch(/^River Lights: Hear the mix, and say if it’s done\./);
    for (const quiet of [true, false]) {
      const { list } = all({ now: feb(27), albums, quiet });
      expect(list.slice(0, 4).some((s) => ['start', 'noodle', 'new'].includes(s.kind) || (!quiet && s.song?.title === 'Night Bus'))).toBe(false);
    }
  });
  it('one song nearly done: does its last part, also when that plugs straight in', () => {
    const near = (direct?: boolean) => [rpm([song('Paper Boats', AT.arranged), song('River Lights', facts({ arranged: true, tracks: [T('acoustic'), T('bass', 0, 'DI Bass', { direct }), T('vocal')] })), ...plans()])];
    expect(says({ now: feb(10), albums: near() })).toMatch(/^River Lights: Record the DI bass\./);
    expect(says({ now: feb(10), albums: near(true) })).toMatch(/^River Lights: Record the DI bass\./);
    expect(says({ now: feb(10), albums: near(true), quiet: true })).toMatch(/plugs straight in \(its amp is on\), so headphones will do/);
    expect(all({ now: feb(10), albums: near(), quiet: true }).list.some((s) => s.kind === 'take')).toBe(false);
  });
  it('everything mixed: masters it, then makes the files', () => {
    const f = { loudness: 'even', quiet: true, tone: true } as const;
    const tracks = Array.from({ length: 10 }, (_, i) => song(`Song ${i + 1}`, AT.mixed, { stage: 'done', mix: { uid: `mix0000${i}`, url: '', mime: 'audio/flac', size: 1, duration_ms: 1000, created_at: '' } }));
    expect(says({ now: feb(27), albums: [rpm(tracks)], quiet: true })).toMatch(/^-: Master the album\. Every song has a mixdown\./);
    expect(all({ now: feb(27), albums: [rpm(tracks)], online: false }).list.some((s) => s.kind === 'master')).toBe(false);
    for (const t of tracks) t.master = { mix: t.song!.mix!.uid, heard: null as never, result: { key: settingsKey(f, t) } as never };
    expect(says({ now: feb(27), albums: [rpm(tracks)] })).toMatch(/^-: Make the album’s files\./);
    tracks[3].master!.mix = 'before';
    expect(says({ now: feb(27), albums: [rpm(tracks)] })).toMatch(/^-: Master 1 song again\. One has changed/);
    // Songs come first while some aren't mixed.
    expect(says({ now: feb(20), albums: [rpm([...tracks, song('Low Tide', AT.rough)])], quiet: true })).toMatch(/^Low Tide: Mix it down\. It has a rough mix/);
  });
  it('ten songs that need the same thing don’t hide the rest', () => {
    const mix = (i: number) => ({ uid: `mix0000${i}`, url: '', mime: 'audio/flac', size: 1, duration_ms: 1000, created_at: '' });
    const mixed = Array.from({ length: 10 }, (_, i) => song(`Song ${i + 1}`, AT.mixed, { mix: mix(i) }));
    const shown = (tracks: typeof mixed) => all({ now: feb(20), albums: [rpm(tracks)], quiet: true }).list.slice(0, 8).map((s) => s.kind);
    expect(shown(mixed)).toContain('master');
    expect(shown([...mixed, song('Low Tide', AT.rough)])).toContain('mix');
  });
  it('a mix that changed after its mixdown: mixes it down again, even a song called done', () => {
    const f = { ...AT.mixed, mixed: 'changed' } as const;
    expect(says({ now: feb(20), albums: [rpm([song('Low Tide', f)])], quiet: true })).toMatch(/^Low Tide: Mix it down again\. The mix has changed since the last mixdown\./);
    for (const stage of ['done', 'mixed'] as const) {
      const { list } = all({ now: feb(20), albums: [rpm([song('Low Tide', f, { stage })])], quiet: true });
      expect(list.filter((s) => s.song?.id).map((s) => s.what)).toEqual(['Mix it down again']);
    }
    expect(all({ now: feb(20), albums: [rpm([song('Low Tide', { ...f, mixed: 'same' }, { stage: 'done' })])] }).list.some((s) => s.kind === 'mix')).toBe(false);
  });
  it('everything recorded: mixes', () => {
    const albums = [rpm(Array.from({ length: 10 }, (_, i) => song(`Song ${i + 1}`, AT.recorded)))];
    expect(all({ now: feb(20), albums }).list.slice(0, 10).every((s) => s.kind === 'rough')).toBe(true);
    expect(says({ now: feb(20), albums })).toBe('Song 1: Make a rough mix. Every part is recorded. One press sets the levels, and the rest is yours to change.');
  });
  it('an empty album, nothing at all, all done: says so, with something to do anyway', () => {
    expect(all({ albums: [rpm([])] }).nothing).toBe('There are no songs yet.');
    expect(all({ albums: [rpm([])], album: 1 }).nothing).toBe('There are no songs on Kitchen Songs yet.');
    expect(says({ albums: [rpm([])], quiet: true })).toBe('-: Start something new. Nothing on Kitchen Songs is begun yet.');
    expect(says({})).toBe('-: Noodle for a new idea. It listens while you play, and keeps the good bits.');
    expect(all({ albums: [rpm([done('A')], { goal: { min: 1, max: null, sec: null } })], now: feb(20) }).nothing).toBe('Every song is done.');
    expect(all({}).list.length).toBeGreaterThan(0);
  });
  it('quiet, with only noise left: listens back, and doesn’t pretend otherwise', () => {
    const albums = [rpm([song('River Lights', AT.noBass)], { goal: { min: 1, max: null, sec: null } })];
    expect(says({ now: feb(20), albums, quiet: true })).toMatch(/^River Lights: Listen to it so far\. What’s left needs some noise\./);
  });
});

describe('without an album, or several', () => {
  it('suggests from drafts alone', () => {
    const drafts = [draft('Paper Boats', AT.halfWritten), draft('Low Tide', AT.noBass)];
    expect(says({ drafts })).toMatch(/^Low Tide: Record the bass/);
    expect(says({ drafts, quiet: true })).toMatch(/^Paper Boats: Write words for the bridge/);
  });
  it('one with a deadline first; an old one has none', () => {
    const undated = rpm([song('Someday', AT.arranged)], { id: 2, title: 'Someday', start_date: '', deadline: '', goal: { min: null, max: null, sec: null } });
    expect(says({ now: feb(10), albums: [undated, rpm([song('Now', AT.arranged)])] })).toMatch(/^Now:/);
    expect(says({ now: new Date(2027, 5, 1), albums: [rpm([song('Old', AT.arranged)])] })).not.toMatch(/left/);
    expect(all({ now: feb(10), albums: [undated, rpm([song('Now', AT.arranged)])], album: 2 }).list.every((s) => s.song?.title !== 'Now')).toBe(true);
  });
  it('takes the draft on this device over the album’s older copy', () => {
    const t = song('River Lights', AT.noBass);
    const d = draft('River Lights', AT.recorded, { id: t.song!.id });
    expect(says({ now: feb(10), albums: [rpm([t])], drafts: [d] })).toMatch(/^River Lights: Make a rough mix/);
  });
  it('leaves out what can’t be changed, and songs not written here', () => {
    const albums = [rpm([song('Theirs', AT.noBass, { access: 'view' }), song('Tab', AT.noBass, { written: false, facts: null })])];
    expect(all({ now: feb(10), albums }).list.some((s) => s.song?.id)).toBe(false);
  });
  it('offline: only what’s here', () => {
    const drafts = [draft('Here', AT.halfWritten), draft('Not here', AT.noBass)];
    const { list } = all({ drafts, ideas: [{ id: 1, title: '', kind: 'text' }], online: false, here: new Set([drafts[0].id]) });
    expect(new Set(list.map((s) => s.song?.title ?? s.kind))).toEqual(new Set(['Here', 'noodle']));
  });
});

describe('what happened before', () => {
  const now = feb(10);
  const two = () => [song('River Lights', AT.arranged), song('Paper Boats', AT.arranged)];
  it('picks up what was half done', () => {
    const [a, b] = two();
    const history = [past('2027-02-09T19:00:00Z', 25, [b.id, 'take', 20, 0])];
    expect(says({ now, albums: [rpm([a, b])], history })).toMatch(/^Paper Boats: .*You were on it last time\.$/);
  });
  it('doesn’t stay on one song forever', () => {
    const [a, b] = two();
    const history = [5, 6, 7, 8].map((d) => past(`2027-02-0${d}T19:00:00Z`, 25, [a.id, 'take', 20, 0]));
    expect(says({ now, albums: [rpm([a, b])], history })).toMatch(/^Paper Boats/);
  });
  it('something turned down steps back', () => {
    const albums = [rpm(two())];
    const [first] = all({ now, albums }).list;
    expect(all({ now, albums, passed: [first.id] }).list[0].id).not.toBe(first.id);
  });
  it('the part left off on comes first, a skipped one doesn’t', () => {
    const [a] = two();
    const x = { now, albums: [rpm([a])] };
    expect(all({ ...x, left: () => ({ track: 't-bass0', skipped: [] }) }).list[0].part?.name).toBe('bass');
    expect(all({ ...x, left: () => ({ track: null, skipped: ['t-acoustic0@verse'] }) }).list[0].part?.name).toBe('bass');
  });
  it('a note to self comes with the suggestion', () => {
    const [a, b] = two();
    const notes = [{ song_id: b.id, text: 'capo 2', at: now.toISOString() }];
    expect(all({ now, albums: [rpm([a, b])], notes }).list[0]).toMatchObject({ song: { title: 'Paper Boats' }, note: { text: 'capo 2' } });
  });
  it('estimates are a guess until there’s enough to go by', () => {
    const [a] = two();
    const did = (n: number) => Array.from({ length: n }, (_, i) => past(`2027-01-1${i}T19:00:00Z`, 25, [900 + i, 'take', 8, 1]));
    expect(all({ now, albums: [rpm([a])], history: did(2) }).list[0].est).toEqual({ min: 15, from: 'guess', n: 0 });
    expect(all({ now, albums: [rpm([a])], history: did(3) }).list[0].est).toEqual({ min: 8, from: 'you', n: 3 });
  });
});

it('is the same every time, and adds up', () => {
  const x = { now: feb(15), albums: [rpm([song('A', AT.noBass), song('B', AT.recorded), song('C', facts({ arranged: true, tracks: band(2) })), ...plans()])] };
  expect(all(x)).toEqual(all(x));
  for (const s of all(x).list) expect(s.points.reduce((n, p) => n + p[1], 0)).toBe(s.score);
});

it('starts at the exact place', () => {
  const s = { id: 7, title: '' };
  expect(landing({ kind: 'take', song: s, part: { id: 'ab', name: 'bass' } })).toBe('/write/7?tracking=1&part=ab');
  expect(landing({ kind: 'take', song: s })).toBe('/write/7?go=tracks');
  expect(landing({ kind: 'words', song: s })).toBe('/write/7?go=words');
  expect(landing({ kind: 'start', song: null }, 9)).toBe('/write/9?go=chords');
  expect(landing({ kind: 'rough', song: s })).toBe('/write/7?go=rough');
  expect(landing({ kind: 'master', song: null, album: { id: 4 } })).toBe('/write/albums/4?go=finish');
  expect(landing({ kind: 'idea', song: null, idea: 3 })).toBe('/write?draft=3');
});
