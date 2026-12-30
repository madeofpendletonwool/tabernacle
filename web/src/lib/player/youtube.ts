// YouTube fallback for the practice player: the pure parts (links, which
// source plays, loop timing while polling an iframe). No DOM, so they're
// tested on their own. The IFrame API itself is in ytengine.ts.

import { loopReady, MIN_RATE, MAX_RATE, type Loop } from './practice';

export type PlaySource = 'navidrome' | 'youtube';

// ---- Links ----

const ID_RE = /^[A-Za-z0-9_-]{11}$/;
export const validVideoId = (s: string) => ID_RE.test(s);

/** Longest start offset accepted from a link (seconds). */
export const MAX_START = 6 * 3600;

/** "90", "90s", "1m30s", "1h2m3s" → seconds (0 for anything else). */
export function parseYtTime(t: string | null | undefined): number {
  const s = (t ?? '').trim().toLowerCase();
  if (!s) return 0;
  const m = /^(?:(\d{1,3})h)?(?:(\d{1,4})m)?(?:(\d{1,6})s?)?$/.exec(s);
  if (!m) return 0;
  const sec = Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
  return sec <= MAX_START ? sec : 0;
}

/**
 * A pasted YouTube link (watch, youtu.be, music, m., shorts, embed, live,
 * youtube-nocookie) or a bare 11-character id → the video id and the start
 * offset (t= / start=). null for anything else. Mirrors parseYouTubeURL in
 * youtube.go, which checks again.
 */
export function parseYouTubeUrl(raw: string): { id: string; start: number } | null {
  let s = (raw ?? '').trim();
  if (!s || s.length > 2048) return null;
  if (validVideoId(s)) return { id: s, start: 0 };
  if (!s.includes('://')) s = s.startsWith('//') ? 'https:' + s : 'https://' + s;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password) return null;
  if (u.port && u.port !== '443' && u.port !== '80') return null;
  let host = u.hostname.toLowerCase();
  for (const pre of ['www.', 'm.', 'music.']) if (host.startsWith(pre)) host = host.slice(pre.length);
  const segs = u.pathname.replace(/^\/+|\/+$/g, '').split('/');
  let id = '';
  if (host === 'youtu.be') id = segs[0] ?? '';
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    if (segs.length === 1 && (segs[0] === 'watch' || segs[0] === 'watch_videos')) id = u.searchParams.get('v') ?? '';
    else if (segs.length >= 2 && ['shorts', 'embed', 'live', 'v', 'e'].includes(segs[0])) id = segs[1];
    else return null;
  } else return null;
  if (!validVideoId(id)) return null;
  let t = u.searchParams.get('t') || u.searchParams.get('start') || '';
  if (!t && u.hash) t = new URLSearchParams(u.hash.slice(1)).get('t') ?? '';
  return { id, start: parseYtTime(t) };
}

/** YouTube's own search page for a song (opened in a new tab). */
export function ytSearchUrl(title: string, artist: string): string {
  const q = [artist, title].map((x) => (x ?? '').trim()).filter(Boolean).join(' ');
  return 'https://www.youtube.com/results?search_query=' + encodeURIComponent(q).replace(/%20/g, '+');
}

export const ytWatchUrl = (id: string, start = 0) => `https://www.youtube.com/watch?v=${id}${start > 0 ? `&t=${Math.floor(start)}s` : ''}`;

/** A thumbnail (only shown once someone opens a YouTube list or plays). */
export const ytThumb = (id: string, size: 'mq' | 'hq' = 'mq') => `https://i.ytimg.com/vi/${id}/${size}default.jpg`;

// ---- Which source plays ----

export interface SourceInputs {
  /** Navidrome has a recording for this song. */
  navidrome: boolean;
  /** There's a YouTube video to play (the song's or this person's own). */
  youtube: boolean;
  /** This person's preference ('' = none). */
  pref: '' | PlaySource;
  /** The song's default (server-side precedence: manual > Navidrome > automatic video). */
  def: '' | PlaySource;
}

/**
 * The source to play: this person's preference when it has something,
 * else the song's default when that has something, else whichever has
 * something; null when neither does.
 */
export function pickSource(s: SourceInputs): PlaySource | null {
  const has = (x: '' | PlaySource) => (x === 'navidrome' ? s.navidrome : x === 'youtube' ? s.youtube : false);
  if (s.pref && has(s.pref)) return s.pref;
  if (s.def && has(s.def)) return s.def;
  if (s.navidrome) return 'navidrome';
  if (s.youtube) return 'youtube';
  return null;
}

// ---- Playback through an iframe ----

/** How often the iframe's time is read while it plays (ms). */
export const POLL_MS = 100;

/** YouTube's speeds: 0.25–2, but the practice player keeps to its own range. */
export const YT_MIN_RATE = 0.25;
export const YT_MAX_RATE = 2;
export function ytRate(r: number): number {
  if (!Number.isFinite(r)) return 1;
  return Math.round(Math.min(Math.min(MAX_RATE, YT_MAX_RATE), Math.max(Math.max(MIN_RATE, YT_MIN_RATE), r)) * 100) / 100;
}

/**
 * Polling only sees the time every POLL_MS, so the loop wraps a little
 * early rather than late: when the next poll would land past B (at the
 * current speed), go back to A now. Never before the loop has played at
 * least half of itself, so a short loop still plays.
 */
export function wrapDue(loop: Loop, t: number, rate = 1, pollMs = POLL_MS): boolean {
  if (!loop.on || !loopReady(loop)) return false;
  const ahead = (pollMs / 1000) * (rate > 0 ? rate : 1) * 0.5;
  const len = loop.b - loop.a;
  return t >= loop.b - Math.min(ahead, len / 2);
}

/**
 * The time to show between polls: the last reading plus the time since
 * (at the playback rate), never past the end. Keeps the scrub bar and
 * auto-scroll smooth while the iframe is only asked ten times a second.
 */
export function extrapolate(lastT: number, lastAt: number, now: number, rate: number, playing: boolean, duration: number): number {
  if (!playing) return lastT;
  const t = lastT + (Math.max(0, now - lastAt) / 1000) * (rate > 0 ? rate : 1);
  // Never run far ahead of a stalled reading.
  const capped = Math.min(t, lastT + 0.5 * (rate > 0 ? rate : 1));
  return duration > 0 ? Math.min(duration, capped) : capped;
}

/** IFrame API player states. */
export const YT_STATE = { unstarted: -1, ended: 0, playing: 1, paused: 2, buffering: 3, cued: 5 } as const;

/** An IFrame API error code as words. */
export function ytErrorText(code: number): string {
  switch (code) {
    case 2:
      return "That video link isn't valid";
    case 5:
      return "This browser can't play that video";
    case 100:
      return 'That video was removed or made private';
    case 101:
    case 150:
    case 153:
      return "That video can't be played outside YouTube";
    default:
      return "Couldn't play the video";
  }
}

/** "4:13" from seconds, for lists (empty when unknown). */
export const fmtDur = (sec: number) => (sec > 0 ? `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}` : '');
