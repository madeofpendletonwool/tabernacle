// Band mode: pure helpers (no DOM, no network), shared by the store and tests.

export interface BandCue {
  id: number;
  kind: 'countin' | 'next';
  at: number;
  /** Count-in tempo: the leader's song's BPM (the server falls back to 80). */
  bpm?: number;
}

export const DEFAULT_COUNT_IN_BPM = 80;

/** Milliseconds per count-in beat. */
export function countInBeatMs(cue: Pick<BandCue, 'bpm'> | null | undefined): number {
  const bpm = cue?.bpm && cue.bpm >= 30 && cue.bpm <= 300 ? cue.bpm : DEFAULT_COUNT_IN_BPM;
  return 60000 / bpm;
}

/** How long a cue stays up: four beats and a moment for a count-in. */
export function cueShowMs(cue: BandCue): number {
  return cue.kind === 'countin' ? 4 * countInBeatMs(cue) + 400 : 4500;
}

export interface BandState {
  /** Index in the setlist; -1 = the leader isn't on a song yet. */
  pos: number;
  song_id: number;
  page: number;
  pages: number;
  /** 0..1 of the reading view's scroll range. */
  scroll: number;
  stage: boolean;
  transpose: number;
  cue?: BandCue | null;
  seq: number;
}

export interface BandMember {
  id: string;
  name: string;
  guest: boolean;
  leader: boolean;
  connected: boolean;
  following: boolean;
  pos: number;
  song_id: number;
}

export interface BandView {
  id: string;
  code: string;
  setlist_id: number;
  setlist_name: string;
  leader: string;
  leader_name: string;
  allow_guests: boolean;
  state: BandState;
  members: BandMember[];
  /** Bands (groups) invited to join. */
  groups?: number[];
}

/** A live session one of my bands is invited to. */
export interface LiveInvite {
  session_id: string;
  setlist_id: number;
  setlist_name: string;
  leader_name: string;
  group: { id: number; name: string; emoji: string; color: string };
  connected: number;
}

/** Live invites not dismissed (dismissals are per session id). */
export function visibleInvites(live: LiveInvite[], dismissed: ReadonlySet<string>, inSessionId: string | null): LiveInvite[] {
  return live.filter((l) => !dismissed.has(l.session_id) && l.session_id !== inSessionId);
}

/** Where this device is: a song of the session's setlist, or nowhere in it. */
export interface Here {
  pos: number;
  songId: number;
}

/**
 * The leader's page on this screen. Screens differ (size, font, instrument,
 * diagrams), so page counts differ: the same count means the same page,
 * otherwise the same fraction of the way through.
 */
export function mapPage(leaderPage: number, leaderPages: number, myPages: number): number {
  if (myPages <= 1) return 0;
  if (leaderPages === myPages) return clamp(leaderPage, 0, myPages - 1);
  if (leaderPages <= 1) return 0;
  // The last page stays the last page: that's where "Next song" lives.
  if (leaderPage >= leaderPages - 1) return myPages - 1;
  return clamp(Math.round((leaderPage / (leaderPages - 1)) * (myPages - 1)), 0, myPages - 1);
}

/** Reconnect delay: exponential with jitter, 1s → 30s. */
export function backoff(attempt: number, random = Math.random): number {
  const base = Math.min(30_000, 1000 * 2 ** Math.max(0, attempt));
  return Math.round(base * (0.75 + random() * 0.5));
}

/** Is this device on the leader's song? */
export function atLeaderSong(state: BandState | null | undefined, here: Here | null): boolean {
  return !!state && !!here && state.pos >= 0 && here.pos === state.pos && (!state.song_id || here.songId === state.song_id);
}

/**
 * Where a follower should be, as an href, or null to stay put (the leader
 * isn't on a song, or we're already there).
 */
export function followHref(
  state: BandState,
  here: Here | null,
  ctx: { kind: 'user'; setlistId: number } | { kind: 'guest'; token: string },
  stage: boolean,
): string | null {
  if (state.pos < 0 || atLeaderSong(state, here)) return null;
  const s = stage ? '&stage=1' : '';
  if (ctx.kind === 'guest') return `/s/${ctx.token}?i=${state.pos}${s}`;
  if (!state.song_id) return null;
  return `/song/${state.song_id}?setlist=${ctx.setlistId}&i=${state.pos}${s}`;
}

/**
 * A follower arrived somewhere the band didn't send them (a link, a key, the
 * back button) while the leader is on a song: they've gone browsing.
 */
export function wentBrowsing(state: BandState | null | undefined, here: Here | null, sentTo: Here | null): boolean {
  if (!state || state.pos < 0 || !here) return false;
  if (atLeaderSong(state, here)) return false;
  return !(sentTo && sentTo.pos === here.pos && sentTo.songId === here.songId);
}

/** A cue worth showing: new, and recent (not one replayed in a snapshot). */
export function freshCue(cue: BandCue | null | undefined, lastSeen: number, receivedLive: boolean): cue is BandCue {
  return !!cue && receivedLive && cue.id > lastSeen;
}

/** Scroll position as a fraction of the scrollable range, and back. */
export function scrollFraction(scrollY: number, scrollHeight: number, viewport: number): number {
  const range = scrollHeight - viewport;
  if (range <= 0) return 0;
  return Math.round(clamp(scrollY / range, 0, 1) * 1000) / 1000;
}
export function scrollTarget(fraction: number, scrollHeight: number, viewport: number): number {
  return Math.round(clamp(fraction, 0, 1) * Math.max(0, scrollHeight - viewport));
}

/** "ABC234" → "ABC 234" for reading out loud. */
export function prettyCode(code: string): string {
  return code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code;
}

/** Parse a typed code or a pasted join link; null if it can't be one. */
export function parseCode(input: string): string | null {
  const m = input.trim().match(/(?:\/join\/)?([A-Za-z0-9]{3})[\s-]?([A-Za-z0-9]{3})\/?$/);
  if (!m) return null;
  const code = (m[1] + m[2]).toUpperCase();
  return /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/.test(code) ? code : null;
}

/** Initials for an avatar: "Alex Smith" → "AS", "bob" → "B". */
export function initials(name: string): string {
  const words = name.replace(/\(guest\)/i, '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  const first = [...words[0]][0] ?? '';
  const last = words.length > 1 ? ([...words[words.length - 1]][0] ?? '') : '';
  return (first + last).toUpperCase();
}

/** A stable, soft hue per person. */
export function hue(id: string): number {
  let h = 2166136261;
  for (const c of id) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  // Golden-angle steps keep neighbours (u1, u2, u3…) far apart on the wheel.
  return Math.round(((h % 1000) * 137.508) % 360);
}

function clamp(v: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, v));
}
