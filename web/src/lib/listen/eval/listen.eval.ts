// The Listen evaluation: each case rendered, heard by the real engine (the
// worker's analyze(), the note model on TensorFlow.js WebAssembly in Node),
// put on a grid and named, and scored. Prints a table; fails if a case
// falls well below the baseline (baseline.json). Run: npm run eval:listen.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseTimeSig } from '../../strum';
import { encodeWav } from '../../write/jam/wav';
import { analyze, type PolyEngine } from '../analyze';
import { secondsMidiNotes, writeMidi } from '../midi';
import { inferPoly, loadPolyModelFrom } from '../poly';
import { ticksToSeconds } from '../quantize';
import { buildResult } from '../result';
import type { Analysis } from '../types';
import { CASES, type EvalCase } from './cases';
import { chordKey, chordRoot, noteScore, tempoError } from './metrics';
import { SR } from './render';
import baseline from './baseline.json';

const NM = join(process.cwd(), 'node_modules');
const OUT = process.env.LISTEN_EVAL_OUT;

let engine: Promise<PolyEngine> | null = null;
function poly(): Promise<PolyEngine> {
  engine ??= (async () => {
    const dir = join(NM, '@spotify/basic-pitch/model');
    const json = JSON.parse(readFileSync(join(dir, 'model.json'), 'utf8'));
    const w = readFileSync(join(dir, 'group1-shard1of1.bin'));
    const backend = await loadPolyModelFrom(json, w.buffer.slice(w.byteOffset, w.byteOffset + w.byteLength) as ArrayBuffer, 'wasm', join(NM, '@tensorflow/tfjs-backend-wasm/dist') + '/');
    return { backend, infer: inferPoly };
  })();
  return engine;
}

interface Row {
  id: string;
  name: string;
  mode: string;
  expect: string;
  precision: number;
  recall: number;
  f1: number;
  chordExact: number | null;
  chordRoot: number | null;
  tempoTrue: number;
  tempoFound: number;
  tempoErr: string;
  seconds: number;
  ms: number;
  inferMs: number;
}

/** The chord the result has sounding at a time (seconds), from the click's grid. */
function chordAt(beats: string[], t: number, origin: number, beatSec: number): string {
  const i = Math.floor((t - origin) / beatSec);
  for (let k = Math.min(i, beats.length - 1); k >= 0; k--) if (beats[k]) return beats[k];
  return '';
}

async function run(c: EvalCase): Promise<Row> {
  const audio = c.render();
  const seconds = audio.length / SR;
  if (OUT) writeFileSync(join(OUT, `${c.id}.wav`), Buffer.from(encodeWav({ numberOfChannels: 1, sampleRate: SR, length: audio.length, getChannelData: () => audio })));
  const t0 = performance.now();
  // As heard without a click (tempo estimated), Auto choosing the mode.
  const a: Analysis = await analyze({ audio: audio.slice(), sampleRate: SR, mode: c.mode, minHz: c.minHz, maxHz: c.maxHz }, { poly });
  const ms = performance.now() - t0;
  const notes = noteScore(c.notes, a.notes);
  if (process.env.LISTEN_EVAL_DEBUG === c.id) {
    const fmt = (n: { t: number; d: number; midi: number; vel: number }) => `${n.t.toFixed(3)}+${n.d.toFixed(2)} ${n.midi} v${n.vel.toFixed(2)}`;
    console.log('TRUTH\n' + [...c.notes].sort((x, y) => x.t - y.t).map(fmt).join('\n'));
    console.log('HEARD\n' + a.notes.map(fmt).join('\n'));
  }
  const tempo = tempoError(a.tempo.bpm, c.bpm);
  if (OUT) {
    const midi = writeMidi(secondsMidiNotes(a.notes, 120), { bpm: 120, program: c.inst === 'bass' ? 33 : 25, name: c.name });
    writeFileSync(join(OUT, `${c.id}.heard.mid`), midi);
  }
  let chordExact: number | null = null;
  let chordRootAcc: number | null = null;
  if (c.chords.length) {
    // Chords on the click's grid (recorded with count-in and click: the grid is known), downbeat at the first note.
    const ts = parseTimeSig(c.timeSig);
    const first = Math.min(...c.notes.map((n) => n.t));
    const withClick: Analysis = { ...a, tempo: { bpm: c.bpm, phase: first, confidence: 1, source: 'click' } };
    const r = buildResult(withClick, { bpm: c.bpm, origin: null, ts, div: '8', swing: false, strictness: 1, rate: 'half', simple: false, inst: c.inst, tuning: c.tuning, capo: 0 });
    const beatSec = 60 / c.bpm;
    const barSec = beatSec * ts.num;
    let exact = 0;
    let root = 0;
    c.chords.forEach((truth, bar) => {
      // The chord heard most across the bar (sampled at each beat's middle).
      const votes = new Map<string, number>();
      for (let k = 0; k < ts.num; k++) {
        const name = chordAt(r.beats, first + bar * barSec + (k + 0.5) * beatSec, r.grid.origin, beatSec);
        votes.set(name, (votes.get(name) ?? 0) + 1);
      }
      const top = [...votes.entries()].sort((x, y) => y[1] - x[1])[0]?.[0] ?? '';
      if (top && chordKey(top) === chordKey(truth)) exact++;
      if (top && chordRoot(top) === chordRoot(truth)) root++;
    });
    chordExact = exact / c.chords.length;
    chordRootAcc = root / c.chords.length;
    expect(ticksToSeconds(0, r.grid)).toBeCloseTo(r.grid.origin);
  }
  return {
    id: c.id,
    name: c.name,
    mode: a.mode,
    expect: c.expectMode,
    precision: notes.precision,
    recall: notes.recall,
    f1: notes.f1,
    chordExact,
    chordRoot: chordRootAcc,
    tempoTrue: c.bpm,
    tempoFound: a.tempo.bpm,
    tempoErr: tempo.pct.toFixed(1) + '%' + (tempo.octave ? ` (${tempo.octave})` : ''),
    seconds,
    ms,
    inferMs: a.timings.inference ?? 0,
  };
}

const pct = (v: number | null) => (v === null ? '–' : `${Math.round(v * 100)}%`);

describe('Listen evaluation', () => {
  it('hears the synthesized clips', async () => {
    if (OUT) mkdirSync(OUT, { recursive: true });
    const rows: Row[] = [];
    for (const c of CASES) rows.push(await run(c));
    const table = [
      '| Case | Mode (expected) | Notes P / R / F1 | Chords per bar (exact / root) | Tempo (true → heard, error) | Clip | Analysis (Node, WASM) |',
      '| --- | --- | --- | --- | --- | --- | --- |',
      ...rows.map(
        (r) =>
          `| ${r.name} | ${r.mode}${r.mode === r.expect ? '' : ` (${r.expect}!)`} | ${pct(r.precision)} / ${pct(r.recall)} / ${pct(r.f1)} | ${pct(r.chordExact)} / ${pct(r.chordRoot)} | ${r.tempoTrue} → ${r.tempoFound.toFixed(1)}, ${r.tempoErr} | ${r.seconds.toFixed(1)} s | ${Math.round(r.ms)} ms |`,
      ),
    ].join('\n');
    console.log('\n' + table + '\n');
    if (OUT) {
      writeFileSync(join(OUT, 'eval.md'), table + '\n');
      writeFileSync(join(OUT, 'eval.json'), JSON.stringify(rows, null, 2));
    }
    // Regression guard: nothing much worse than the baseline.
    for (const r of rows) {
      const b = (baseline as Record<string, { f1: number; chords?: number }>)[r.id];
      if (!b) continue;
      expect(r.f1, `${r.id} note F1`).toBeGreaterThanOrEqual(b.f1 - 0.08);
      if (b.chords !== undefined && r.chordExact !== null) expect(r.chordExact, `${r.id} chords`).toBeGreaterThanOrEqual(b.chords - 0.13);
      expect(r.mode, `${r.id} mode`).toBe(r.expect);
    }
  });
});
