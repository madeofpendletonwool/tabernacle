// The "Send to Tabernacle" bookmarklet: one bookmark for a single UG tab and
// for a whole artist (see ugbookmarklet.ts for what it does where).
//
// It opens this app in a new window rather than calling our API with fetch():
// that sidesteps mixed content (https UG page → http LAN server) and UG's
// Content-Security-Policy. A single tab travels in the URL fragment of
// /import (never sent to any server by the browser); a whole artist goes
// through postMessage to /import-batch.

import { ugBookmarklet } from './ugbookmarklet';
import { UG_TABS, UG_WWW } from './ugorigins';

/**
 * The javascript: URL for this server. The production build has already
 * minified ugBookmarklet, so its source is compact. Only characters that a
 * URL can't hold as they are get percent-encoded (encodeURI, plus "#").
 */
export function bookmarkletHref(origin: string): string {
  const code = `(${ugBookmarklet.toString()})(${JSON.stringify(origin)},${JSON.stringify({ www: UG_WWW, tabs: UG_TABS })})`;
  return 'javascript:' + encodeURI(code).replace(/#/g, '%23');
}

export interface ImportPayload {
  format: string;
  content: string;
  source_url?: string;
  ug_id?: number | null;
  title?: string;
  artist?: string;
  type?: string;
  key?: string;
  capo?: number;
  tuning?: string;
  tuning_name?: string;
  difficulty?: string;
  rating?: number | null;
  votes?: number | null;
  ug_song_id?: number | null;
  version?: number | null;
  artist_url?: string | null;
  /** An explicit tempo field from the UG page, if any. */
  bpm?: number | null;
  /** UG's raw strumming data (tab_view.strummings; parsed by the server, see strum.go). */
  strummings?: unknown;
}

/** Decode the fragment written by the bookmarklet. */
export function decodeImportHash(hash: string): ImportPayload | null {
  const h = hash.replace(/^#/, '');
  if (!h.startsWith('j.')) return null;
  try {
    const p = JSON.parse(decodeURIComponent(h.slice(2)));
    if (p && typeof p.content === 'string') return p;
  } catch (e) {}
  return null;
}

// An import that arrived while signed out waits here until sign-in finishes
// (SSO leaves the page, and the URL fragment doesn't survive the round trip).
const PENDING_KEY = 'sg.pendingImport';

export function stashPendingImport(hash: string): ImportPayload | null {
  const p = decodeImportHash(hash);
  if (p) sessionStorage.setItem(PENDING_KEY, hash);
  return p;
}

export function peekPendingImport(): ImportPayload | null {
  return decodeImportHash(sessionStorage.getItem(PENDING_KEY) ?? '');
}

export function clearPendingImport() {
  sessionStorage.removeItem(PENDING_KEY);
}
