// Where a comment sits, found again in the song as it is now. A comment is
// pinned to bars of one time through a section (an arrangement item), so it
// moves with it; a line of words is found by its text when lines have moved.
// When the item's gone, it falls back to the first time its section is
// played; when that's gone too, all that's left is where it was, in words.

import { played, sectionLabel } from './content';
import type { JamBar } from './jam/plan';
import { trackName } from './studio/place';
import type { ArrangeItem, DraftStructure, Pin, Section } from './types';

export interface Spot {
  /** Timeline bars [from, to). */
  from: number;
  to: number;
  sectionId: string;
  instId: string;
}

/** The bars a comment is about, or null when they're gone. */
export function spotOf(pin: Pin | null | undefined, tl: JamBar[]): Spot | null {
  if (!pin) return null;
  let bars = tl.filter((b) => b.instId === pin.item);
  if (!bars.length && pin.section) {
    const first = tl.find((b) => b.sectionId === pin.section);
    if (first) bars = tl.filter((b) => b.inst === first.inst);
  }
  if (!bars.length) return null;
  const at = Math.min(pin.bar, bars.length - 1);
  const from = bars[at].i;
  // Shorter now: as much as is left.
  return { from, to: bars[Math.min(Math.max(pin.to, at), bars.length - 1)].i + 1, sectionId: bars[0].sectionId, instId: bars[0].instId };
}

/** The line a comment is about, as it is now (-1: not there any more). */
export function lineOf(pin: Pin | null | undefined, st: DraftStructure): number {
  if (!pin || pin.line === undefined) return -1;
  const s = sectionAt(pin, st);
  const src = s?.of ? (st.sections.find((x) => x.id === s.of) ?? s) : s;
  if (!src) return -1;
  if (pin.text === undefined || src.lyrics[pin.line]?.text === pin.text) return pin.line < src.lyrics.length ? pin.line : -1;
  let best = -1;
  src.lyrics.forEach((l, i) => {
    if (l.text === pin.text && (best < 0 || Math.abs(i - pin.line!) < Math.abs(best - pin.line!))) best = i;
  });
  if (best >= 0) return best;
  // Reworded: the line in its place, if it has much of the same words.
  const words = (t: string) => new Set(t.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []);
  const was = words(pin.text);
  const now = words(src.lyrics[pin.line]?.text ?? '');
  const shared = [...was].filter((w) => now.has(w)).length;
  return was.size && shared * 2 >= was.size ? pin.line : -1;
}

function sectionAt(pin: Pin, st: DraftStructure): Section | undefined {
  const item = st.arrangement?.find((x) => x.id === pin.item);
  return st.sections.find((s) => s.id === (item?.section ?? pin.item)) ?? st.sections.find((s) => s.id === pin.section);
}

/** Every time through, named so they can be told apart: "Chorus", "Chorus, 2nd time". */
export function timesThrough(st: DraftStructure): { item: ArrangeItem; sec: Section; name: string }[] {
  const seen = new Map<string, number>();
  const ps = played(st);
  const total = new Map<string, number>();
  for (const p of ps) total.set(p.sec.id, (total.get(p.sec.id) ?? 0) + 1);
  return ps.map((p) => {
    const n = (seen.get(p.sec.id) ?? 0) + 1;
    seen.set(p.sec.id, n);
    const label = sectionLabel(p.sec) + (p.item.label ? ` (${p.item.label})` : '');
    return { item: p.item, sec: p.sec, name: n > 1 && !p.item.label ? `${label}, ${nth(n)} time` : label };
  });
}
export const nth = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')}`;

/** "Chorus, bars 3–4", "Verse 1, bar 2 · bass": where it is now, or was. */
export function whereLabel(pin: Pin, st: DraftStructure, tl: JamBar[]): string {
  const spot = spotOf(pin, tl);
  if (!spot) return pin.where || 'Somewhere that’s gone';
  const t = timesThrough(st).find((x) => x.item.id === spot.instId);
  const bars = tl.filter((b) => b.instId === spot.instId);
  let out = t?.name ?? 'Section';
  const line = lineOf(pin, st);
  if (pin.line !== undefined) out += line >= 0 ? `, line ${line + 1}` : '';
  else if (spot.to - spot.from < bars.length) {
    const a = spot.from - bars[0].i + 1;
    const b = spot.to - bars[0].i;
    out += a === b ? `, bar ${a}` : `, bars ${a}–${b}`;
  }
  const k = st.tracks?.findIndex((x) => x.id === pin.track) ?? -1;
  if (k >= 0) out += ` · ${trackName(st.tracks![k], k)}`;
  return out;
}

/** A pin on timeline bars [from, to), within the time through that `from` is in. */
export function pinAt(st: DraftStructure, tl: JamBar[], from: number, to = from + 1, extra: Partial<Pin> = {}): Pin | null {
  const b = tl[Math.max(0, Math.min(tl.length - 1, from))];
  if (!b) return null;
  const bars = tl.filter((x) => x.inst === b.inst);
  const bar = b.i - bars[0].i;
  const pin: Pin = { item: b.instId, section: b.sectionId, bar, to: Math.max(bar, Math.min(bars.length - 1, to - 1 - bars[0].i)), ...extra };
  return { ...pin, where: whereLabel(pin, st, tl).slice(0, 120) };
}

/** Where each bar of the old timeline is in the new one (its time through moved, grew or went), for a playhead. */
export function barMover(was: JamBar[], now: JamBar[]): (bar: number) => number {
  const start = (tl: JamBar[]) => {
    const m = new Map<string, { from: number; n: number }>();
    for (const b of tl) {
      const x = m.get(b.instId);
      if (x) x.n++;
      else m.set(b.instId, { from: b.i, n: 1 });
    }
    return m;
  };
  const [a, b] = [start(was), start(now)];
  return (bar) => {
    if (bar < 0) return bar;
    const at = was[bar];
    if (!at) return bar - was.length + now.length;
    const to = b.get(at.instId);
    if (to) return to.from + Math.min(bar - a.get(at.instId)!.from, to.n - 1);
    // It's gone: on with what comes after it.
    for (const next of was.slice(bar)) if (b.has(next.instId)) return b.get(next.instId)!.from;
    return Math.min(bar, now.length);
  };
}
