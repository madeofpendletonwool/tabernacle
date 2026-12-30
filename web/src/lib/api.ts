import type { ImportPayload } from './bookmarklet';
import { auth, type User } from './auth.svelte';
import type { Instrument } from './chorddb';
import type { Artist, ArtistDetail } from './artists';
import type { BatchBody, BatchItemResult } from './importbatch';
import type { PatternsSource, StrumPattern } from './strum';
import type { SimplifyLevel } from './simplify';
import type { ViewMode } from './views';
import type { SearchResult } from './search';
import type { LiveInvite } from './band/logic';
import type { AdminEvent, AdminUser, Invite, InviteInput, InviteLanding, SettingsResponse, Stats } from './admin';
import type { Album } from './write/album/types';
import type { BandIdea, Clip, ClipUsage, Draft, DraftRevision, DraftStructure, Feel, Idea, Notebook, RevisionDetail, SaveResult, Stage } from './write/types';
import { dispositionName, type BackupInfo, type BackupStatus, type LibraryImportResult, type RestoreResult } from './backups';

export interface Person {
  id: number;
  username: string;
  display_name: string;
}

/** suggest: may comment and record parts, not change the song (songs written here only). */
export type Access = 'owner' | 'edit' | 'suggest' | 'view';
export type SharePermission = Exclude<Access, 'owner'>;

export type BpmSource = '' | 'ug' | 'deezer' | 'getsongbpm' | 'manual' | 'tap';
export type ScrollModePref = '' | 'length' | 'tempo' | 'manual' | 'recording';

export interface Song {
  id: number;
  owner_id: number;
  ug_id: number | null;
  title: string;
  artist: string;
  type: string;
  key: string;
  capo: number;
  tuning: string;
  tuning_name: string;
  difficulty: string;
  rating: number | null;
  votes: number | null;
  content?: string;
  format: string;
  source_url: string;
  created_at: string;
  updated_at: string;
  /** The artist page this song is on. */
  artist_id: number | null;
  /** UG's id for the song: every version of it shares one. */
  ug_song_id: number | null;
  /** UG's version number within the song and type. */
  version: number | null;
  /** Tempo, shared like the rest of the sheet. */
  bpm: number | null;
  time_signature: string;
  duration_sec: number | null;
  bpm_source: BpmSource;
  bpm_checked_at: string | null;
  /**
   * Strumming patterns the song shows (single-song responses only): written
   * here ('user') or Ultimate Guitar's ('ug'). Absent = none. In a patch, a
   * list replaces the song's own ([] = none, hiding UG's); null = UG's again.
   */
  patterns?: StrumPattern[] | null;
  patterns_source?: PatternsSource;
  /** Ultimate Guitar's patterns are there to go back to (send patterns: null). */
  patterns_ug?: boolean;
  // The signed-in user's own settings
  favorite: boolean;
  transpose: number;
  scroll_speed: number;
  my_capo: number | null;
  /** Diagrams this person picked for the song; null = their default. */
  instrument: Instrument | null;
  notes: string;
  last_opened_at: string | null;
  /** How this person auto-scrolls it: '' (auto), length, tempo or manual. */
  scroll_mode: ScrollModePref;
  /** Pace nudge, percent. */
  scroll_nudge: number;
  /** Tempo mode: bars per line; null = the default. */
  bars_per_line: number | null;
  /** Chord simplification for this person; '' = their default. */
  simplify: '' | SimplifyLevel;
  /** View mode for this person; '' = their default. */
  view_mode: '' | ViewMode;
  access: Access;
  owner: Person;
  share_count: number;
  /** Bands this person sees the song through (absent for their own songs). */
  via_groups?: GroupRef[];
  /** The owner is a friend who shares their library with friends. */
  via_friend?: boolean;
  /** The song this one was copied from ("Add to my library"). */
  forked_from?: number | null;
  /** Its version group: songs with the same key are versions of one song. */
  group_key?: string;
  /** A score file song (format 'file': Guitar Pro, MusicXML, alphaTex). */
  file?: SongFile;
  /** Still a private idea in its owner's notebook (Write). */
  draft?: boolean;
  /** Written in the notebook: its text comes from the draft's sections (edit it there). */
  written?: boolean;
  /** Written in the notebook, with a mixdown attached: press play. */
  mix?: { url: string; duration_ms: number; created_at: string } | null;
}

// ---- The library, a song (every version of it) a row: GET /api/library ----

export interface LibraryRow {
  /** The song's version group (the same for every version). */
  group: string;
  /** The version the row opens (the person's instrument's best). */
  id: number;
  title: string;
  artist: string;
  artist_id: number | null;
  type: string;
  key: string;
  capo: number;
  format: string;
  mine: boolean;
  owner?: Person;
  via_groups?: GroupRef[];
  via_friend?: boolean;
  /** My song, shared with someone (the badge). */
  shared?: boolean;
  /** Every version's type. */
  types: string[];
  favorite: boolean;
  /** The versions starred (unstarring a row unstars them all). */
  fav_ids?: number[];
  added: string;
  opened: string | null;
  plays?: number;
  image?: string;
  /** A notebook idea, not a finished song yet. */
  draft?: boolean;
}

export interface LibrarySection {
  label: string;
  index: number;
}

export interface LibraryPage {
  rows: LibraryRow[];
  total: number;
  versions: number;
  /** Index of rows[0] in the whole list. */
  start: number;
  /** Cursor for the page after this one. */
  next?: string;
  /** Changes when the list was rebuilt: indexes may have moved. */
  snap: string;
  sections?: LibrarySection[];
}

export interface LibraryQuery {
  scope?: 'mine' | 'shared' | 'groups' | 'friends' | 'all';
  favorite?: boolean;
  type?: string;
  instrument?: string;
  artist?: number;
  q?: string;
  sort?: string;
  part?: string;
}

export interface LibraryFacets {
  scopes: Record<string, number>;
  versions: Record<string, number>;
  types: { id: string; count: number }[];
  instruments: { id: string; count: number }[];
}

/** A page of the compact index for offline copies (see offline/libstore.ts). */
export interface LibrarySyncPage {
  epoch: string;
  rev: number;
  full: boolean;
  vis: boolean;
  more: boolean;
  after: number;
  total: number;
  rows: unknown[][];
  names: string[];
  types: string[];
  gone: number[];
  ids?: string;
  sig: string;
  people: Record<string, Person>;
  groups: GroupRef[];
}

// ---- Score files (Guitar Pro and friends) ----

export type ScoreFormat = 'gp3' | 'gp4' | 'gp5' | 'gpx' | 'gp' | 'musicxml' | 'mxl' | 'alphatex';
export type ScoreInstrument = 'guitar' | 'bass' | 'ukulele' | 'drums' | 'keys' | 'vocals' | 'other';

export interface ScoreTrack {
  name: string;
  /** General MIDI program, 0–127. */
  program: number;
  strings: number;
  /** MIDI notes, highest string first. */
  tuning?: number[];
  percussion: boolean;
  capo?: number;
  instrument: ScoreInstrument;
}

/** What the server read from the file (single-song answers only). */
export interface ScoreMeta {
  format: ScoreFormat;
  version?: string;
  title: string;
  subtitle?: string;
  artist: string;
  album?: string;
  words?: string;
  music?: string;
  tabber?: string;
  copyright?: string;
  tempo?: number;
  time_signature?: string;
  key?: string;
  capo?: number;
  bars: number;
  duration_sec?: number;
  tracks: ScoreTrack[];
  lyrics?: string;
}

export interface SongFile {
  sha256: string;
  format: ScoreFormat;
  size: number;
  /** As uploaded. */
  name: string;
  meta?: ScoreMeta;
}

export interface FileResult {
  name: string;
  status: 'imported' | 'duplicate' | 'failed';
  error?: string;
  song_id?: number;
  title?: string;
  artist?: string;
  type?: string;
}

export interface FileImport {
  id: number;
  source: 'web' | 'cli' | 'library';
  label: string;
  started_at: string;
  updated_at: string;
  imported: number;
  duplicates: number;
  failed: number;
  finished: boolean;
  failures?: { name: string; error: string }[];
}

export interface HomeImport {
  id: number;
  count: number;
  source: string;
  at: string;
  songs: HomeSong[];
}

/** Where a song's original file downloads from (signed in, or by a public link). */
export function songFileUrl(song: { id: number; file?: SongFile }, opts: { download?: boolean; token?: string; setlistToken?: string } = {}): string {
  const base = opts.token
    ? `/api/public/${opts.token}/file`
    : opts.setlistToken
      ? `/api/public/${opts.setlistToken}/songs/${song.id}/file`
      : `/api/songs/${song.id}/file`;
  const q = new URLSearchParams();
  if (song.file?.sha256) q.set('v', song.file.sha256);
  if (opts.download) q.set('download', '1');
  const qs = q.toString();
  return qs ? `${base}?${qs}` : base;
}

export interface Setlist {
  id: number;
  name: string;
  created_at: string;
  updated_at: string;
  song_count: number;
  songs?: Song[];
  /** An optional gig: when (wall clock, "2026-12-18" or "2026-12-18T20:30", no zone), where, notes. */
  gig_date?: string | null;
  venue?: string;
  notes?: string;
  access: Access;
  owner: Person;
  share_count: number;
  /** Bands this person sees the setlist through. */
  via_groups?: GroupRef[];
  /** How long the set should run (seconds), or none. */
  target_sec?: number | null;
  /** entries[i] is songs[i] as this set plays it (single setlists only). */
  entries?: SetlistEntry[];
}

/** What can be set on a setlist entry (see setbuilder.go). */
export interface EntryInput {
  song_id: number;
  /** Semitones from the sheet's key for this set; null = each person's own. */
  transpose: number | null;
  /** The capo for this set; null = each person's own. */
  capo: number | null;
  notes: string;
  /** Not null: a new set starts here, with this label ('' = "Set 2"…). */
  set_break: string | null;
}

/** An entry with what the builder knows about its song's text. */
export interface SetlistEntry extends EntryInput {
  chords?: string[];
  chord_counts?: number[];
  last_chord?: string;
  lines?: number;
}

// Groups are called "Bands" in the app (not band mode, the live session).

/** A band as a badge. */
export interface GroupRef {
  id: number;
  name: string;
  emoji: string;
  color: string;
}

export type GroupRole = 'owner' | 'admin' | 'member';

export interface GroupMember {
  user: Person;
  role: GroupRole;
  /** Lets the band see every song they import. */
  share_library: boolean;
  joined_at: string;
}

export interface Group extends GroupRef {
  description: string;
  created_at: string;
  updated_at: string;
  /** My role, and whether I share my library with it. */
  role: GroupRole;
  share_library: boolean;
  member_count: number;
  members: GroupMember[];
}

export interface GroupInvite {
  token: string;
  created_at: string;
  expires_at: string | null;
  created_by: Person | null;
}

export interface GroupDetail extends Group {
  setlists: Setlist[];
  /** Admins and the owner only. */
  invites: GroupInvite[];
}

export interface GroupLibrary {
  songs: Song[];
  /** Songs shared with the band one by one (the rest come from members' libraries). */
  shared: number[];
}

export interface GroupShareEntry {
  group: GroupRef;
  permission: SharePermission;
  created_at: string;
  /** I'm in this band (otherwise I can only remove it). */
  member: boolean;
}

export interface InvitePreview {
  group: GroupRef;
  description: string;
  member_count: number;
  member: boolean;
}

export type GroupInput = Partial<Pick<Group, 'name' | 'description' | 'color' | 'emoji'>>;

export interface ShareEntry {
  user: Person;
  permission: SharePermission;
  created_at: string;
}

export interface PublicLink {
  token: string;
  created_at: string;
}

export interface SharingInfo {
  shares: ShareEntry[];
  groups: GroupShareEntry[];
  link: PublicLink | null;
}

export type ShareKind = 'song' | 'setlist';

/** A setlist's gig details in a change; gig_date null or '' = no date. */
export interface SetlistGig {
  gig_date?: string | null;
  venue?: string;
  notes?: string;
}

// ---- Home ----

/** A song card on the home screen. */
export interface HomeSong extends Song {
  /** Album art of its recording (Navidrome), or ''. */
  cover: string;
  /** The artist's picture, or ''. */
  image: string;
  /** Recently added: when it came to me. */
  added_at?: string;
}

export interface HomeSetlist extends Setlist {
  first_song_id: number | null;
}

export interface HomeNewsItem {
  kind: 'song' | 'setlist';
  id: number;
  title: string;
  artist?: string;
  by: Person;
  at: string;
}

/** A band, and what's new in it since I last looked. */
export interface HomeBand extends GroupRef {
  member_count: number;
  members: Person[];
  seen_at: string;
  new_songs: number;
  new_setlists: number;
  latest: HomeNewsItem[];
}

/** The home screen's Friends section. */
export interface HomeFriends {
  cards: FeedCard[];
  unread: number;
  requests: number;
  /** How many friends I have. */
  friends: number;
}

export interface HomeData {
  now: string;
  live: LiveInvite[];
  continue: HomeSong[];
  /** Gigs from yesterday on (soonest first), then recently changed undated setlists. */
  setlists: HomeSetlist[];
  favorites: HomeSong[];
  recent: HomeSong[];
  rediscover: HomeSong[];
  bands: HomeBand[];
  counts: { songs: number; favorites: number; setlists: number; bands: number };
  /** Absent in answers saved before friends existed. */
  friends?: HomeFriends;
  for_you?: Rec[];
  /** Bulk imports of score files (more than a few files), newest first. */
  imports?: HomeImport[];
  /** The album being made (null: none; absent in older answers). */
  album?: Album | null;
}

// ---- Friends, the feed and recommendations ----

export type FriendStatus = 'none' | 'friends' | 'incoming' | 'outgoing' | 'self';

export interface FriendEntry extends Person {
  status: FriendStatus;
  /** Friends: since when; requests: when it was sent. */
  since?: string;
  /** Bands we're both in. */
  bands: GroupRef[];
  shares_library?: boolean;
  /** Why they're suggested. */
  reason?: 'band' | 'invited' | 'inviter';
}

export interface FriendsOverview {
  friends: FriendEntry[];
  incoming: FriendEntry[];
  outgoing: FriendEntry[];
  suggestions: FriendEntry[];
  /** Everyone else on the server. */
  people: FriendEntry[];
  hidden: Person[];
}

/** What friends get to see (Account → Privacy). */
export interface SocialPrefs {
  activity: boolean;
  adds: boolean;
  favorites: boolean;
  practice: boolean;
  setlists: boolean;
  private_titles: boolean;
  share_library: boolean;
}

export interface SocialCounts {
  requests: number;
  feed: number;
}

export type FeedKind = 'song_added' | 'favorite' | 'practice' | 'setlist_created' | 'gig_scheduled' | 'band_joined' | 'friends' | 'files_imported' | 'idea_shared';
export type ReactionEmoji = 'fire' | 'guitar' | 'heart';

export interface FeedSong {
  activity_id: number;
  /** null: a title the owner lets friends see, but not open. */
  id: number | null;
  title: string;
  artist: string;
  type: string;
  artist_id: number | null;
  image: string;
  /** I have a version of it already. */
  have: boolean;
}

export interface FeedSetlist {
  id: number;
  name: string;
  gig_date: string | null;
  venue: string;
  song_count: number;
}

export interface FeedCard {
  id: number;
  ids: number[];
  kind: FeedKind;
  actor: Person;
  at: string;
  since?: string;
  via?: 'import' | 'new' | 'copy' | 'mixed' | '';
  songs?: FeedSong[];
  count: number;
  artist?: { id: number | null; name: string; image: string };
  setlist?: FeedSetlist;
  group?: GroupRef;
  other?: Person;
  reactions: Partial<Record<ReactionEmoji, number>>;
  mine: ReactionEmoji[];
  unread: boolean;
}

export interface FeedPage {
  cards: FeedCard[];
  /** '' = nothing older. */
  next: string;
  seen_at: string;
  unread: number;
  now: string;
}

export interface RecReason {
  kind: 'gig' | 'friend_favs' | 'friend_practice' | 'top_artist' | 'fav_artist' | 'chords_known' | 'one_new_chord' | 'new' | 'source';
  people?: Person[];
  count?: number;
  artist?: string;
  setlist?: FeedSetlist;
  group?: GroupRef;
  chord?: string;
}

export interface Rec {
  song: HomeSong;
  key: string;
  artist_key: string;
  versions: number;
  score: number;
  reasons: RecReason[];
}

export interface ArtistRec {
  id: number | null;
  name: string;
  image: string;
  key: string;
  score: number;
  people: Person[];
  because: string[];
  song_count: number;
}

export interface Recommendations {
  songs: Rec[];
  artists: ArtistRec[];
  at: string;
}

export interface ProfileArtist {
  id: number | null;
  name: string;
  image: string;
  count: number;
}

export interface Profile extends Person {
  status: FriendStatus;
  since?: string;
  created_at: string;
  bands: GroupRef[];
  shares_library: boolean;
  hidden_by_me: boolean;
  library: Song[];
  library_count: number;
  activity: FeedCard[];
  top_artists: ProfileArtist[];
  both_know: { title: string; artist: string; my_id: number; their_id?: number }[];
  both_count: number;
}

/** What anonymous visitors to a public link get. */
export interface PublicSong {
  id: number;
  title: string;
  artist: string;
  type: string;
  key: string;
  capo: number;
  tuning: string;
  tuning_name: string;
  difficulty: string;
  content?: string;
  format: string;
  source_url: string;
  bpm: number | null;
  time_signature: string;
  duration_sec: number | null;
  bpm_source: BpmSource;
  patterns?: StrumPattern[];
  patterns_source?: PatternsSource;
  file?: SongFile;
}

export interface PublicItem {
  kind: ShareKind;
  song?: PublicSong;
  setlist?: { name: string; songs: PublicSong[]; entries?: EntryInput[] };
}

export type SongPatch = Partial<
  Pick<
    Song,
    | 'title'
    | 'artist'
    | 'type'
    | 'key'
    | 'capo'
    | 'tuning'
    | 'tuning_name'
    | 'difficulty'
    | 'content'
    | 'bpm'
    | 'bpm_source'
    | 'time_signature'
    | 'duration_sec'
    | 'patterns'
    | 'favorite'
    | 'transpose'
    | 'scroll_speed'
    | 'my_capo'
    | 'instrument'
    | 'notes'
    | 'scroll_mode'
    | 'scroll_nudge'
    | 'bars_per_line'
    | 'simplify'
    | 'view_mode'
  >
>;

// A 401 from these means wrong credentials, not an expired session.
const CREDENTIAL_URLS = ['/api/auth/login', '/api/auth/setup', '/api/auth/signup'];
/** Invite sign-up is a credential URL too (a 401 there isn't an expired session). */
const isCredentialURL = (url: string) => CREDENTIAL_URLS.includes(url) || /^\/api\/invite\/[^/]+\/signup$/.test(url);

/** The server answered with an error. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** A machine-readable reason some endpoints add (invite links: expired, used_up, revoked, not_found). */
    readonly code = '',
    /** The whole answer (a save turned away carries the draft as it is now). */
    readonly data: unknown = null,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** The server couldn't be reached (offline, server down, gateway error). */
export class NetworkError extends Error {
  constructor(message = "Can't reach the server") {
    super(message);
    this.name = 'NetworkError';
  }
}

export const isNetworkError = (e: unknown): e is NetworkError => e instanceof NetworkError;

/**
 * Hooks for the offline layer: it learns whether the server is reachable,
 * and decides what an expired session means (by default: the login screen).
 */
export const hooks = {
  reachable: (_ok: boolean) => {},
  unauthorized: () => {
    auth.user = null;
  },
};

// A reverse proxy in front of a stopped server answers with these.
export const GATEWAY = [502, 503, 504];
const TIMEOUT_MS = 15000;

interface ReqOptions {
  timeout?: number;
  /** A body sent as is (a file), with this content type. */
  raw?: { body: Blob; type: string };
  /** Resolve with the response itself (a download) instead of its JSON. */
  response?: boolean;
}

export async function req<T>(method: string, url: string, body?: unknown, opts: ReqOptions = {}): Promise<T> {
  const headers: Record<string, string> = { 'X-Requested-With': 'fetch' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts.raw) headers['Content-Type'] = opts.raw.type;
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers,
      body: opts.raw ? opts.raw.body : body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(opts.timeout ?? TIMEOUT_MS),
    });
  } catch {
    hooks.reachable(false);
    throw new NetworkError();
  }
  if (GATEWAY.includes(res.status)) {
    hooks.reachable(false);
    throw new NetworkError();
  }
  hooks.reachable(true);
  // Session expired or signed out elsewhere: the app shows the login screen
  // in place, and the current page comes back once signed in.
  if (res.status === 401 && !isCredentialURL(url)) hooks.unauthorized();
  if (!res.ok) {
    let msg = res.statusText;
    let code = '';
    let data: unknown = null;
    try {
      const j = await res.json();
      data = j;
      msg = j.error ?? msg;
      code = typeof j.status === 'string' ? j.status : '';
    } catch {}
    throw new ApiError(msg, res.status, code, data);
  }
  if (opts.response) return res as T;
  if (res.status === 204) return undefined as T;
  return res.json();
}

async function uploadFiles(id: number, files: { name: string; data: Blob }[], signal?: AbortSignal) {
  const form = new FormData();
  for (const f of files) form.append('file', f.data, f.name);
  let res: Response;
  try {
    res = await fetch(`/api/files/imports/${id}/files`, {
      method: 'POST',
      headers: { 'X-Requested-With': 'fetch' },
      body: form,
      signal: signal ?? AbortSignal.timeout(SLOW_MS),
    });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    hooks.reachable(false);
    throw new NetworkError();
  }
  if (GATEWAY.includes(res.status)) {
    hooks.reachable(false);
    throw new NetworkError();
  }
  hooks.reachable(true);
  if (res.status === 401) hooks.unauthorized();
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(j.error ?? res.statusText, res.status, '');
  return j as { results: FileResult[]; import: FileImport };
}

/** What a draft save or new draft sends (fields left out stay as they are). */
export interface DraftInput {
  /** The revision the edits started from: a save based on an older one is turned away (409, with the draft as it is). */
  base_rev?: number;
  /** Keep what this replaces in the history (a merge had to choose). */
  keep_other?: boolean;
  title?: string;
  artist?: string;
  key?: string;
  capo?: number;
  bpm?: number | null;
  time_signature?: string;
  feel?: Feel;
  stage?: Stage;
  structure?: DraftStructure;
  /** How long the song plays (seconds, from the editor's tempo map); 0 clears it. */
  duration_sec?: number;
}

export interface IdeaInput {
  kind?: Idea['kind'];
  title?: string;
  body?: string;
  key?: string;
}

/** A recording for a draft (and section) or an idea, sent as a form. */
async function uploadClip(
  data: Blob,
  to: { song_id?: number; idea_id?: number; section_id?: string; name?: string; duration_ms?: number; recorded_at?: string; sent_at?: string },
  signal?: AbortSignal,
): Promise<Clip> {
  const form = new FormData();
  for (const [k, v] of Object.entries(to)) if (v !== undefined && v !== '') form.append(k, String(v));
  const ext = /ogg/.test(data.type) ? 'ogg' : /mp4|aac|m4a/.test(data.type) ? 'm4a' : /wav/.test(data.type) ? 'wav' : /mpeg|mp3/.test(data.type) ? 'mp3' : 'webm';
  form.append('file', data, `recording.${ext}`);
  let res: Response;
  try {
    res = await fetch('/api/clips', { method: 'POST', headers: { 'X-Requested-With': 'fetch' }, body: form, signal: signal ?? AbortSignal.timeout(SLOW_MS) });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    hooks.reachable(false);
    throw new NetworkError();
  }
  if (GATEWAY.includes(res.status)) {
    hooks.reachable(false);
    throw new NetworkError();
  }
  hooks.reachable(true);
  if (res.status === 401) hooks.unauthorized();
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(j.error ?? res.statusText, res.status, '');
  return j as Clip;
}

/** The songwriter's notebook (Write): drafts, ideas and recordings. */
export const write = {
  notebook: () => req<Notebook>('GET', '/api/drafts'),
  createDraft: (p: DraftInput) => req<Draft>('POST', '/api/drafts', p),
  getDraft: (id: number) => req<Draft>('GET', `/api/drafts/${id}`),
  saveDraft: (id: number, p: DraftInput) => req<SaveResult>('PUT', `/api/drafts/${id}`, p),
  revisions: (id: number) => req<DraftRevision[]>('GET', `/api/drafts/${id}/revisions`),
  /** `rev` is an entry's id, here and below. */
  revision: (id: number, rev: number) => req<RevisionDetail>('GET', `/api/drafts/${id}/revisions/${rev}`),
  nameVersion: (id: number, name: string) => req<DraftRevision[]>('POST', `/api/drafts/${id}/revisions`, { name }),
  renameVersion: (id: number, rev: number, name: string) => req<DraftRevision[]>('PATCH', `/api/drafts/${id}/revisions/${rev}`, { name }),
  restore: (id: number, rev: number) => req<Draft>('POST', `/api/drafts/${id}/revisions/${rev}/restore`),
  /** Promote to a song (draft false), or take it back into the notebook (true). */
  promote: (id: number, draft = false) => req<Draft>('POST', `/api/drafts/${id}/promote`, { draft }),
  ideas: () => req<Idea[]>('GET', '/api/ideas'),
  createIdea: (p: IdeaInput) => req<Idea>('POST', '/api/ideas', p),
  patchIdea: (id: number, p: IdeaInput) => req<Idea>('PATCH', `/api/ideas/${id}`, p),
  deleteIdea: (id: number) => req<void>('DELETE', `/api/ideas/${id}`),
  /** Moves an idea (and its recordings) into a draft's section; the idea goes. */
  useIdea: (id: number, songId: number, sectionId = '') => req<void>('POST', `/api/ideas/${id}/use`, { song_id: songId, section_id: sectionId }),
  uploadClip,
  patchClip: (id: number, p: { name?: string; section_id?: string }) => req<Clip>('PATCH', `/api/clips/${id}`, p),
  deleteClip: (id: number) => req<void>('DELETE', `/api/clips/${id}`),
  clipUsage: () => req<ClipUsage>('GET', '/api/clips/usage'),
};

// Backups and restores can take a while on a big library.
const SLOW_MS = 5 * 60 * 1000;

export const api = {
  setup: (p: { username: string; password: string; display_name?: string }) => req<User>('POST', '/api/auth/setup', p),
  login: (p: { username: string; password: string }) => req<User>('POST', '/api/auth/login', p),
  signup: (p: { username: string; password: string; display_name?: string }) => req<User>('POST', '/api/auth/signup', p),
  logout: () => req<void>('POST', '/api/auth/logout'),
  changePassword: (current: string, next: string) => req<void>('POST', '/api/auth/password', { current, new: next }),
  updateMe: (display_name: string) => req<User>('PATCH', '/api/auth/me', { display_name }),

  listUsers: () => req<User[]>('GET', '/api/users'),
  createUser: (p: { username: string; password: string; display_name?: string; is_admin?: boolean }) =>
    req<User>('POST', '/api/users', p),
  updateUser: (id: number, p: { is_admin?: boolean; password?: string }) => req<User>('PATCH', `/api/users/${id}`, p),
  deleteUser: (id: number) => req<void>('DELETE', `/api/users/${id}`),

  listSongs: (params: { q?: string; type?: string; favorite?: boolean; sort?: string; scope?: 'mine' | 'shared' | 'groups' | 'friends' | 'all' } = {}) => {
    const qs = new URLSearchParams();
    if (params.scope) qs.set('scope', params.scope);
    if (params.q) qs.set('q', params.q);
    if (params.type) qs.set('type', params.type);
    if (params.favorite) qs.set('favorite', '1');
    if (params.sort) qs.set('sort', params.sort);
    return req<Song[]>('GET', '/api/songs?' + qs);
  },
  /** The few songs last opened (the setlist picker). */
  recentSongs: (limit: number) => req<Song[]>('GET', `/api/songs?sort=opened&limit=${limit}`),
  /** A page of the library: by cursor (after a page) or offset (a jump). */
  library: (q: LibraryQuery, page: { cursor?: string; offset?: number; limit?: number }) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== '' && v !== false) qs.set(k, v === true ? '1' : String(v));
    if (page.cursor) qs.set('cursor', page.cursor);
    else if (page.offset) qs.set('offset', String(page.offset));
    if (page.limit) qs.set('limit', String(page.limit));
    return req<LibraryPage>('GET', '/api/library?' + qs);
  },
  libraryFacets: () => req<LibraryFacets>('GET', '/api/library/facets'),
  librarySync: (p: { epoch: string; since: number; sig: string; after?: number; full?: boolean; vis?: boolean }) => {
    const qs = new URLSearchParams({ epoch: p.epoch, since: String(p.since), sig: p.sig });
    if (p.after) qs.set('after', String(p.after));
    if (p.full) qs.set('full', '1');
    if (p.vis) qs.set('vis', '1');
    return req<LibrarySyncPage>('GET', '/api/library/sync?' + qs, undefined, { timeout: 60_000 });
  },
  getSong: (id: number, open = false) => req<Song>('GET', `/api/songs/${id}${open ? '?open=1' : ''}`),
  /** Every version of a song the viewer can see (chords, tab, bass…), the song itself included. */
  songVersions: (id: number) => req<Song[]>('GET', `/api/songs/${id}/versions`),
  importSong: (p: ImportPayload) => req<{ id: number; updated: boolean }>('POST', '/api/songs', p),
  /** A hand-written song (may be blank). */
  createSong: (
    p: Pick<Song, 'title' | 'artist' | 'type' | 'key' | 'capo' | 'tuning' | 'tuning_name' | 'difficulty' | 'content'> &
      Partial<Pick<Song, 'bpm' | 'bpm_source' | 'time_signature' | 'duration_sec' | 'patterns'>>,
  ) =>
    req<Song>('POST', '/api/songs/new', p),
  patchSong: (id: number, p: SongPatch) => req<Song>('PATCH', `/api/songs/${id}`, p),
  deleteSong: (id: number) => req<void>('DELETE', `/api/songs/${id}`),

  listSetlists: () => req<Setlist[]>('GET', '/api/setlists'),
  getSetlist: (id: number) => req<Setlist>('GET', `/api/setlists/${id}`),
  createSetlist: (name: string, gig: SetlistGig = {}) => req<{ id: number }>('POST', '/api/setlists', { name, ...gig }),
  updateSetlist: (id: number, p: { name?: string; song_ids?: number[]; entries?: EntryInput[]; target_sec?: number | null } & SetlistGig) =>
    req<Setlist>('PATCH', `/api/setlists/${id}`, p),

  /** Everything the home screen shows, in one go. */
  home: () => req<HomeData>('GET', '/api/home'),
  /** I've looked at the band's news. */
  bandSeen: (id: number) => req<void>('POST', `/api/groups/${id}/seen`),
  deleteSetlist: (id: number) => req<void>('DELETE', `/api/setlists/${id}`),

  /** Search everything the signed-in person can see (see lib/search.ts). */
  search: (q: string, opts: { limit?: number; scope?: string; artistId?: number } = {}) => {
    const qs = new URLSearchParams({ q });
    if (opts.limit) qs.set('limit', String(opts.limit));
    if (opts.scope) qs.set('scope', opts.scope);
    if (opts.artistId) qs.set('artist_id', String(opts.artistId));
    return req<SearchResult>('GET', '/api/search?' + qs, undefined, { timeout: 15_000 });
  },

  listArtists: () => req<Artist[]>('GET', '/api/artists'),
  /** An artist's page; `limit` pages its songs (groups_total says how many), `q` filters their titles. */
  getArtist: (id: number, page: { limit?: number; offset?: number; q?: string } = {}) => {
    const qs = new URLSearchParams();
    if (page.limit) qs.set('limit', String(page.limit));
    if (page.offset) qs.set('offset', String(page.offset));
    if (page.q) qs.set('q', page.q);
    const s = qs.toString();
    return req<ArtistDetail>('GET', `/api/artists/${id}${s ? '?' + s : ''}`);
  },
  /** Admins: look the artist up on MusicBrainz/Wikipedia again now. */
  refreshArtist: (id: number) => req<void>('POST', `/api/artists/${id}/refresh`),
  dismissFailures: (id: number) => req<void>('DELETE', `/api/artists/${id}/failures`),
  /** Which of these UG tabs I already have. */
  knownImports: (ugIds: number[]) => req<{ known: number[] }>('POST', '/api/import/known', { ug_ids: ugIds }).then((r) => r.known),
  importBatch: (b: BatchBody) => req<{ artist_id: number | null; results: BatchItemResult[] }>('POST', '/api/import/batch', b),

  backupStatus: () => req<BackupStatus>('GET', '/api/backups'),
  runBackup: () => req<BackupInfo>('POST', '/api/backups', undefined, { timeout: SLOW_MS }),
  verifyBackup: (name: string) => req<BackupInfo>('POST', `/api/backups/${encodeURIComponent(name)}/verify`, undefined, { timeout: SLOW_MS }),
  deleteBackup: (name: string) => req<void>('DELETE', `/api/backups/${encodeURIComponent(name)}`),
  restoreBackup: (name: string) =>
    req<RestoreResult>('POST', `/api/backups/${encodeURIComponent(name)}/restore`, { confirm: name }, { timeout: SLOW_MS }),
  /** The signed-in person's library as a zip. */
  exportLibrary: async () => {
    const res = await req<Response>('GET', '/api/library/export', undefined, { timeout: SLOW_MS, response: true });
    return { blob: await res.blob(), name: dispositionName(res.headers.get('Content-Disposition'), 'tabernacle-library.zip') };
  },
  importLibrary: (file: Blob) =>
    req<LibraryImportResult>('POST', '/api/library/import', undefined, { timeout: SLOW_MS, raw: { body: file, type: 'application/zip' } }),

  listFileImports: () => req<FileImport[]>('GET', '/api/files/imports'),
  startFileImport: (label: string) => req<FileImport>('POST', '/api/files/imports', { label }),
  fileImport: (id: number) => req<FileImport>('GET', `/api/files/imports/${id}`),
  finishFileImport: (id: number) => req<FileImport>('POST', `/api/files/imports/${id}/finish`),
  /** Sends files (with their folders in the names) into an import. */
  uploadFiles: (id: number, files: { name: string; data: Blob }[], signal?: AbortSignal) => uploadFiles(id, files, signal),

  copySong: (id: number) => req<{ id: number; existed: boolean }>('POST', `/api/songs/${id}/copy`),
  people: (q: string) => req<Person[]>('GET', '/api/people?q=' + encodeURIComponent(q)),
  sharing: (kind: ShareKind, id: number) => req<SharingInfo>('GET', `/api/${kind}s/${id}/sharing`),
  share: (kind: ShareKind, id: number, user: number, permission: SharePermission) =>
    req<SharingInfo>('PUT', `/api/${kind}s/${id}/shares/${user}`, { permission }),
  unshare: (kind: ShareKind, id: number, user: number) => req<void>('DELETE', `/api/${kind}s/${id}/shares/${user}`),
  createLink: (kind: ShareKind, id: number) => req<PublicLink>('POST', `/api/${kind}s/${id}/link`),
  deleteLink: (kind: ShareKind, id: number) => req<void>('DELETE', `/api/${kind}s/${id}/link`),
  shareGroup: (kind: ShareKind, id: number, group: number, permission: SharePermission) =>
    req<SharingInfo>('PUT', `/api/${kind}s/${id}/groups/${group}`, { permission }),
  unshareGroup: (kind: ShareKind, id: number, group: number) => req<void>('DELETE', `/api/${kind}s/${id}/groups/${group}`),

  // Bands (groups)
  listGroups: () => req<Group[]>('GET', '/api/groups'),
  createGroup: (p: GroupInput) => req<GroupDetail>('POST', '/api/groups', p),
  getGroup: (id: number) => req<GroupDetail>('GET', `/api/groups/${id}`),
  /** Songs being written with the band, those with news first. */
  bandIdeas: (id: number) => req<BandIdea[]>('GET', `/api/groups/${id}/ideas`),
  updateGroup: (id: number, p: GroupInput) => req<GroupDetail>('PATCH', `/api/groups/${id}`, p),
  deleteGroup: (id: number) => req<void>('DELETE', `/api/groups/${id}`),
  groupLibrary: (id: number) => req<GroupLibrary>('GET', `/api/groups/${id}/songs`),
  addGroupMember: (id: number, user: number) => req<GroupDetail>('PUT', `/api/groups/${id}/members/${user}`),
  setGroupRole: (id: number, user: number, role: 'admin' | 'member') =>
    req<GroupDetail>('PATCH', `/api/groups/${id}/members/${user}`, { role }),
  removeGroupMember: (id: number, user: number) => req<void>('DELETE', `/api/groups/${id}/members/${user}`),
  transferGroup: (id: number, user: number) => req<GroupDetail>('POST', `/api/groups/${id}/transfer`, { user_id: user }),
  setShareLibrary: (id: number, on: boolean) => req<GroupDetail>('PATCH', `/api/groups/${id}/me`, { share_library: on }),
  createGroupInvite: (id: number, expiresInHours = 0) =>
    req<GroupInvite>('POST', `/api/groups/${id}/invites`, { expires_in_hours: expiresInHours }),
  deleteGroupInvite: (id: number, token: string) => req<void>('DELETE', `/api/groups/${id}/invites/${encodeURIComponent(token)}`),
  inviteInfo: (token: string) => req<InvitePreview>('GET', `/api/group-invites/${encodeURIComponent(token)}`),
  joinGroup: (token: string) => req<{ id: number }>('POST', `/api/group-invites/${encodeURIComponent(token)}`),

  // Friends
  friends: () => req<FriendsOverview>('GET', '/api/friends'),
  /** Ask to be friends (or accept their request). */
  befriend: (user: number) => req<{ status: FriendStatus }>('PUT', `/api/friends/${user}`),
  /** Unfriend, decline, or cancel my request. */
  unfriend: (user: number) => req<void>('DELETE', `/api/friends/${user}`),
  hidePerson: (user: number, hide: boolean) => req<void>(hide ? 'PUT' : 'DELETE', `/api/friends/${user}/hide`),
  socialPrefs: () => req<SocialPrefs>('GET', '/api/social/prefs'),
  patchSocialPrefs: (p: Partial<SocialPrefs>) => req<SocialPrefs>('PATCH', '/api/social/prefs', p),
  socialCounts: () => req<SocialCounts>('GET', '/api/social/counts'),
  profile: (username: string) => req<Profile>('GET', `/api/profile/${encodeURIComponent(username)}`),
  feed: (before = '', limit = 20) => req<FeedPage>('GET', `/api/feed?limit=${limit}${before ? '&before=' + encodeURIComponent(before) : ''}`),
  feedSeen: () => req<void>('POST', '/api/feed/seen'),
  /** React to a card (on its newest item); taking it back clears it from every item of the card. */
  react: (card: Pick<FeedCard, 'id' | 'ids'>, emoji: ReactionEmoji, on: boolean) =>
    req<void>(on ? 'PUT' : 'DELETE', `/api/feed/${card.id}/reactions/${emoji}${on ? '' : '?ids=' + card.ids.join(',')}`),
  recommendations: () => req<Recommendations>('GET', '/api/recommendations'),
  /** "Not interested": a song (its key) or an artist ("artist:" + key). */
  dismissRec: (key: string, artistKey = '', undo = false) =>
    req<void>(undo ? 'DELETE' : 'POST', '/api/recommendations/dismiss', { key, artist_key: artistKey }),

  // Admin dashboard
  adminStats: () => req<Stats>('GET', '/api/admin/stats'),
  adminUsers: () => req<AdminUser[]>('GET', '/api/admin/users'),
  adminEvents: (limit = 200) => req<AdminEvent[]>('GET', `/api/admin/events?limit=${limit}`),
  adminSettings: () => req<SettingsResponse>('GET', '/api/admin/settings'),
  /** null resets a setting to the environment's or the default. */
  patchSettings: (p: { allow_signup?: boolean | null; members_can_invite?: boolean | null }) =>
    req<SettingsResponse>('PATCH', '/api/admin/settings', p),

  // Account invite links
  listInvites: () => req<Invite[]>('GET', '/api/invites'),
  createInvite: (p: InviteInput) => req<Invite>('POST', '/api/invites', p),
  revokeInvite: (id: number) => req<Invite>('POST', `/api/invites/${id}/revoke`),
  deleteInvite: (id: number) => req<void>('DELETE', `/api/invites/${id}`),
  inviteLanding: (token: string) => req<InviteLanding>('GET', `/api/invite/${encodeURIComponent(token)}`),
  inviteSignup: (token: string, p: { username: string; password: string; display_name?: string }) =>
    req<{ user: User; band_id: number | null }>('POST', `/api/invite/${encodeURIComponent(token)}/signup`, p),
  inviteJoin: (token: string) => req<{ band_id: number }>('POST', `/api/invite/${encodeURIComponent(token)}/join`),
};

// ---- Play-along (Navidrome) ----

export interface TrackInfo {
  id: string;
  title: string;
  artist: string;
  album: string;
  /** Seconds. */
  duration: number;
  cover_id: string;
}

export interface TrackSectionMark {
  line: number;
  label: string;
  t: number;
}

export interface TrackState {
  enabled: boolean;
  /** matched; none (no recording: see chosen_by); unavailable (the music server couldn't be reached). */
  status: 'matched' | 'none' | 'unavailable';
  track: TrackInfo | null;
  chosen_by: '' | 'auto' | 'user';
  score: number;
  has_candidates: boolean;
  sections: TrackSectionMark[];
  /** May change the recording and the section map (song editors). */
  can_edit: boolean;
}

export interface TrackCandidate extends TrackInfo {
  year?: number;
  score: number;
}

export interface TrackLyrics {
  synced: boolean;
  lang?: string;
  /** t in milliseconds. */
  lines: { t: number; text: string }[];
}

// ---- Play-along (YouTube fallback) ----

export interface VideoInfo {
  /** The 11-character YouTube id. */
  id: string;
  title: string;
  channel: string;
  /** Seconds (0 = not known until it plays). */
  duration: number;
  /** Where it starts (a link's t=), seconds. */
  start: number;
}

export interface VideoState {
  /** The server can search YouTube (an API key is set). */
  search: boolean;
  /** matched; none (searched, nothing / an editor said none); unsearched. */
  status: 'matched' | 'none' | 'unsearched';
  /** What this person plays: their own pick, else the song's. */
  video: VideoInfo | null;
  /** The song's own video (everyone's). */
  song_video: VideoInfo | null;
  chosen_by: '' | 'auto' | 'user';
  /** Why it was chosen ("Official audio · Length matches"). */
  reason: string;
  /** video is this person's own pick. */
  personal: boolean;
  sections: TrackSectionMark[];
  source_pref: '' | 'navidrome' | 'youtube';
  default_source: '' | 'navidrome' | 'youtube';
  can_edit: boolean;
  /** youtube.com's search page for this song. */
  search_url: string;
}

export interface VideoCandidate {
  id: string;
  title: string;
  channel: string;
  duration: number;
  score: number;
  reasons: string[];
}

export interface VideoChoice {
  url?: string;
  video_id?: string;
  start?: number;
  /** song: everyone's (editors only); me: just mine. */
  for: 'song' | 'me';
}

export const media = {
  video: (songId: number) => req<VideoState>('GET', `/api/songs/${songId}/video`),
  findVideo: (songId: number) => req<VideoState>('POST', `/api/songs/${songId}/video/find`, undefined, { timeout: 20000 }),
  videoCandidates: (songId: number, q = '') =>
    req<{ search: boolean; candidates: VideoCandidate[] }>('GET', `/api/songs/${songId}/video/candidates${q ? '?q=' + encodeURIComponent(q) : ''}`, undefined, {
      timeout: 20000,
    }),
  checkVideo: (url: string) => req<{ video: VideoInfo }>('POST', '/api/youtube/check', { url }).then((r) => r.video),
  chooseVideo: (songId: number, c: VideoChoice) => req<VideoState>('PUT', `/api/songs/${songId}/video`, c, { timeout: 20000 }),
  videoAuto: (songId: number) => req<VideoState>('PUT', `/api/songs/${songId}/video`, { auto: true, for: 'song' }),
  noVideo: (songId: number) => req<VideoState>('PUT', `/api/songs/${songId}/video`, { none: true, for: 'song' }),
  clearMyVideo: (songId: number) => req<VideoState>('DELETE', `/api/songs/${songId}/video/me`),
  videoSource: (songId: number, source: '' | 'navidrome' | 'youtube') => req<VideoState>('PUT', `/api/songs/${songId}/video/source`, { source }),
  saveVideoSections: (songId: number, sections: TrackSectionMark[]) => req<VideoState>('PUT', `/api/songs/${songId}/video/sections`, { sections }),
  track: (songId: number) => req<TrackState>('GET', `/api/songs/${songId}/track`, undefined, { timeout: 20000 }),
  candidates: (songId: number, q = '') =>
    req<{ candidates: TrackCandidate[] }>('GET', `/api/songs/${songId}/track/candidates${q ? '?q=' + encodeURIComponent(q) : ''}`, undefined, {
      timeout: 20000,
    }).then((r) => r.candidates),
  choose: (songId: number, trackId: string) => req<TrackState>('PUT', `/api/songs/${songId}/track`, { track_id: trackId }),
  automatic: (songId: number) => req<TrackState>('PUT', `/api/songs/${songId}/track`, { auto: true }, { timeout: 20000 }),
  noRecording: (songId: number) => req<TrackState>('DELETE', `/api/songs/${songId}/track`),
  saveSections: (songId: number, sections: TrackSectionMark[]) => req<TrackState>('PUT', `/api/songs/${songId}/track/sections`, { sections }),
  lyrics: (trackId: string) => req<TrackLyrics>('GET', `/api/media/lyrics/${encodeURIComponent(trackId)}`),
  streamUrl: (trackId: string) => `/api/media/stream/${encodeURIComponent(trackId)}`,
  coverUrl: (coverId: string, size = 160) => `/api/media/cover/${encodeURIComponent(coverId)}?size=${size}`,
};

/** Public share links work signed out, so they don't go through req(). */
export async function fetchPublic<T>(path: string): Promise<T> {
  const res = await fetch('/api/public/' + path);
  if (!res.ok) throw new Error(res.status === 404 ? 'This link has been turned off or never existed.' : res.statusText);
  return res.json();
}

/** Display name, falling back to the username. */
export const personName = (p: Person) => p.display_name || p.username;
