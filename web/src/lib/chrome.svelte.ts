// The app's chrome on phones: which layout applies, the header that hides
// while reading, immersive reading (tap the sheet), and the bottom dock (the
// reader's action bar or the tab bar) that floating things sit above.

import { scrollChrome, type HideState } from './phone';

/** Phone layout: bottom tab bar for the sections, back button in the header. Portrait phones. */
export const PHONE_QUERY = '(max-width: 640px)';
/** Compact reader: the song's controls in a bottom action bar. Phones (either way up) and small tablets. */
export const COMPACT_QUERY = '(max-width: 859px), (max-height: 500px) and (pointer: coarse)';

class Chrome {
  phone = $state(false);
  compact = $state(false);
  /** Installed app (no browser back button). */
  standalone = $state(false);
  /** A page wants the header to hide on scroll down (the reader on a phone). */
  autoHide = $state(false);
  /** Hidden by scrolling down. */
  scrolledAway = $state(false);
  /** Immersive reading: header and action bar out of the way until the next tap. */
  immersive = $state(false);
  /** The song title shown in the header once its own heading has scrolled off. */
  title = $state('');
  /** The bottom dock's height (px, safe area included), 0 = none. */
  dockH = $state(0);

  get headerHidden() {
    return this.autoHide && (this.immersive || this.scrolledAway);
  }
}

export const chrome = new Chrome();

let hide: HideState = { hidden: false, y: 0, run: 0 };

/** Starts tracking the layout; called once at startup. */
export function installChrome() {
  const watch = (q: string, set: (v: boolean) => void) => {
    const m = matchMedia(q);
    set(m.matches);
    m.addEventListener('change', () => set(m.matches));
  };
  const root = document.documentElement;
  watch(PHONE_QUERY, (v) => {
    chrome.phone = v;
    root.classList.toggle('phone', v);
  });
  watch(COMPACT_QUERY, (v) => {
    chrome.compact = v;
    root.classList.toggle('compact', v);
  });
  watch('(display-mode: standalone), (display-mode: fullscreen)', (v) => {
    chrome.standalone = v || (navigator as Navigator & { standalone?: boolean }).standalone === true;
    root.classList.toggle('standalone', chrome.standalone);
  });
  addEventListener('scroll', onScroll, { passive: true });
}

function onScroll() {
  const y = Math.max(0, scrollY);
  if (!chrome.autoHide) {
    hide = { hidden: false, y, run: 0 };
    return;
  }
  // The page can't scroll any further: rubber-banding at the bottom on iOS mustn't bring the header back.
  const max = document.documentElement.scrollHeight - innerHeight;
  if (y > max - 2 && y < hide.y) return;
  hide = scrollChrome(hide, y);
  if (chrome.scrolledAway !== hide.hidden) chrome.scrolledAway = hide.hidden;
}

/** A page that wants the hiding header (the reader). Returns the cleanup. */
export function useAutoHide(on: boolean) {
  chrome.autoHide = on;
  hide = { hidden: false, y: scrollY, run: 0 };
  chrome.scrolledAway = false;
  chrome.immersive = false;
  return () => {
    chrome.autoHide = false;
    chrome.scrolledAway = false;
    chrome.immersive = false;
    chrome.title = '';
  };
}

/** Shows the header again (a sheet opened, a song changed…). */
export function revealChrome() {
  chrome.immersive = false;
  chrome.scrolledAway = false;
  hide = { hidden: false, y: scrollY, run: 0 };
}

/**
 * The bottom dock: the action bar or the tab bar sets its height; the
 * practice player, the metronome pill and toasts sit above it. Its height
 * includes the safe area, so they don't add it again (--dock-safe).
 */
const docks = new Map<string, number>();
export function setDock(name: string, px: number) {
  if (px > 0) docks.set(name, px);
  else docks.delete(name);
  const h = Math.max(0, ...docks.values());
  chrome.dockH = h;
  const s = document.documentElement.style;
  if (h > 0) {
    s.setProperty('--dock-h', `${h}px`);
    s.setProperty('--dock-safe', '0px');
  } else {
    s.removeProperty('--dock-h');
    s.removeProperty('--dock-safe');
  }
}

// ---- Going back ----
// Each in-app navigation records its depth in history.state, so the header's
// back button knows whether there's somewhere in this app to go back to
// (an installed app has no browser back button; a shared link may open cold).

export function canGoBack(): boolean {
  const s = history.state as { d?: number } | null;
  return !!s && typeof s.d === 'number' && s.d > 0;
}
