// What the Arrange view draws, worked out once per edit: a block for each
// time through a section (where it is in seconds, what each part plays
// there and whether it's muted, the drums' density, fill and crash), the
// chord changes, where the lyric lines land, and the tempo and meter
// changes for the ruler. Times come from the tempo map, so a ritardando
// stretches its bars and a held bar is twice as wide.

import type { TempoMap } from './tempo';
import { played, type PlayedItem } from '../content';
import { drumOptions, partGains, partMuted, patternLabel, resolvePattern, type JamBar } from '../jam/plan';
import { PARTS, type ArrangeItem, type DraftStructure, type Feel, type JamSettings, type PartName, type Section } from '../types';

export interface PartBlock {
  pattern: string;
  label: string;
  /** Silent here: muted this time or in the section, the mixer, or the pattern is Off. */
  muted: boolean;
  /** Set on this time through (not the section's or the song's). */
  own: boolean;
}

export interface ItemBlock {
  /** Index into played() (and the timeline's inst). */
  inst: number;
  /** Index into the arrangement. */
  index: number;
  item: ArrangeItem;
  sec: Section;
  src: Section;
  repeat: number;
  /** Timeline bars [from, to); from = to when it has nothing to play. */
  from: number;
  to: number;
  t0: number;
  t1: number;
  energy: number;
  parts: Record<PartName, PartBlock>;
  drums: { density: number; fill: string | null; crash: boolean };
  riffs: number;
}

export interface RulerMark {
  t: number;
  bar: number;
  text: string;
  kind: 'tempo' | 'ts' | 'ramp' | 'hold' | 'stop' | 'coda' | 'key';
}

export interface Layout {
  blocks: ItemBlock[];
  chords: { t: number; name: string }[];
  lyrics: { t: number; t1: number; text: string }[];
  marks: RulerMark[];
  total: number;
}

const JAM_KEY: Record<PartName, keyof NonNullable<ArrangeItem['jam']>> = { guitar: 'strum', bass: 'bass', drums: 'drums', perc: 'perc', keys: 'keys', riff: 'riff' };

export function arrangeLayout(st: DraftStructure, tl: JamBar[], map: TempoMap, jam: JamSettings | undefined, feel: Feel): Layout {
  const ps: PlayedItem[] = played(st);
  const gains = partGains(jam);
  const byInst = new Map<number, JamBar[]>();
  for (const b of tl) byInst.set(b.inst, [...(byInst.get(b.inst) ?? []), b]);
  const blocks: ItemBlock[] = [];
  let lastBar = 0;
  ps.forEach((p, inst) => {
    const bars = byInst.get(inst) ?? [];
    const first = bars[0];
    const from = first ? first.i : lastBar;
    const to = first ? bars[bars.length - 1].i + 1 : lastBar;
    lastBar = to;
    const parts = {} as Record<PartName, PartBlock>;
    for (const part of PARTS) {
      if (!first) {
        parts[part] = { pattern: 'off', label: '', muted: true, own: false };
        continue;
      }
      const pattern = resolvePattern(part, first, jam, first.ts, feel);
      const hasRiff = part !== 'riff' || first.riffs.some((r) => r.inst !== 'bass' && r.notes.length);
      parts[part] = {
        pattern,
        label: part === 'riff' && !hasRiff ? '' : patternLabel(part, pattern),
        muted: pattern === 'off' || partMuted(part, first) || gains[part] <= 0 || !hasRiff,
        own: !!p.item.jam?.[JAM_KEY[part]] || !!p.item.jam?.mute?.includes(part),
      };
    }
    blocks.push({
      inst,
      index: p.index,
      item: p.item,
      sec: p.sec,
      src: p.src,
      repeat: p.repeat,
      from,
      to,
      t0: map.secondsAt(from),
      t1: map.secondsAt(to),
      energy: p.item.energy ?? 0,
      parts,
      drums: first ? drumOptions(bars[bars.length - 1], jam) : { density: 3, fill: null, crash: false },
      riffs: (p.src.riffs ?? []).length,
    });
    if (first) blocks[blocks.length - 1].drums.crash = drumOptions(first, jam).crash;
  });
  const chords: Layout['chords'] = [];
  let prev: string | null = null;
  for (const b of tl)
    for (let k = 0; k < b.cells; k++) {
      const c = b.chords[k];
      if (b.starts[k] && c && (c !== prev || k === 0)) {
        if (c !== prev) chords.push({ t: map.secondsAt(b.i, k * 12), name: c });
        prev = c;
      }
    }
  // Lyric lines share each time through's first pass.
  const lyrics: Layout['lyrics'] = [];
  for (const bl of blocks) {
    if (bl.to <= bl.from) continue;
    const lines = bl.src.lyrics.map((l) => l.text.trim()).filter(Boolean);
    if (!lines.length) continue;
    const pass = Math.max(1, Math.round((bl.to - bl.from) / bl.repeat));
    lines.forEach((text, i) => {
      const a = bl.from + (i * pass) / lines.length;
      const z = bl.from + ((i + 1) * pass) / lines.length;
      const at = (x: number) => map.secondsAt(Math.floor(x), (x - Math.floor(x)) * (map.bars[Math.min(map.length - 1, Math.floor(x))]?.ticks ?? 48));
      lyrics.push({ t: at(a), t1: at(z), text });
    });
  }
  const marks: RulerMark[] = [];
  for (const bl of blocks) {
    if (bl.to <= bl.from) continue;
    const it = bl.item;
    const t = bl.t0;
    if (it.tempo) marks.push({ t, bar: bl.from, text: `♩=${Math.round(it.tempo)}`, kind: 'tempo' });
    if (it.ts) marks.push({ t, bar: bl.from, text: it.ts, kind: 'ts' });
    if (it.transpose) marks.push({ t, bar: bl.from, text: `${it.transpose > 0 ? '+' : ''}${it.transpose}`, kind: 'key' });
    if (it.coda) marks.push({ t, bar: bl.from, text: 'Coda', kind: 'coda' });
    if (it.ramp) {
      const rb = Math.max(bl.from, bl.to - it.ramp.bars);
      marks.push({ t: map.secondsAt(rb), bar: rb, text: `${it.ramp.to < map.bpmAt(rb) ? 'rit.' : 'accel.'} → ${Math.round(it.ramp.to)}`, kind: 'ramp' });
    }
    if (it.hold) marks.push({ t: map.secondsAt(bl.to - 1), bar: bl.to - 1, text: '𝄐', kind: 'hold' });
    if (it.stop) marks.push({ t: map.secondsAt(bl.to - 1), bar: bl.to - 1, text: 'Stop', kind: 'stop' });
  }
  return { blocks, chords, lyrics, marks, total: map.total };
}
