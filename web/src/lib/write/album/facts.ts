// What's in a draft, as numbers and names: the browser's half of songFacts
// in albums.go, for a draft that's open (and offline). Both are tested on
// facts.fixture.json.

import { gridHasChord, played, sectionLabel } from '../content';
import type { Draft, DraftStructure, SectionKind } from '../types';
import { mixedAs, type Playable } from './print';
import type { SongFacts } from './types';

const WORD_KINDS = new Set<SectionKind>(['verse', 'prechorus', 'chorus', 'bridge']);

/** When a take was recorded, and when it reached the server. */
export interface TakeTimes {
  made: string;
  came: string;
}

/** `takes`: by uid; `mix`: when the attached mixdown was made; `mixed`: whether that's still what the song plays (print.ts). */
export function songFacts(st: DraftStructure, takes: Record<string, TakeTimes> = {}, mix = '', mixed?: SongFacts['mixed']): SongFacts {
  const items = played(st);
  const f: SongFacts = {
    sections: 0,
    no_chords: [],
    no_words: [],
    lines: 0,
    bars: items.reduce((n, p) => n + p.src.chords.length * p.repeat, 0),
    arranged: !!st.arrangement?.length,
    energy: null,
    tracks: [],
    takes: [],
    last: '',
    mix,
    rough: !!st.rough,
    ...(mixed ? { mixed } : {}),
  };
  for (const s of st.sections) {
    if (s.of) continue;
    f.sections++;
    const lines = s.lyrics.filter((l) => l.text.trim()).length;
    f.lines += lines;
    if (!gridHasChord(s.chords) && !s.riffs?.length && !s.lyrics.some((l) => l.chords.length)) f.no_chords.push(sectionLabel(s));
    if (!lines && WORD_KINDS.has(s.kind)) f.no_words.push(sectionLabel(s));
  }
  let sum = 0;
  let weight = 0;
  for (const p of items) {
    if (!p.item.energy) continue;
    const w = Math.max(1, p.src.chords.length) * p.repeat;
    sum += w * p.item.energy;
    weight += w;
  }
  if (weight) f.energy = Math.round((sum / weight) * 10) / 10;
  const there = new Set(items.map((p) => p.item.id));
  const heard = new Set<string>();
  for (const t of st.tracks ?? []) {
    let regions = 0;
    for (const r of t.regions) {
      // (A region whose place in the song is gone is silent.)
      if (r.mute || !there.has(r.item) || !r.takes[r.pick]) continue;
      regions++;
      heard.add(r.takes[r.pick].take);
    }
    f.tracks.push({ id: t.id, name: t.name, kind: t.kind, regions, ...(t.unused && !regions ? { unused: true } : {}), ...(t.fx?.amp?.on ? { direct: true } : {}) });
  }
  const times = [...heard].map((u) => takes[u]).filter(Boolean);
  f.takes = times.map((t) => t.made).sort();
  f.last = times.reduce((m, t) => (t.came > m ? t.came : m), '');
  return f;
}

/** The first section without words (or chords), and that should have some: where to go to write them. */
export function sectionWithout(st: DraftStructure, what: 'words' | 'chords'): string | null {
  return st.sections.find((s) => !s.of && songFacts({ ...st, sections: [s], arrangement: undefined, tracks: [] })[`no_${what}`].length)?.id ?? null;
}

export const factsOfDraft = (d: Pick<Draft, 'takes' | 'mix'>, s: Playable): SongFacts =>
  songFacts(s.structure, Object.fromEntries((d.takes ?? []).filter((t) => !t.deleted_at).map((t) => [t.uid, { made: t.recorded_at ?? t.created_at, came: t.created_at }])), d.mix?.created_at ?? '', mixedAs(d.mix?.print, s));
