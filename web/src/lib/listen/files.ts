// Listen's page-side extras: what it heard played back with the app's own
// voices (the "B" of A/B), and a riff saved as MIDI, alphaTex or Guitar Pro 7.

import { renderNote, type Timbre } from '../audio/synth';
import { loadAlphaTab } from '../score/engine';
import type { Riff } from '../write/types';
import { riffToAlphaTex } from './alphatex';
import { riffMidiNotes, writeMidi } from './midi';
import { playNotes } from '../write/jam/plan';
import type { HeardNote } from './types';

/** Notes (seconds) rendered into a buffer: each stops (40 ms release) when it ends. */
export function renderHeard(ctx: BaseAudioContext, notes: HeardNote[], timbre: Timbre, seconds: number): AudioBuffer {
  const sr = ctx.sampleRate;
  const len = Math.max(1, Math.ceil((seconds + 1) * sr));
  const buf = ctx.createBuffer(1, len, sr);
  const out = buf.getChannelData(0);
  const cache = new Map<number, Float32Array>();
  for (const n of notes) {
    let s = cache.get(n.midi);
    if (!s) cache.set(n.midi, (s = renderNote(sr, n.midi, timbre)));
    const a = Math.round(n.t * sr);
    const keep = Math.min(s.length, Math.round((n.d + 0.04) * sr));
    const rel = Math.round(0.04 * sr);
    const g = 0.25 * (0.3 + 0.7 * n.vel);
    for (let i = 0; i < keep && a + i < len; i++) {
      const fade = i > keep - rel ? (keep - i) / rel : 1;
      if (a + i >= 0) out[a + i] += s[i] * g * fade;
    }
  }
  let peak = 0;
  for (const v of out) peak = Math.max(peak, Math.abs(v));
  if (peak > 0.95) for (let i = 0; i < len; i++) out[i] *= 0.95 / peak;
  return buf;
}

export const GM_PROGRAM = { guitar: 25, bass: 33 } as const;

export function riffMidi(r: Riff, bpm: number, name: string): Blob {
  // As played: ties joined, dead and muted notes short.
  const notes = playNotes(r).map((n) => ({ start: n.tick, dur: n.dur, midi: n.midi, vel: n.vel }));
  const bytes = writeMidi(riffMidiNotes(notes, r.den), { bpm, num: r.cells, den: r.den, program: GM_PROGRAM[r.inst], name });
  return new Blob([bytes as BlobPart], { type: 'audio/midi' });
}

export function riffTex(r: Riff, bpm: number, title: string): Blob {
  return new Blob([riffToAlphaTex(r, { title, bpm, num: r.cells }) + '\n'], { type: 'text/plain' });
}

/** Guitar Pro 7 (.gp), through alphaTab's importer and exporter (its chunk loads first). */
export async function riffGp7(r: Riff, bpm: number, title: string): Promise<Blob> {
  const at = await loadAlphaTab();
  const settings = new at.Settings();
  const imp = new at.importer.AlphaTexImporter();
  imp.initFromString(riffToAlphaTex(r, { title, bpm, num: r.cells }), settings);
  const bytes = new at.exporter.Gp7Exporter().export(imp.readScore(), settings);
  return new Blob([bytes as BlobPart], { type: 'application/octet-stream' });
}

export function saveFile(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name.replace(/[\\/:*?"<>|]+/g, '').trim() || 'riff';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
