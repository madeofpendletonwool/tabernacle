// Pure pieces of the phone reading experience: fitting the text to the
// screen, the reader's control layout, the hide-on-scroll header, swipes
// between setlist songs and keeping your place when the layout changes.
// No DOM here, so it's all testable.

// ---------------------------------------------------------------------------
// Fit width

/** Smallest size Fit width goes to (px, before the system text scale); below it, lines wrap. */
export const FIT_MIN = 14;
/** Largest size Fit width goes to (px), so a short song doesn't come out huge on a big screen. */
export const FIT_MAX = 28;

export interface FitInput {
  /** Each line's natural (unwrapped) width in px, measured at `current`. */
  widths: number[];
  /** The column's width in px. */
  available: number;
  /** The font size the widths were measured at (px). */
  current: number;
  min?: number;
  max?: number;
}

export interface FitResult {
  /** The font size to use (px, whole or half pixels). */
  size: number;
  /** Every line fits at that size (false: at the minimum, the longest lines wrap). */
  fits: boolean;
}

/**
 * The largest font size at which the widest line fits the column. Text widths
 * scale with the font size (everything in a song is sized in em), so one
 * measurement is enough. Half pixels, rounded down, with a small margin for
 * rounding in the browser's text layout.
 */
export function fitFontSize({ widths, available, current, min = FIT_MIN, max = FIT_MAX }: FitInput): FitResult {
  const widest = Math.max(0, ...widths.filter((w) => Number.isFinite(w) && w > 0));
  if (!(available > 0) || !(current > 0)) return { size: clamp(current || min, min, max), fits: true };
  if (widest === 0) return { size: max, fits: true };
  const ideal = (current * available * 0.98) / widest;
  const size = Math.floor(ideal * 2) / 2;
  if (size < min) return { size: min, fits: false };
  return { size: Math.min(max, size), fits: true };
}

/**
 * The default reading size for this device: 17 px, scaled by the person's
 * system text size (Android's font scale changes the root font size; iOS
 * Dynamic Type shows in `-apple-system-body`, which is 17 px by default).
 */
export function defaultFontSize(scale: number): number {
  const s = Number.isFinite(scale) && scale > 0 ? scale : 1;
  return clamp(Math.round(17 * clamp(s, 0.8, 1.6)), 13, 28);
}

// ---------------------------------------------------------------------------
// Two columns

export type ColumnsPref = 'auto' | '1' | '2';

export interface ColumnsInput {
  pref: ColumnsPref;
  /** The viewport. */
  viewW: number;
  viewH: number;
  /** The song column's width (px). */
  contentW: number;
  /** The widest line at the current size (px). */
  widest: number;
  /** The song's height laid out in one column (px). */
  bodyH: number;
  /** Room for the song on screen, between the bars (px). */
  roomH: number;
  /** Gap between the columns (px). */
  gap?: number;
}

/**
 * One column or two. Two always need room for two readable columns (and
 * aren't offered on a narrow phone in portrait). On *Auto* they're used only
 * in landscape when the whole song then fits on the screen and no line has to
 * wrap: scrolling down one column and back up the next would be worse than
 * one column. Asked for, two columns are used whenever there's room.
 */
export function chooseColumns({ pref, viewW, viewH, contentW, widest, bodyH, roomH, gap = 32 }: ColumnsInput): 1 | 2 {
  if (pref === '1') return 1;
  const colW = (contentW - gap) / 2;
  if (colW < 260) return 1;
  if (pref === '2') return 2;
  if (viewW <= viewH) return 1;
  if (widest > colW) return 1;
  return bodyH / 2 <= roomH ? 2 : 1;
}

// ---------------------------------------------------------------------------
// The reader's controls

export type ReaderControl =
  | 'scroll'
  | 'tempo'
  | 'transpose'
  | 'capo'
  | 'view'
  | 'instrument'
  | 'fontsize'
  | 'fit'
  | 'wrap'
  | 'columns'
  | 'tabs'
  | 'diagrams'
  | 'lefty'
  | 'accidentals'
  | 'sound'
  | 'tuner'
  | 'metronome'
  | 'print'
  | 'stage';

/**
 * What's always in reach and what's in More. On a phone, the bottom action
 * bar has the five things used while playing; everything else is in the
 * More sheet, in labelled sections. The desktop toolbar shows a few more
 * inline and the same More menu for the rest.
 */
export const PHONE_BAR = ['scroll', 'transpose', 'view', 'instrument', 'more'] as const;
export const DESKTOP_BAR: ReaderControl[] = ['transpose', 'capo', 'scroll', 'tempo', 'view', 'instrument', 'diagrams'];

export interface MoreSection {
  id: 'key' | 'display' | 'chords' | 'sound' | 'tools' | 'out';
  title: string;
  items: ReaderControl[];
}

export const MORE_SECTIONS: MoreSection[] = [
  { id: 'key', title: 'Key & capo', items: ['transpose', 'capo', 'accidentals'] },
  { id: 'display', title: 'Display', items: ['fontsize', 'fit', 'wrap', 'columns', 'tabs'] },
  { id: 'chords', title: 'Chord diagrams', items: ['diagrams', 'lefty'] },
  { id: 'sound', title: 'Sound', items: ['sound'] },
  { id: 'tools', title: 'Tools', items: ['tempo', 'tuner', 'metronome'] },
  { id: 'out', title: 'Print & stage', items: ['print', 'stage'] },
];

/**
 * The More sections for a layout: anything already on the bar is left out
 * (on a phone the Key sheet has its own button, so Key & capo is skipped;
 * on a desktop the steppers are in the toolbar).
 */
export function moreSections(layout: 'phone' | 'desktop'): MoreSection[] {
  const shown = new Set<string>(layout === 'phone' ? ['transpose', 'capo', 'accidentals', 'scroll', 'view', 'instrument'] : DESKTOP_BAR);
  // Diagrams stay in More on a desktop too: one place has everything about how the song looks.
  const keep = new Set<string>(layout === 'desktop' ? ['diagrams'] : []);
  return MORE_SECTIONS.map((s) => ({ ...s, items: s.items.filter((i) => !shown.has(i) || keep.has(i)) })).filter((s) => s.items.length > 0);
}

// ---------------------------------------------------------------------------
// The header that hides while you read

export interface HideState {
  hidden: boolean;
  /** Scroll position last seen. */
  y: number;
  /** Distance scrolled in the current direction (+ down, − up). */
  run: number;
}

export const HIDE_AFTER = 28; // px down before the header slides away
export const SHOW_AFTER = 14; // px up before it comes back
export const ALWAYS_SHOW_ABOVE = 64; // near the top it's always there

/** The header hides after scrolling down a little, and comes back on any real scroll up or near the top. */
export function scrollChrome(s: HideState, y: number): HideState {
  const dy = y - s.y;
  if (y <= ALWAYS_SHOW_ABOVE) return { hidden: false, y, run: 0 };
  if (dy === 0) return s;
  const run = Math.sign(dy) === Math.sign(s.run) ? s.run + dy : dy;
  let hidden = s.hidden;
  if (run >= HIDE_AFTER) hidden = true;
  else if (run <= -SHOW_AFTER) hidden = false;
  return { hidden, y, run };
}

// ---------------------------------------------------------------------------
// Swiping between the songs of a setlist

export interface Swipe {
  dx: number;
  dy: number;
  /** ms from touch start to end. */
  dt: number;
  /** Screen width (px). */
  width: number;
}

/** How far is far enough: a fifth of the screen, at least 64 px. */
export const swipeDistance = (width: number) => Math.max(64, width * 0.2);

/**
 * A deliberate sideways swipe: far enough, mostly horizontal (under ~30°)
 * and quick (a slow drag is someone reading or selecting). Left = next song.
 */
export function swipeIntent({ dx, dy, dt, width }: Swipe): 'next' | 'prev' | null {
  if (!(dt > 0) || dt > 700) return null;
  const ax = Math.abs(dx);
  if (ax < swipeDistance(width)) return null;
  if (Math.abs(dy) > ax * 0.55) return null;
  return dx < 0 ? 'next' : 'prev';
}

/** While dragging: is this a sideways gesture yet (so the hint can show)? */
export const isSideways = (dx: number, dy: number) => Math.abs(dx) > 16 && Math.abs(dx) > Math.abs(dy) * 1.8;

// ---------------------------------------------------------------------------
// Keeping your place when the layout changes (rotation, text size)

/**
 * The line to hold on to: the first one whose bottom is below the top of
 * the reading area. `tops`/`bottoms` are viewport positions, in sheet order.
 */
export function pickAnchor(tops: number[], bottoms: number[], readingTop: number): number {
  for (let i = 0; i < tops.length; i++) if (bottoms[i] > readingTop + 1) return i;
  return -1;
}

/** Where to scroll so a line that was `offset` px from the top of the screen is there again. */
export function anchorScroll(scrollY: number, lineTopNow: number, offset: number, maxScroll: number): number {
  return clamp(Math.round(scrollY + lineTopNow - offset), 0, Math.max(0, maxScroll));
}

function clamp(v: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, v));
}
