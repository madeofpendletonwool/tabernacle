// How well Noodle tells what was played, and played again (npm run
// eval:noodle): made-up sessions (fixtures.ts) through the whole analysis,
// scored against what's in them. The thresholds in phrases.ts were set on
// the first set; the second was only ever used to measure.

import { writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { featuresOf } from './features';
import { COMMON_PROGS, type Idea, ideasIn, type Loose, type Rand, seeded, session, strummed } from './fixtures';
import { findIdeas } from './phrases';

const NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

/** The same progression with one chord of the four swapped for another. */
function nearly(x: Idea, others: Idea[]): Idea {
  const from = others.find((o) => o.kind === x.kind && o.id !== x.id)!;
  const bar = 2;
  return { ...x, id: x.id + '~', notes: [...x.notes.filter((n) => n.b < bar * 4 || n.b >= bar * 4 + 4), ...from.notes.filter((n) => n.b >= bar * 4 && n.b < bar * 4 + 4)].sort((a, b) => a.b - b.b) };
}

interface Score {
  minutes: number;
  phrases: number;
  phrasesFound: number;
  phrasesRight: number;
  samePairs: number;
  sameFound: number;
  diffPairs: number;
  falseMatches: number;
  repeated: number;
  countRight: number;
  repeatedFound: number;
  once: number;
  onceAsRepeated: number;
  key: { right: number; relative: number; wrong: number; unsure: number };
  tempo: { right: number; octave: number; wrong: number; unsure: number };
  near: { pairs: number; matched: number };
}

function run(seeds: number[], loose: (r: Rand) => Loose, near = false): Score {
  const z: Score = {
    minutes: 0, phrases: 0, phrasesFound: 0, phrasesRight: 0, samePairs: 0, sameFound: 0, diffPairs: 0, falseMatches: 0, repeated: 0, countRight: 0, repeatedFound: 0, once: 0, onceAsRepeated: 0,
    key: { right: 0, relative: 0, wrong: 0, unsure: 0 }, tempo: { right: 0, octave: 0, wrong: 0, unsure: 0 }, near: { pairs: 0, matched: 0 },
  };
  for (const s of seeds) {
    const r = seeded(s);
    const key = Math.floor(r() * 12);
    const ideas = ideasIn(key, 8, r);
    // Half come back (2 to 4 times), some of them round and round; the rest are played once.
    const list = ideas.flatMap((idea, i) => {
      const n = i < 4 ? 2 + Math.floor(r() * 3) : 1;
      return Array.from({ length: n }, () => ({ idea, o: { ...loose(r), times: i < 4 && r() < 0.3 ? 2 + Math.floor(r() * 2) : 1 } }));
    });
    if (near) for (const x of ideas.filter((i) => i.kind === 'strum' || i.kind === 'pick').slice(0, 2)) list.push({ idea: nearly(x, ideas), o: { ...loose(r), times: 1 } });
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      [list[i], list[j]] = [list[j], list[i]];
    }
    const { x, truth } = session(list, r);
    z.minutes += x.length / 11025 / 60;
    const found = findIdeas(featuresOf(x));
    const heard = found.ideas.flatMap((g, k) => g.phrases.map((p) => ({ p, g: k, own: truth.find((t) => Math.abs(t.a - p.a) < 0.5 && p.last < t.b + 0.5 && p.last > t.b - 3.5) })));
    z.phrases += truth.length;
    z.phrasesFound += heard.length;
    z.phrasesRight += heard.filter((h) => h.own).length;
    for (let i = 0; i < heard.length; i++)
      for (let j = i + 1; j < heard.length; j++) {
        const [a, b] = [heard[i], heard[j]];
        if (!a.own || !b.own) continue;
        const together = a.g === b.g;
        if (a.own.idea === b.own.idea) {
          z.samePairs++;
          if (together) z.sameFound++;
        } else if (a.own.idea.replace('~', '') === b.own.idea.replace('~', '')) {
          z.near.pairs++;
          if (together) z.near.matched++;
        } else {
          z.diffPairs++;
          if (together) z.falseMatches++;
        }
      }
    for (const idea of ideas) {
      const times = truth.filter((t) => t.idea === idea.id).reduce((n, t) => n + t.times, 0);
      const groups = found.ideas.filter((_, k) => heard.some((h) => h.g === k && h.own?.idea === idea.id));
      if (times > 1) {
        z.repeated++;
        if (groups.some((g) => g.times > 1)) z.repeatedFound++;
        if (groups.length === 1 && groups[0].times === times) z.countRight++;
      } else {
        z.once++;
        if (groups.some((g) => g.times > 1) && !near) z.onceAsRepeated++;
      }
      for (const g of groups) {
        const rel = `${NAMES[(key + 9) % 12]}m`;
        z.key[g.key === null ? 'unsure' : g.key === NAMES[key] ? 'right' : g.key === rel ? 'relative' : 'wrong']++;
        const ratio = g.bpm === null ? 0 : g.bpm / idea.bpm;
        const like = (x: number) => Math.abs(ratio / x - 1) < 0.17; // (each playing is up to 15% off the idea's own tempo)
        z.tempo[g.bpm === null ? 'unsure' : like(1) ? 'right' : like(2) || like(0.5) ? 'octave' : 'wrong']++;
      }
    }
  }
  return z;
}

/** Common progressions in every key: is the key named, and is it right? */
function keys(): Score['key'] {
  const z = { right: 0, relative: 0, wrong: 0, unsure: 0 };
  const r = seeded(700);
  for (const { prog, home } of COMMON_PROGS)
    for (let key = 0; key < 12; key += 2) {
      const { x } = session([{ idea: strummed(key, prog, 84 + Math.round(r() * 40)), o: { jitter: 0.02 } }], r);
      const [k, major, minor] = [findIdeas(featuresOf(x)).ideas[0]?.key ?? null, NAMES[key], `${NAMES[(key + 9) % 12]}m`];
      const [truth, relative] = home ? [minor, major] : [major, minor];
      z[k === null ? 'unsure' : k === truth ? 'right' : k === relative ? 'relative' : 'wrong']++;
    }
  return z;
}

const pc = (a: number, b: number) => `${a}/${b} (${b ? ((100 * a) / b).toFixed(1) : '-'}%)`;
const say = (name: string, z: Score) =>
  [
    `${name}: ${z.minutes.toFixed(0)} minutes`,
    `  phrases cut right           ${pc(z.phrasesRight, z.phrases)}, ${z.phrasesFound} found`,
    `  same idea put together      ${pc(z.sameFound, z.samePairs)} of pairs`,
    `  different ideas, same key,`,
    `    put together by mistake   ${pc(z.falseMatches, z.diffPairs)} of pairs`,
    `  repeated ideas noticed      ${pc(z.repeatedFound, z.repeated)}; how many times exactly right ${pc(z.countRight, z.repeated)}`,
    `  played once, called repeated ${pc(z.onceAsRepeated, z.once)}`,
    `  key    right ${z.key.right}, its relative ${z.key.relative}, wrong ${z.key.wrong}, not sure ${z.key.unsure}`,
    `  tempo  right ${z.tempo.right}, half or double ${z.tempo.octave}, wrong ${z.tempo.wrong}, not sure ${z.tempo.unsure}`,
    ...(z.near.pairs ? [`  one chord of four changed: called the same ${pc(z.near.matched, z.near.pairs)}`] : []),
  ].join('\n');

const usual = (r: Rand): Loose => ({ tempo: 0.88 + r() * 0.24, jitter: 0.02, slips: 0.05 });
const rough = (r: Rand): Loose => ({ tempo: 0.85 + r() * 0.3, jitter: 0.045, slips: 0.12 });
const seeds = (from: number, n: number) => Array.from({ length: n }, (_, i) => from + i);

it('tells what was played again', () => {
  const tuned = run(seeds(1, 6), usual);
  const held = run(seeds(401, 10), usual);
  const messy = run(seeds(501, 6), rough);
  const near = run(seeds(601, 6), usual, true);
  const k = keys();
  const text = [say('Set the thresholds were set on', tuned), say('Held out', held), say('Held out, played roughly (12% of notes wrong or missing)', messy), say('Held out, with near twins', near), `Key of common progressions: right ${k.right}, its relative ${k.relative}, wrong ${k.wrong}, not sure ${k.unsure}`].join('\n\n');
  process.stdout.write(`\n${text}\n`);
  if (process.env.NOODLE_EVAL_OUT) writeFileSync(process.env.NOODLE_EVAL_OUT, text + '\n');
  expect(held.sameFound / held.samePairs).toBeGreaterThan(0.85);
  expect(held.falseMatches / held.diffPairs).toBeLessThan(0.02);
  expect(held.tempo.wrong).toBeLessThan(5);
  expect(k.wrong + k.relative).toBeLessThan(4);
});
