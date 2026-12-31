import { describe, expect, it } from 'vitest';
import type { DraftStructure, Region, Track, TrackKind } from '../types';
import { mapTrack, observe, between } from './cohesion';
import { songFacts } from './facts';
import fixture from './facts.fixture.json';
import { couldCut, goalText, paceLines, PRESETS, progress, rpmDates, rpmYear, songsToGo, timeLeft, trackSeconds, deadlineText } from './goal';
import { mixedAs, type Playable } from './print';
import { earlyTakes, missing, staleMix, suggestStage, trackMissing, trackStage } from './stage';
import { applyTemplate, previewTemplate, setupOf } from './template';
import type { Album, AlbumSong, AlbumTrack, SongFacts } from './types';

const facts = (p: Partial<SongFacts> = {}): SongFacts => ({ sections: 3, no_chords: [], no_words: [], lines: 12, bars: 60, arranged: false, energy: null, tracks: [], takes: [], mix: '', ...p });
const T = (kind: TrackKind, regions = 1, name = '') => ({ name, kind, regions });
let n = 0;
const track = (p: Partial<AlbumTrack> = {}, song: Partial<AlbumSong> | null = null): AlbumTrack => ({
  id: ++n,
  title: '',
  note: '',
  key: '',
  bpm: null,
  energy: null,
  mood: '',
  stage: '',
  ...p,
  song: song && {
    id: n, title: `Song ${n}`, artist: '', key: 'G', capo: 0, tuning: '', tuning_name: '', bpm: 100, time_signature: '4/4', duration_sec: 200,
    draft: true, access: 'owner', written: true, stage: '', facts: facts(), ...song,
  },
});
const done = (sec = 200) => track({}, { stage: 'done', duration_sec: sec });
const RPM = PRESETS[0].goal;
const feb = rpmDates(2027);
const album = (tracks: AlbumTrack[], p: Partial<Album> = {}) => ({ goal: RPM, preset: 'rpm-album' as const, ...feb, tracks, ...p });

describe('what is in a song', () => {
  for (const c of fixture)
    it(`matches the server: ${c.name}`, () => {
      const structure = c.structure as unknown as DraftStructure;
      expect(songFacts(structure, c.takes, c.mix ?? '', c.song && mixedAs(c.print, { structure, ...(c.song as Omit<Playable, 'structure'>) }))).toEqual(c.want);
    });
});

describe('stages', () => {
  it('go back when the mix isn’t what was mixed down', () => {
    const f = facts({ tracks: [T('vocal'), T('bass')], takes: ['2027-02-03T10:00:00Z'], mix: '2027-02-05T10:00:00Z' });
    const last = (x: SongFacts) => [staleMix(x), suggestStage(x), missing(x, { key: 'G', bpm: 90 }).at(-1)?.text];
    // No code: by the times, as before there were any.
    expect(last(f)).toEqual(['', 'mixed', 'not arranged']);
    expect(last({ ...f, last: '2027-02-06T10:00:00Z' })).toEqual(['recorded', 'tracked', 'the mixdown is older than the last take']);
    expect(last({ ...f, mixed: 'same' })[0]).toBe('');
    expect(last({ ...f, mixed: 'changed' })).toEqual(['changed', 'tracked', 'the mix has changed since the mixdown']);
    expect(last({ ...f, mixed: 'changed', last: '2027-02-06T10:00:00Z' })[0]).toBe('recorded');
    // A take that was in the mixdown, but took longer to arrive.
    expect(last({ ...f, mixed: 'same', last: '2027-02-06T10:00:00Z' })[0]).toBe('');
    expect(staleMix(facts())).toBe('');
    // Called done by hand: still said.
    expect(trackMissing(track({}, { stage: 'done', facts: { ...f, mixed: 'changed' } })).map((m) => m.code)).toEqual(['old-mixdown']);
    expect(trackMissing(track({}, { stage: 'done', facts: f }))).toEqual([]);
  });
  it('follow the contents', () => {
    expect(suggestStage(facts({ sections: 0, lines: 0 }))).toBe('idea');
    expect(suggestStage(facts({ sections: 1 }))).toBe('idea');
    expect(suggestStage(facts({ no_words: ['Bridge'] }))).toBe('idea');
    expect(suggestStage(facts({ no_chords: ['Solo'] }))).toBe('idea');
    expect(suggestStage(facts())).toBe('written');
    expect(suggestStage(facts({ arranged: true }))).toBe('arranged');
    // One scratch take doesn't make it tracked, nor does a track still empty, nor words nobody sang.
    expect(suggestStage(facts({ tracks: [T('acoustic')] }))).toBe('written');
    expect(suggestStage(facts({ tracks: [T('acoustic'), T('vocal'), T('bass', 0)] }))).toBe('written');
    expect(suggestStage(facts({ tracks: [T('acoustic'), T('bass')] }))).toBe('written');
    expect(suggestStage(facts({ tracks: [T('acoustic'), T('vocal')] }))).toBe('tracked');
    expect(suggestStage(facts({ lines: 0, no_words: ['Verse'], tracks: [T('acoustic'), T('bass')] }))).toBe('tracked');
  });
  it('a track the song doesn’t need isn’t waited for', () => {
    const no = (kind: TrackKind) => ({ ...T(kind, 0), unused: true });
    const song = { key: 'G', bpm: 90 };
    expect(suggestStage(facts({ tracks: [T('acoustic'), T('vocal'), no('bass')] }))).toBe('tracked');
    // One guitar, and everything else said not to be needed, the words too: that's the song.
    expect(suggestStage(facts({ tracks: [T('acoustic'), no('bass'), no('vocal')] }))).toBe('tracked');
    expect(suggestStage(facts({ tracks: [T('acoustic'), no('bass')] }))).toBe('written'); // nobody sang the words
    expect(suggestStage(facts({ lines: 0, tracks: [no('bass'), no('vocal')] }))).toBe('idea');
    const say = (tracks: SongFacts['tracks']) => missing(facts({ arranged: true, tracks }), song).map((m) => m.text);
    expect(say([T('acoustic'), no('bass'), T('vocal', 0)])).toEqual(['no vocal take', 'no mixdown']);
    expect(say([T('acoustic'), no('vocal')])).toEqual(['no mixdown']);
    expect(say([no('acoustic')])).toEqual(['nothing recorded']);
  });
  it('a mixdown is as new as when the last take arrived, not when it was played', () => {
    const f = { tracks: [T('acoustic'), T('vocal')], takes: ['2027-01-03T10:00:00Z', '2027-02-05T10:00:00Z'], last: '2027-02-08T10:00:00Z' };
    expect(suggestStage(facts({ ...f, mix: '2027-02-06T10:00:00Z' }))).toBe('tracked');
    expect(suggestStage(facts({ ...f, mix: '2027-02-09T10:00:00Z' }))).toBe('mixed');
  });
  it('a mixdown counts while it is newer than the takes', () => {
    const f = { tracks: [T('acoustic'), T('vocal')], takes: ['2027-02-03T10:00:00Z', '2027-02-05T10:00:00Z'] };
    expect(suggestStage(facts({ ...f, mix: '2027-02-06T10:00:00Z' }))).toBe('mixed');
    expect(suggestStage(facts({ ...f, mix: '2027-02-04T10:00:00Z' }))).toBe('tracked');
    expect(missing(facts({ ...f, mix: '2027-02-04T10:00:00Z' }), { key: 'G', bpm: 90 }).at(-1)!.code).toBe('old-mixdown');
  });
  it('are the song’s own when set by hand, and done is never suggested', () => {
    expect(trackStage(track({}, { stage: 'done' }))).toEqual({ stage: 'done', byHand: true, suggested: 'written' });
    expect(trackStage(track({ title: 'Closer' })).stage).toBe('idea');
    expect(trackStage(track({ stage: 'mixed' }, { written: false, facts: null })).stage).toBe('mixed');
    // A track's own stage means nothing for a song that has one.
    expect(trackStage(track({ stage: 'done' }, {})).stage).toBe('written');
  });
  it('says what is missing in plain words', () => {
    const say = (f: Partial<SongFacts>, s = { key: 'G', bpm: 90 as number | null }) => missing(facts({ arranged: true, ...f }), s).map((m) => m.text);
    expect(say({ sections: 0, lines: 0 }, { key: '', bpm: null })).toEqual(['nothing written yet', 'no key', 'no tempo', 'nothing recorded']);
    expect(say({ no_words: ['Verse', 'Bridge'], no_chords: ['Solo'] })).toEqual(['no chords in Solo', '2 sections without words', 'nothing recorded']);
    expect(say({ tracks: [T('acoustic'), T('bass', 0), T('vocal', 0, 'Lead vox')] })).toEqual(['no bass or lead vox take', 'no mixdown']);
    expect(say({ tracks: [T('acoustic')] })).toEqual(['no vocal take', 'no mixdown']);
  });
  it('leaves out what is behind the stage it is at', () => {
    const t = track({}, { stage: 'tracked', facts: facts({ lines: 0, no_words: ['Verse'], tracks: [T('acoustic')] }) });
    expect(trackMissing(t).map((m) => m.text)).toEqual(['no mixdown']);
    expect(trackMissing(done())).toEqual([]);
  });
  it('points out takes from before the start', () => {
    const t = track({}, { facts: facts({ takes: ['2027-01-20T12:00:00Z', '2027-02-10T12:00:00Z'] }) });
    expect(earlyTakes(t, '2027-02-01')).toBe(1);
    expect(earlyTakes(t, null)).toBe(0);
  });
});

describe('goal and pace', () => {
  it('RPM closes at 11:59 UTC on March 2, everywhere', () => {
    expect(feb).toEqual({ start_date: '2027-02-01', deadline: '2027-03-02T11:59:00Z' });
    expect(deadlineText(feb.deadline, 'en-US', 'Etc/GMT+12').replace(/\s/g, ' ')).toBe('Mon, Mar 1, 11:59 PM');
    expect(deadlineText(feb.deadline, 'en-US', 'America/Chicago').replace(/\s/g, ' ')).toBe('Tue, Mar 2, 5:59 AM');
    expect(rpmYear(new Date('2026-12-30T12:00:00Z'))).toBe(2027);
    expect(rpmYear(new Date('2027-02-10T12:00:00Z'))).toBe(2027);
  });
  it('is met by tracks or by minutes', () => {
    expect(goalText(RPM)).toBe('10 tracks or 35 minutes');
    expect(goalText(PRESETS[1].goal)).toBe('4 to 9 tracks or 15 minutes');
    expect(progress(album(Array.from({ length: 10 }, () => done(60))))).toMatchObject({ met: true, planned: true });
    expect(progress(album(Array.from({ length: 7 }, () => done(300))))).toMatchObject({ met: true });
    expect(progress(album(Array.from({ length: 9 }, () => done(200))))).toMatchObject({ met: false, planned: false, done: 9 });
    expect(progress(album([]))).toMatchObject({ met: false, planned: false, seconds: 0 });
  });
  it('counts an unwritten song at a usual length', () => {
    expect(trackSeconds(track({ title: 'x' }))).toEqual({ seconds: 210, estimated: true });
    expect(trackSeconds(track({}, { duration_sec: 9, facts: facts({ sections: 1 }) }))).toEqual({ seconds: 210, estimated: true });
    expect(trackSeconds(track({}, { duration_sec: null }))).toEqual({ seconds: 144, estimated: true });
    expect(trackSeconds(done(187))).toEqual({ seconds: 187, estimated: false });
  });
  it('takes whichever way is shorter', () => {
    // 5 done at 6 minutes: one more long song beats five more.
    expect(songsToGo(album([...Array.from({ length: 5 }, () => done(360)), track({}, { duration_sec: 320 })]))).toBe(1);
    expect(songsToGo(album([]))).toBe(10);
    expect(songsToGo(album([done(), track({}, {})], { goal: { min: null, max: null, sec: null } }))).toBe(1);
  });
  it('leaves out the least far along first, and only what the goal can spare', () => {
    const l = Array.from({ length: 11 }, () => track({}, {}));
    const closer = track({ title: 'Slow closer' });
    expect(couldCut(album([closer, ...l])).map((t) => t.id)).toEqual([closer.id, l[10].id]);
    expect(couldCut(album(l.slice(0, 10).map((t) => ({ ...t, song: { ...t.song!, duration_sec: 100 } }))))).toEqual([]);
  });
  it('says so calmly', () => {
    const at = (d: string) => new Date(d);
    const ten = Array.from({ length: 10 }, () => track({}, {}));
    expect(paceLines(album(ten), at('2027-02-10T12:00:00Z'))).toEqual(['10 songs to finish in 19 days: about one every 2 days.']);
    expect(paceLines(album(ten), at('2027-02-20T12:00:00Z'))).toEqual(['10 songs to finish in 9 days: about one a day.', '4 songs or 15 minutes would count as an EP.']);
    expect(paceLines(album(ten), at('2027-01-10T12:00:00Z'))[0]).toMatch(/^10 songs to finish in 29 days once it starts: about one every 3 days\.$/);
    expect(paceLines(album([...ten, track({ title: 'Slow closer' })]), at('2027-02-10T12:00:00Z'))[1]).toBe('You could leave out “Slow closer” and still meet the goal.');
    expect(paceLines(album([done(), ...ten]), at('2027-04-01T12:00:00Z'))[0]).toMatch(/^The deadline was .*\. 1 of 10 songs is done, and everything stays open\.$/);
    expect(paceLines(album([...Array.from({ length: 10 }, () => done()), ten[0]]), at('2027-02-10T12:00:00Z'))).toEqual(['The goal is met with 10 songs done. 1 song more on the list if you want it.']);
    expect(timeLeft(feb, at('2027-02-10T12:00:00Z'))).toBe('19 days left');
    expect(timeLeft(feb, at('2027-03-02T09:00:00Z'))).toBe('2 hours left');
    expect(timeLeft(feb, at('2027-03-05T09:00:00Z'))).toBe('');
  });
});

describe('the running order', () => {
  const m = (key: string, bpm: number | null, energy: number | null = null, ts = '4/4') => mapTrack(track({ energy }, { key, bpm, time_signature: ts }));
  const keys = (l: ReturnType<typeof m>[]) => observe(l).map((o) => o.key.split(':')[0]);
  it('notices neighbours alike, and says which', () => {
    const l = [m('A', 120), m('G', 98), m('G', 102), m('G', 96), m('Em', 140)];
    const o = observe(l);
    expect(o.map((x) => x.text)).toContain('Tracks 2 to 4 are all in G at a similar tempo.');
    expect(o.find((x) => x.key.startsWith('same-key'))!.tracks).toEqual(l.slice(1, 4).map((t) => t.id));
    expect(keys([m('G', 98), m('G', 102)])).toEqual([]);
    expect(keys([m('G', 98), m('G', 120), m('G', 98)])).toEqual([]);
  });
  it('notices what there is none of', () => {
    expect(keys([m('G', 90, 3), m('A', 130, 4), m('C', 70, 5), m('D', 110, 3)])).toEqual(['no-quiet']);
    expect(keys([m('G', 90, 3), m('A', 130, 2), m('C', 70, 5), m('D', 110, 3)])).toEqual([]);
    // Not known isn't the same as none.
    expect(keys([m('G', 90), m('A', 130), m('C', 70), m('D', 110)])).toEqual([]);
  });
  it('notices the same meter, tempo and mode all through', () => {
    const l = [m('G', 100), m('A', 104), m('C', 108), m('D', 101), m('E', 99)];
    expect(keys(l)).toEqual(['meter', 'tempo-range', 'all-major']);
    expect(keys([...l.slice(0, 4), m('Em', 60, null, '6/8')])).toEqual([]);
  });
  it('is the same every time, and a placeholder’s plan counts', () => {
    const l = [m('G', 100), mapTrack(track({ title: 'gap', key: 'G', bpm: 101, energy: 2 })), m('G', 104)];
    expect(observe(l)).toEqual(observe(l));
    expect(keys(l)).toEqual(['same-key']);
    expect(between(l[0], l[1])).toMatchObject({ relation: 'same', bpmDelta: 1 });
  });
});

describe('sound templates', () => {
  const region = (id: string): Region => ({ id, item: 'a', bar: 0, tick: 0, dur: 2, takes: [{ take: 'take0001', at: 0 }], pick: 0 });
  const tr = (id: string, kind: TrackKind, name: string, p: Partial<Track> = {}): Track => ({ id, kind, name, vol: 1, pan: 0, regions: [region('r' + id)], ...p });
  const st = (tracks: Track[]): DraftStructure => ({ v: 2, sections: [], tracks });
  const reverb = { reverb: { on: true, kind: 'hall' as const, mix: 0.3 } };

  it('keep the setup and none of the recordings', () => {
    const s = { ...st([tr('a', 'vocal', 'Lead', { fx: reverb, mute: true, solo: true, unused: true })]), mix: { vol: 0.9, limiter: true }, jam: { parts: { drums: { vol: 1, solo: true, pattern: 'rock' } }, count_in: 2, click: true, fills: false } };
    expect(setupOf(s)).toEqual({
      tracks: [{ name: 'Lead', kind: 'vocal', vol: 1, pan: 0, fx: reverb }],
      mix: { vol: 0.9, limiter: true },
      jam: { parts: { drums: { vol: 1, pattern: 'rock' } }, count_in: 2, click: true, fills: false },
    });
  });
  it('match by kind and name, then the only one of a kind, and leave recordings alone', () => {
    const s = st([tr('a', 'electric', 'Rhythm'), tr('b', 'bass', 'DI'), tr('c', 'keys', 'Organ')]);
    const before = JSON.stringify(s.tracks!.map((t) => [t.id, t.name, t.regions]));
    const plan = applyTemplate(s, {
      tracks: [
        { name: 'Lead', kind: 'electric', vol: 0.7, pan: 0.3 },
        { name: 'rhythm', kind: 'electric', vol: 0.8, pan: -0.4, fx: reverb },
        { name: 'Bass', kind: 'bass', vol: 0.9, pan: 0 },
      ],
      mix: { vol: 0.8, limiter: true },
    });
    expect(plan).toEqual({ changed: [{ name: 'Rhythm', what: ['volume', 'pan', 'effects'] }, { name: 'DI', what: ['volume'] }], added: ['Lead'], noRoom: [], kept: ['Organ'], mix: true, jam: false, nothing: false });
    expect(JSON.stringify(s.tracks!.slice(0, 3).map((t) => [t.id, t.name, t.regions]))).toBe(before);
    expect(s.tracks![3]).toMatchObject({ name: 'Lead', kind: 'electric', regions: [] });
    expect(new Set(s.tracks!.map((t) => t.id)).size).toBe(4);
  });
  it('stop at eight tracks, and say which had no room', () => {
    const s = st(Array.from({ length: 7 }, (_, i) => tr('t' + i, 'other', 'Loop ' + i)));
    const setup = { tracks: [{ name: 'Vox', kind: 'vocal' as const, vol: 1, pan: 0 }, { name: 'Bass', kind: 'bass' as const, vol: 1, pan: 0 }, { name: 'Loop 3', kind: 'other' as const, vol: 0.5, pan: 0 }] };
    const look = previewTemplate(s, setup);
    expect(s.tracks).toHaveLength(7);
    const plan = applyTemplate(s, setup);
    expect(plan).toEqual(look);
    expect(plan).toMatchObject({ added: ['Vox'], noRoom: ['Bass'], changed: [{ name: 'Loop 3', what: ['volume'] }] });
    expect(s.tracks).toHaveLength(8);
    expect(s.tracks!.flatMap((t) => t.regions)).toHaveLength(7);
  });
  it('do nothing the second time', () => {
    const s = st([tr('a', 'vocal', 'Lead')]);
    const setup = { tracks: [{ name: 'Lead', kind: 'vocal' as const, vol: 0.5, pan: 0, fx: reverb }, { name: 'Bass', kind: 'bass' as const, vol: 1, pan: 0 }] };
    applyTemplate(s, setup);
    const after = JSON.stringify(s);
    expect(applyTemplate(s, setup).nothing).toBe(true);
    expect(JSON.stringify(s)).toBe(after);
  });
});
