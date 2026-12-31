// What got done in a session: worked out from how the songs were at the
// start and how they are now, never asked. Plain lines, and how many of
// each kind of step got finished (what pace.ts learns from).

import { songStage, stageRank } from '../album/stage';
import type { SongFacts } from '../album/types';
import { kindOf } from '../studio/place';
import type { Stage } from '../types';
import type { StepKind } from './types';

export interface Was {
  title: string;
  stage: Stage | '';
  facts: SongFacts | null;
}

export interface Change {
  /** After the song's title: "bass recorded". */
  lines: string[];
  units: Partial<Record<StepKind, number>>;
}

const NONE: SongFacts = { sections: 0, no_chords: [], no_words: [], lines: 0, bars: 0, arranged: false, energy: null, tracks: [], takes: [], mix: '', rough: false };
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** `was` null: it's new. */
export function change(was: Was | null, is: Was): Change {
  const a = was?.facts ?? NONE;
  const b = is.facts ?? NONE;
  const lines: string[] = [];
  const units: Change['units'] = {};
  const did = (kind: StepKind, n: number, line: string) => {
    units[kind] = (units[kind] ?? 0) + n;
    lines.push(line);
  };
  if (!was) lines.push('started');

  const chords = b.sections - b.no_chords.length - (a.sections - a.no_chords.length);
  if (chords > 0) did('chords', chords, `chords for ${plural(chords, 'section')}`);
  const worded = (f: SongFacts) => f.sections - f.no_words.length;
  const words = worded(b) - worded(a);
  if (words > 0 && b.lines > a.lines) did('words', words, `words for ${plural(words, 'section')}`);
  else if (b.lines > a.lines) lines.push(`${plural(b.lines - a.lines, 'new line')} of words`);
  if (b.sections > a.sections) {
    units.sections = b.sections - a.sections;
    if (chords <= 0) lines.push(plural(b.sections - a.sections, 'new section'));
  }
  if (b.arranged && !a.arranged) did('arrange', 1, 'arranged');

  const before = new Map(a.tracks.map((t, i) => [t.id ?? i, t]));
  const recorded = b.tracks.filter((t, i) => t.regions > 0 && !before.get(t.id ?? i)?.regions);
  for (const t of recorded) did('take', 1, `${(t.name || kindOf(t.kind).label).toLowerCase()} recorded`);
  if (!recorded.length) {
    const old = new Set(a.takes);
    const more = b.takes.filter((t) => !old.has(t)).length;
    if (more) lines.push(plural(more, 'more take'));
    else if (b.tracks.length > a.tracks.length) lines.push(`${plural(b.tracks.length - a.tracks.length, 'track')} set up`);
  }
  if (b.tracks.length > a.tracks.length) units.tracks = 1;
  if (b.rough && !a.rough) did('rough', 1, 'rough mix made');
  if (b.mix && b.mix !== a.mix) did('mix', 1, 'mixed down');
  const stage = (w: Was | null) => (w ? songStage(w).stage : 'idea');
  if (stage(is) === 'done' && stage(was) !== 'done') did('decide', 1, 'marked done');
  else if (stageRank(stage(is)) > stageRank(stage(was)) && !lines.length) lines.push(`now ${stage(is)}`);
  return { lines, units };
}
