// Stage-mode preferences and helpers (no DOM layout here).

export interface StagePrefs {
  /** fit: largest text that shows the whole song on one screen (falls back to pages). */
  layout: 'fit' | 'paged';
  columns: 'auto' | 1 | 2 | 3;
  /** Text size for paged mode, in px. */
  font: number;
}

const DEFAULTS: StagePrefs = { layout: 'fit', columns: 'auto', font: 26 };
const KEY = 'sg.stage';

export function loadStagePrefs(): StagePrefs {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveStagePrefs(p: StagePrefs) {
  localStorage.setItem(KEY, JSON.stringify(p));
}

/** Set (or with null, remove) one query parameter on a same-origin href. */
export function withParam(href: string, key: string, value: string | null): string {
  const u = new URL(href, location.origin);
  if (value === null) u.searchParams.delete(key);
  else u.searchParams.set(key, value);
  return u.pathname + u.search;
}

export type PedalAction = 'next' | 'prev' | null;

/**
 * Page turners (AirTurn, PageFlip, Donner…) send one of these pairs depending
 * on their mode: PageDown/PageUp, ArrowRight/Left, ArrowDown/Up, Space/Enter.
 */
export function pedalAction(e: Pick<KeyboardEvent, 'key' | 'shiftKey'>): PedalAction {
  switch (e.key) {
    case 'PageDown':
    case 'ArrowRight':
    case 'ArrowDown':
    case 'Enter':
      return 'next';
    case ' ':
    case 'Spacebar':
      return e.shiftKey ? 'prev' : 'next';
    case 'PageUp':
    case 'ArrowLeft':
    case 'ArrowUp':
    case 'Backspace':
      return 'prev';
  }
  return null;
}

/** Stage-mode fullscreen survives moving to the next song in a setlist. */
export const stageSession = { navigating: false };
