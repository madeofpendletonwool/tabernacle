// Editing the arrangement: the song as played, a list of references to
// sections with what's different each time (types.ts ArrangeItem). A draft
// without one plays its sections in order; the first edit in the Arrange
// view writes that order down (materialize) and edits it from there. All
// functions change the structure they're given (inside DraftDoc.edit).

import { played, sectionLabel } from '../content';
import { KIND_ENERGY } from '../jam/plan';
import { TPC } from './tempo';
import { newSectionId, type ArrangeItem, type DraftStructure, type Riff, type Section } from '../types';

/** The arrangement as played: its own, or one item per section (ids = the sections'). */
export function itemsOf(st: DraftStructure): ArrangeItem[] {
  return st.arrangement?.length ? st.arrangement : st.sections.map((s) => ({ id: s.id, section: s.id }));
}

/**
 * Makes the arrangement explicit (as it plays now, each time through given
 * the energy its kind suggests: verse 2, chorus 4, bridge 3, the last
 * chorus 5), and returns it. Until then a draft plays as written (energy
 * unset), as it did before there was an Arrange view.
 */
export function materialize(st: DraftStructure): ArrangeItem[] {
  if (!st.arrangement?.length) {
    st.arrangement = st.sections.map((s) => ({ id: s.id, section: s.id }));
    shapeEnergy(st);
  }
  return st.arrangement;
}

export function newItemId(st: DraftStructure): string {
  return newSectionId(itemsOf(st).map((i) => i.id));
}

/** Puts `section` in at `at` (an index into the arrangement); returns the new item. */
export function insertItem(st: DraftStructure, at: number, section: string, extra: Partial<ArrangeItem> = {}): ArrangeItem {
  const list = materialize(st);
  const kind = st.sections.find((s) => s.id === section)?.kind;
  const item: ArrangeItem = { ...(kind ? { energy: KIND_ENERGY[kind] } : {}), ...extra, id: newItemId(st), section };
  list.splice(Math.max(0, Math.min(list.length, at)), 0, item);
  return item;
}

/** Copies items (each right after the last of them, in order); returns the copies' indices. */
export function duplicateItems(st: DraftStructure, indices: number[]): number[] {
  const list = materialize(st);
  const picked = [...new Set(indices)].filter((i) => i >= 0 && i < list.length).sort((a, b) => a - b);
  if (!picked.length) return [];
  const at = picked[picked.length - 1] + 1;
  const copies = picked.map((i) => ({ ...structuredClone(list[i]), id: '' }));
  for (const c of copies) c.id = newSectionId([...list.map((x) => x.id), ...copies.map((x) => x.id)]);
  list.splice(at, 0, ...copies);
  return copies.map((_, k) => at + k);
}

export function removeItems(st: DraftStructure, indices: number[]) {
  const list = materialize(st);
  const drop = new Set(indices);
  st.arrangement = list.filter((_, i) => !drop.has(i));
  dropRecordings(st);
}

/** Moves the item at `from` so it lands at index `to` (in the list as it is after). */
export function moveItem(st: DraftStructure, from: number, to: number) {
  const list = materialize(st);
  if (from < 0 || from >= list.length) return;
  const [it] = list.splice(from, 1);
  list.splice(Math.max(0, Math.min(list.length, to)), 0, it);
}

/** Changes one item (by id). */
export function editItem(st: DraftStructure, id: string, change: (it: ArrangeItem) => void) {
  const it = materialize(st).find((x) => x.id === id);
  if (it) change(it);
}

/** A section was added in the Write view: it's played after the last time `after` is (or at the end). */
export function sectionAdded(st: DraftStructure, section: string, after?: string) {
  if (!st.arrangement?.length) return;
  const list = st.arrangement;
  let at = list.length;
  if (after) {
    for (let i = list.length - 1; i >= 0; i--)
      if (list[i].section === after) {
        at = i + 1;
        break;
      }
  }
  const kind = st.sections.find((s) => s.id === section)?.kind;
  list.splice(at, 0, { id: newItemId(st), section, ...(kind ? { energy: KIND_ENERGY[kind] } : {}) });
}

/** A section was deleted: it's no longer played. */
export function sectionRemoved(st: DraftStructure, section: string) {
  if (st.arrangement) st.arrangement = st.arrangement.filter((x) => x.section !== section);
  dropRecordings(st);
}

/** Regions of times through that are gone leave the timeline with them (undo brings both back; the takes stay in the draft). */
function dropRecordings(st: DraftStructure) {
  const ids = new Set(itemsOf(st).map((i) => i.id));
  for (const t of st.tracks ?? []) t.regions = t.regions.filter((r) => ids.has(r.item));
}

/** "Chorus (last) ×2" */
export function itemLabel(sec: Section, it: ArrangeItem, repeat: number): string {
  return sectionLabel(sec) + (it.label ? ` (${it.label})` : '') + (repeat > 1 ? ` ×${repeat}` : '');
}

// ---- energy ----

/**
 * The energy each item would have from its kind of section: intro and verse
 * 2, pre-chorus and bridge 3, chorus 4, the last chorus 5.
 */
export function suggestedEnergy(st: DraftStructure): Map<string, number> {
  const out = new Map<string, number>();
  const ps = played(st);
  let lastChorus = -1;
  ps.forEach((p, i) => {
    if (p.sec.kind === 'chorus') lastChorus = i;
  });
  const choruses = ps.filter((p) => p.sec.kind === 'chorus').length;
  ps.forEach((p, i) => out.set(p.item.id, i === lastChorus && choruses > 1 ? 5 : KIND_ENERGY[p.sec.kind]));
  return out;
}

/** Sets every item's energy from its kind (those set already stay, unless `all`). */
export function shapeEnergy(st: DraftStructure, all = false) {
  const want = suggestedEnergy(st);
  for (const it of materialize(st)) if (all || !it.energy) it.energy = want.get(it.id);
}

// ---- split ----

/** Notes of a riff from bar `from` on (ticks moved to start there), as a riff of `bars` bars. */
function riffPart(r: Riff, from: number, bars: number): Riff {
  const a = from * r.cells * TPC;
  const z = a + bars * r.cells * TPC;
  return { ...r, bars: Math.max(1, bars), notes: r.notes.filter((n) => n.start >= a && n.start < z).map((n) => ({ ...n, start: n.start - a, dur: Math.min(n.dur, z - n.start) })) };
}

/**
 * Splits an item at a bar (counted from its start, repeats played out). An
 * item that repeats splits between repeats (×4 → ×2 and ×2); one that
 * doesn't splits its section in two (bars, words in proportion, riffs).
 * Tempo and time signature changes stay with the first half; the ending
 * (a gradual change, hold, stop, coda) goes with the second. Returns false
 * when it can't (a bar at either end, or a section that plays another's).
 */
export function splitItem(st: DraftStructure, index: number, atBar: number): boolean {
  const list = materialize(st);
  const it = list[index];
  const sec = st.sections.find((s) => s.id === it?.section);
  if (!it || !sec) return false;
  const reps = it.repeat || Math.max(1, sec.repeat || 1);
  const bars = Math.max(1, sec.chords.length);
  const ending = { ramp: it.ramp, hold: it.hold, stop: it.stop, coda: it.coda };
  const head = (x: ArrangeItem) => {
    delete x.ramp;
    delete x.hold;
    delete x.stop;
    delete x.coda;
  };
  const tail = (x: ArrangeItem) => {
    delete x.tempo;
    delete x.ts;
  };
  if (reps > 1) {
    const k = Math.max(1, Math.min(reps - 1, Math.round(atBar / bars)));
    const a: ArrangeItem = { ...structuredClone(it), repeat: k };
    const b: ArrangeItem = { ...structuredClone(it), id: newItemId(st), repeat: reps - k, ...ending };
    head(a);
    tail(b);
    list.splice(index, 1, a, b);
    reanchor(st, a.id, b.id, k * bars);
    return true;
  }
  if (sec.of || atBar <= 0 || atBar >= bars) return false;
  const lines = sec.lyrics.length;
  const cut = Math.round((lines * atBar) / bars);
  const ids = () => st.sections.map((s) => s.id);
  const used = list.filter((x) => x.section === sec.id).length + st.sections.filter((s) => s.of === sec.id).length;
  const first: Section = used > 1 ? { ...structuredClone(sec), id: newSectionId(ids()) } : sec;
  const second: Section = {
    ...structuredClone(sec),
    id: newSectionId([...ids(), first.id]),
    name: sec.name ? `${sec.name} (2)` : '',
    chords: sec.chords.slice(atBar),
    lyrics: sec.lyrics.slice(cut),
    riffs: sec.riffs?.map((r) => riffPart(r, atBar % r.bars, Math.max(1, Math.min(r.bars, bars - atBar)))),
    notes: undefined,
  };
  if (!second.riffs?.length) delete second.riffs;
  first.chords = sec.chords.slice(0, atBar);
  first.lyrics = sec.lyrics.slice(0, cut);
  if (first.riffs) first.riffs = first.riffs.map((r) => riffPart(r, 0, Math.max(1, Math.min(r.bars, atBar))));
  const at = st.sections.indexOf(sec);
  if (first !== sec) st.sections.splice(at + 1, 0, first, second);
  else st.sections.splice(at + 1, 0, second);
  const a: ArrangeItem = { ...structuredClone(it), section: first.id };
  const b: ArrangeItem = { ...structuredClone(it), id: newItemId(st), section: second.id, ...ending };
  head(a);
  tail(b);
  for (const x of [a, b]) for (const k of Object.keys(x) as (keyof ArrangeItem)[]) if (x[k] === undefined) delete x[k];
  list.splice(index, 1, a, b);
  reanchor(st, a.id, b.id, atBar);
  return true;
}

/** Recordings in the item's bars from `atBar` on go with the second half. */
function reanchor(st: DraftStructure, first: string, second: string, atBar: number) {
  for (const t of st.tracks ?? [])
    for (const r of t.regions)
      if (r.item === first && r.bar >= atBar) {
        r.item = second;
        r.bar -= atBar;
      }
}
