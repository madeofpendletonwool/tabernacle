// Albums as the server sends them (albums.go).

import type { Access } from '../../api';
import type { JamSettings, MixSettings, Stage, TrackFX, TrackKind } from '../types';

/** What's in a song, for its stage and what it's missing (facts.ts makes the same from an open draft). */
export interface SongFacts {
  /** Written out (not repeats of another). */
  sections: number;
  /** Names of sections with no chords (or riff), and of ones that want words and have none. */
  no_chords: string[];
  no_words: string[];
  lines: number;
  /** As played. */
  bars: number;
  arranged: boolean;
  /** 1..5: the arrangement's, weighted by bars; null if none is set. */
  energy: number | null;
  /**
   * Regions heard on each; `unused`: there are none, and the song doesn't need any; `direct`: its
   * amp is on, so it's plugged straight in and makes no noise in the room. (No id: a copy kept from before.)
   */
  tracks: { id?: string; name: string; kind: TrackKind; regions: number; unused?: boolean; direct?: boolean }[];
  /** When the takes heard in the song were recorded, oldest first, when the last of them reached the server, and the mixdown ('' = none). */
  takes: string[];
  last?: string;
  mix: string;
}

/** Met by `min` tracks or `sec` seconds, whichever comes first (null: doesn't count). */
export interface AlbumGoal {
  min: number | null;
  /** The most tracks this kind of release takes. */
  max: number | null;
  sec: number | null;
}

export type Preset = 'custom' | 'rpm-album' | 'rpm-ep' | 'rpm-single';

export interface AlbumSong {
  id: number;
  title: string;
  artist: string;
  key: string;
  capo: number;
  tuning: string;
  tuning_name: string;
  bpm: number | null;
  time_signature: string;
  duration_sec: number | null;
  draft: boolean;
  access: Access;
  /** Written here: it opens in the editor. */
  written: boolean;
  /** Set by hand ('' = worked out from the facts). */
  stage: Stage;
  facts: SongFacts | null;
}

/** A song on the album, or (song null, not gone) a placeholder with what's planned for it. */
export interface AlbumTrack {
  id: number;
  song: AlbumSong | null;
  /** Its song isn't shared with this person any more. */
  gone?: boolean;
  title: string;
  note: string;
  key: string;
  bpm: number | null;
  energy: number | null;
  mood: string;
  /** For a song not written here (one that is has its own). */
  stage: Stage;
}

export interface AlbumRef {
  text: string;
  song: { id: number; title: string; artist: string } | null;
  gone?: boolean;
}

export interface Album {
  id: number;
  title: string;
  artist: string;
  preset: Preset;
  /** A day, YYYY-MM-DD. */
  start_date: string | null;
  /** An instant (UTC). */
  deadline: string | null;
  goal: AlbumGoal;
  theme: string;
  rules: string[];
  refs: AlbumRef[];
  words: string[];
  dismissed: string[];
  template_id: number | null;
  archived: boolean;
  created_at: string;
  updated_at: string;
  tracks: AlbumTrack[];
}

export interface AlbumPatch {
  title?: string;
  artist?: string;
  preset?: Preset;
  start_date?: string | null;
  deadline?: string | null;
  goal?: AlbumGoal;
  theme?: string;
  rules?: string[];
  /** keep: the reference at this place before, sent back as it was. */
  refs?: { text: string; song_id?: number; keep?: number }[];
  words?: string[];
  add_words?: string[];
  drop_words?: string[];
  dismiss?: string[];
  undismiss?: boolean;
  template_id?: number | null;
  archived?: boolean;
}

export interface TrackPatch {
  song_id?: number;
  title?: string;
  note?: string;
  key?: string;
  bpm?: number | null;
  energy?: number | null;
  mood?: string;
  stage?: Stage;
  position?: number;
}

// ---- sound templates ----

export interface SetupTrack {
  name: string;
  kind: TrackKind;
  color?: string;
  vol: number;
  pan: number;
  fx?: TrackFX;
}

/** A draft's setup: its tracks without recordings, the master, the backing jam. */
export interface SoundSetup {
  tracks: SetupTrack[];
  mix?: MixSettings;
  jam?: JamSettings;
}

export interface SoundTemplate {
  id: number;
  name: string;
  setup: SoundSetup;
  created_at: string;
  updated_at: string;
}
