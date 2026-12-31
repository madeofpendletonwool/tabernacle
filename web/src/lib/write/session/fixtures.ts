// Made-up albums at different points of a month, for the tests.

import { PRESETS, rpmDates } from '../album/goal';
import type { Album, AlbumSong, AlbumTrack, SongFacts } from '../album/types';
import type { DraftSummary, TrackKind } from '../types';
import type { PastSession, PastStep, StepKind } from './types';

export const facts = (p: Partial<SongFacts> = {}): SongFacts => ({ sections: 3, no_chords: [], no_words: [], lines: 16, bars: 80, arranged: false, energy: null, tracks: [], takes: [], mix: '', ...p });
export const T = (kind: TrackKind, regions = 1, name = '', more: Partial<SongFacts['tracks'][number]> = {}) => ({ id: `t-${kind}${name.length}`, name, kind, regions, ...more });
/** The usual four, with the first `n` recorded. */
export const band = (n: number) => [T('acoustic', n > 0 ? 1 : 0), T('bass', n > 1 ? 1 : 0), T('electric', n > 2 ? 1 : 0), T('vocal', n > 3 ? 1 : 0)];

export const AT = {
  idea: facts({ sections: 1, lines: 0, no_words: ['Verse'] }),
  halfWritten: facts({ no_words: ['Bridge'] }),
  written: facts({ tracks: band(0) }),
  arranged: facts({ arranged: true, tracks: band(0) }),
  noBass: facts({ arranged: true, tracks: [T('acoustic'), T('bass', 0), T('electric'), T('vocal')], takes: ['2027-02-03T10:00:00Z'] }),
  recorded: facts({ arranged: true, tracks: band(4), takes: ['2027-02-03T10:00:00Z'], last: '2027-02-03T10:00:00Z' }),
  rough: facts({ arranged: true, tracks: band(4), takes: ['2027-02-03T10:00:00Z'], last: '2027-02-03T10:00:00Z', rough: true }),
  mixed: facts({ arranged: true, tracks: band(4), takes: ['2027-02-03T10:00:00Z'], last: '2027-02-03T10:00:00Z', mix: '2027-02-05T10:00:00Z' }),
};

let ids = 100;
export function song(title: string, f: SongFacts, p: Partial<AlbumSong> = {}): AlbumTrack {
  const id = ++ids;
  return {
    id, title: '', note: '', key: '', bpm: null, energy: null, mood: '', stage: '',
    song: { id, title, artist: '', key: 'G', capo: 0, tuning: '', tuning_name: '', bpm: 100, time_signature: '4/4', duration_sec: 210, draft: true, access: 'owner', written: true, stage: '', facts: f, ...p },
  };
}
export const plan = (title: string, note = ''): AlbumTrack => ({ ...song('', facts()), song: null, title, note });
export const done = (title: string) => song(title, AT.mixed, { stage: 'done' });

export const rpm = (tracks: AlbumTrack[], p: Partial<Album> = {}): Album => ({
  id: 1, title: 'Kitchen Songs', artist: '', preset: 'rpm-album', ...rpmDates(2027), goal: PRESETS[0].goal, theme: '', rules: [], refs: [], words: [], dismissed: [],
  template_id: null, archived: false, created_at: '2026-12-30T10:00:00Z', updated_at: '2026-12-30T10:00:00Z', tracks, ...p,
});

export const draft = (title: string, f: SongFacts, p: Partial<DraftSummary> = {}): DraftSummary => {
  const id = ++ids;
  return {
    id, title, artist: '', key: 'G', bpm: 100, time_signature: '4/4', feel: 'straight', stage: '', draft: true, updated_at: '2027-01-01T10:00:00Z', created_at: '2027-01-01T10:00:00Z',
    preview: [], strip: '', bars: 80, lines: f.lines, clips: 0, shared: false, owner: { id: 1, username: 'me', display_name: '' }, mine: true, access: 'owner', facts: f, ...p,
  };
};

export const past = (at: string, minutes: number, ...steps: [song: number | null, kind: StepKind, min: number, units: number][]): PastSession => ({
  uid: `s${Date.parse(at)}`, started_at: at, ended_at: new Date(Date.parse(at) + minutes * 60_000).toISOString(), minutes, quiet: false,
  steps: steps.map(([song_id, kind, min, units]): PastStep => ({ song_id, kind, seconds: min * 60, units })),
});
