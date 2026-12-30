// Viewer preferences, kept in localStorage.

import { isInstrument, type Instrument } from './chorddb';
import type { Accidentals } from './music';
import { isSimplifyLevel, type SimplifyLevel } from './simplify';
import { isViewMode, type ViewMode } from './views';
import { isPart, type Part } from './parts';
import { defaultFontSize, type ColumnsPref } from './phone';

interface Prefs {
  fontSize: number;
  wrap: boolean;
  diagrams: boolean;
  lefty: boolean;
  accidentals: Accidentals | 'auto';
  /** Diagrams to show for songs where no instrument was picked. */
  instrument: Instrument;
  theme: 'dark' | 'light';
  /** Tapping a chord plays it. */
  sound: boolean;
  /** Chord sound volume, 0..1. */
  volume: number;
  /** A quick strum, or one string at a time. */
  strum: 'strum' | 'arpeggio';
  /** Default chord simplification, for songs where none was picked. */
  simplify: SimplifyLevel;
  /** Default view mode, for songs where none was picked. */
  view: ViewMode;
  /** The instrument tab last picked on a song page: songs opened from the library land on its version. '' = none. */
  part: Part | '';
  /** Fit width: each song at the largest size where its longest line fits the screen. */
  fit: boolean;
  /** One or two columns (auto: two in landscape when the song then fits on the screen). */
  columns: ColumnsPref;
  /** Tab staffs wider than the screen: scroll sideways, or shrink to fit. */
  tabs: 'scroll' | 'shrink';
}

/**
 * The person's system text size, relative to the standard: iOS Dynamic Type
 * shows in the -apple-system-body font (17 px at the default setting),
 * Android's font scale in the root font size (16 px). Only the default
 * uses it: a size picked with A−/A+ is kept as it is.
 */
function systemTextScale(): number {
  try {
    const el = document.createElement('span');
    el.style.cssText = 'position:absolute;visibility:hidden;font:-apple-system-body';
    document.documentElement.appendChild(el);
    const apple = el.style.font ? parseFloat(getComputedStyle(el).fontSize) : NaN;
    el.remove();
    // Only on iPhone/iPad: on a Mac it's the (smaller) desktop body size.
    if (apple > 0 && matchMedia('(pointer: coarse)').matches) return apple / 17;
    return parseFloat(getComputedStyle(document.documentElement).fontSize) / 16 || 1;
  } catch {
    return 1;
  }
}

const DEFAULTS: Prefs = {
  fontSize: defaultFontSize(systemTextScale()),
  wrap: true,
  diagrams: true,
  lefty: false,
  accidentals: 'auto',
  instrument: 'guitar',
  theme: matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark',
  sound: true,
  volume: 0.8,
  strum: 'strum',
  simplify: 'off',
  view: 'full',
  part: '',
  fit: false,
  columns: 'auto',
  tabs: 'scroll',
};

function load(): Prefs {
  try {
    const p: Prefs = { ...DEFAULTS, ...JSON.parse(localStorage.getItem('sg.prefs') || '{}') };
    if (!isInstrument(p.instrument)) p.instrument = DEFAULTS.instrument;
    if (typeof p.volume !== 'number' || !(p.volume >= 0 && p.volume <= 1)) p.volume = DEFAULTS.volume;
    if (p.strum !== 'arpeggio') p.strum = 'strum';
    if (!isSimplifyLevel(p.simplify)) p.simplify = DEFAULTS.simplify;
    if (!isViewMode(p.view)) p.view = DEFAULTS.view;
    if (!isPart(p.part)) p.part = '';
    if (typeof p.fit !== 'boolean') p.fit = false;
    if (p.columns !== '1' && p.columns !== '2') p.columns = 'auto';
    if (p.tabs !== 'shrink') p.tabs = 'scroll';
    if (!(p.fontSize >= 11 && p.fontSize <= 32)) p.fontSize = DEFAULTS.fontSize;
    return p;
  } catch {
    return { ...DEFAULTS };
  }
}

export const prefs = $state<Prefs>(load());

export function savePrefs() {
  localStorage.setItem('sg.prefs', JSON.stringify(prefs));
}

/**
 * Capo positions used to live in localStorage (sg.capo.<song id>). They're
 * per-person settings on the server now: move any left over, once.
 */
export async function migrateLocalCapos(save: (songId: number, capo: number) => Promise<unknown>) {
  const keys = Object.keys(localStorage).filter((k) => /^sg\.capo\.\d+$/.test(k));
  for (const key of keys) {
    const capo = Number(localStorage.getItem(key));
    try {
      if (Number.isFinite(capo)) await save(Number(key.slice('sg.capo.'.length)), capo);
      localStorage.removeItem(key);
    } catch (e) {
      // Song gone or not ours any more: nothing to keep. Anything else
      // (offline, server down): try again next time.
      if ((e as Error).message === 'not found') localStorage.removeItem(key);
    }
  }
}
