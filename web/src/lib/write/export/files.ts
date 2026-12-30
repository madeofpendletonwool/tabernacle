// The arrangement as files, in the browser: MIDI, Guitar Pro 7 (alphaTab's
// chunk loads first), MusicXML and alphaTex. The WAV is the jam's own
// bounce (renderJamWav), which plays the same tempo map.

import { loadAlphaTab } from '../../score/engine';
import { writeSongMidi } from './midi';
import { writeMusicXml } from './musicxml';
import { buildExport, fileTitle, type ExportSource } from './song';
import { songToAlphaTex } from './tex';

export type ExportKind = 'mid' | 'gp' | 'musicxml' | 'atex';

export const EXPORTS: { kind: ExportKind; label: string; note: string }[] = [
  { kind: 'mid', label: 'MIDI', note: 'Every part on its own track, drums on channel 10, the tempo map, markers and words' },
  { kind: 'gp', label: 'Guitar Pro 7', note: 'Tab and notation for each part, chord names, sections and words' },
  { kind: 'musicxml', label: 'MusicXML', note: 'For notation programs: chord symbols, words, tab' },
  { kind: 'atex', label: 'alphaTex', note: 'The score as text' },
];

export async function exportArrangement(src: ExportSource, kind: ExportKind): Promise<{ blob: Blob; name: string }> {
  const song = buildExport(src);
  const base = fileTitle(src.title);
  switch (kind) {
    case 'mid':
      return { blob: new Blob([writeSongMidi(song) as BlobPart], { type: 'audio/midi' }), name: `${base}.mid` };
    case 'musicxml':
      return { blob: new Blob([writeMusicXml(song)], { type: 'application/vnd.recordare.musicxml+xml' }), name: `${base}.musicxml` };
    case 'atex':
      return { blob: new Blob([songToAlphaTex(song) + '\n'], { type: 'text/plain' }), name: `${base}.atex` };
    case 'gp': {
      const at = await loadAlphaTab();
      const settings = new at.Settings();
      const imp = new at.importer.AlphaTexImporter();
      imp.initFromString(songToAlphaTex(song), settings);
      const bytes = new at.exporter.Gp7Exporter().export(imp.readScore(), settings);
      return { blob: new Blob([bytes as BlobPart], { type: 'application/octet-stream' }), name: `${base}.gp` };
    }
  }
}

export function download(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
