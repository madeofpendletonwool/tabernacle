import { mkdirSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { draftContent } from '../content';
import { demoSource } from './demo.fixture';
import { midiSeconds, PPQ, readMidi, writeSongMidi } from './midi';
import { harmonyXml, writeMusicXml } from './musicxml';
import { buildExport, GM_DRUMS } from './song';
import { songToAlphaTex } from './tex';

const song = buildExport(demoSource);

/** Set EXPORT_DEMO=dir to write the demo files there. */
const out = process.env.EXPORT_DEMO;
if (out) {
  mkdirSync(out, { recursive: true });
  writeFileSync(`${out}/River Lights.json`, JSON.stringify(demoSource, null, 1));
}

async function alphaTab() {
  const at = await import('@coderline/alphatab');
  return { at, settings: new at.Settings() };
}

describe('the arrangement for export', () => {
  it('has the bars as played, a track per part, the markers, chords and words', () => {
    // intro 2, verse 4, chorus 4, verse 4, chorus ×2 8, bridge 4, chorus 4, outro 2
    expect(song.bars.length).toBe(32);
    expect(song.tracks.map((t) => t.name)).toEqual(['Guitar', 'Lead', 'Bass', 'Keys', 'Drums']);
    expect(song.bars.filter((b) => b.marker).map((b) => b.marker)).toEqual(['Intro', 'Verse', 'Chorus', 'Verse', 'Chorus ×2', 'Bridge', 'Chorus (last)', 'Coda: Outro']);
    expect(song.bars[26].chords[0].name).toBe('D'); // the last chorus up a tone
    expect(song.bars.flatMap((b) => b.lyrics).length).toBeGreaterThan(20);
    // The lead riff keeps its frets and techniques.
    expect(song.tracks[1].bars[0].map((n) => `${n.string}:${n.fret}${n.tech?.join('') ?? ''}${n.tie ? 't' : ''}`)).toEqual(['1:5h', '1:7', '2:10b', '2:10t', '6:0pm', '6:0pm']);
    // The verse plays its bass riff, as tabbed.
    expect(song.tracks[2].bars[2].map((n) => n.fret)).toEqual([3, 3, 0, 2]);
    expect(song.bars[31].hold).toBe(true);
  });

  it('song text follows the arrangement', () => {
    const text = draftContent(demoSource.structure);
    expect(text).toContain('[Chorus x2]');
    expect(text).toContain('(In 3/4)');
    expect(text).toContain('(Up 2 semitones)');
    expect(text).toContain('(Hold the last chord)');
    expect(text).toContain('(Lead)\n[tab]');
  });
});

describe('MIDI', () => {
  const bytes = writeSongMidi(song);
  if (out) writeFileSync(`${out}/River Lights.mid`, bytes);
  const m = readMidi(bytes);

  it('format 1: a conductor track and a track per part, drums on channel 10', () => {
    expect(m.format).toBe(1);
    expect(m.ppq).toBe(PPQ);
    expect(m.tracks.length).toBe(1 + song.tracks.length);
    const names = m.tracks.slice(1).map((t) => t.find((e) => e.type === 'name')?.text);
    expect(names).toEqual(['Guitar', 'Lead', 'Bass', 'Keys', 'Drums']);
    const drums = m.tracks[5];
    const ons = drums.filter((e) => e.type === 'on');
    expect(ons.every((e) => e.ch === 9)).toBe(true);
    expect(ons.some((e) => e.note === GM_DRUMS.kick)).toBe(true);
    expect(ons.some((e) => e.note === GM_DRUMS.snare)).toBe(true);
    expect(m.tracks[3].find((e) => e.type === 'program')?.program).toBe(33);
  });

  it('carries the tempo map, the time signatures, markers and lyrics', () => {
    const c = m.tracks[0];
    expect(c.filter((e) => e.type === 'ts').map((e) => `${e.num}/${e.den}`)).toEqual(['4/4', '3/4', '4/4', '6/8']);
    expect(c.filter((e) => e.type === 'marker').map((e) => e.text)).toContain('Chorus (last)');
    expect(m.tracks[1].filter((e) => e.type === 'lyric').length).toBeGreaterThan(20);
    // Where every bar starts, in seconds, is where the tempo map puts it (to a millisecond).
    let tick = 0;
    for (let i = 0; i < song.bars.length; i++) {
      expect(midiSeconds(m, tick)).toBeCloseTo(song.map.secondsAt(i), 2);
      tick += (song.bars[i].ticks * PPQ * 4) / song.bars[i].ts.den / 12;
    }
    expect(midiSeconds(m, tick)).toBeCloseTo(song.map.total, 2);
  });

  it('notes on and off pair up, ties join', () => {
    for (const t of m.tracks.slice(1)) {
      const on = t.filter((e) => e.type === 'on').length;
      const off = t.filter((e) => e.type === 'off').length;
      expect(on).toBe(off);
    }
    // The tied bend in the lead: one note of 24 grid ticks (two beats, 960 MIDI ticks).
    const lead = m.tracks[2];
    const first = lead.find((e) => e.type === 'on' && e.note === 69 && e.t === 480)!;
    const off = lead.find((e) => e.type === 'off' && e.note === 69 && e.t > first.t)!;
    expect(off.t - first.t).toBe(960);
  });
});

describe('Guitar Pro 7 (alphaTex → alphaTab → Gp7Exporter), read back', () => {
  it('keeps the tracks, sections, chords, words, meters, tempo and techniques', async () => {
    const { at, settings } = await alphaTab();
    const tex = songToAlphaTex(song);
    const imp = new at.importer.AlphaTexImporter();
    imp.initFromString(tex, settings);
    const score = imp.readScore();
    const gp = new at.exporter.Gp7Exporter().export(score, settings);
    if (out) writeFileSync(`${out}/River Lights.gp`, gp);
    const back = at.importer.ScoreLoader.loadScoreFromBytes(gp, settings);
    expect(back.tracks.map((t) => t.name)).toEqual(['Guitar', 'Lead', 'Bass', 'Keys', 'Drums']);
    expect(back.masterBars.length).toBe(32);
    expect(back.masterBars.filter((b) => b.section).map((b) => b.section!.text)).toEqual(song.bars.filter((b) => b.marker).map((b) => b.marker));
    expect(back.masterBars.map((b) => `${b.timeSignatureNumerator}/${b.timeSignatureDenominator}`)[22]).toBe('3/4');
    expect(back.masterBars[30].timeSignatureDenominator).toBe(8);
    expect(back.tracks[4].staves[0].isPercussion).toBe(true);
    const tempos = back.masterBars.flatMap((b) => b.tempoAutomations.map((a) => Math.round(a.value)));
    expect(tempos).toContain(104);
    expect(tempos).toContain(96);
    expect(tempos).toContain(60);
    expect(back.masterBars[31].fermata?.size ?? 0).toBeGreaterThan(0);
    const beats = back.tracks[0].staves[0].bars.flatMap((b) => b.voices[0].beats);
    const chordNames = beats.filter((b) => b.chordId).map((b) => b.chord?.name);
    expect(chordNames.slice(0, 3)).toEqual(['G', 'C', 'D']);
    expect(chordNames).toContain('D/F#');
    expect(beats.filter((b) => b.lyrics?.length).length).toBeGreaterThan(10);
    const lead = back.tracks[1].staves[0];
    const leadNotes = lead.bars.flatMap((b) => b.voices[0].beats.flatMap((x) => x.notes));
    expect(leadNotes.some((n) => n.isHammerPullOrigin)).toBe(true);
    expect(leadNotes.some((n) => n.hasBend)).toBe(true);
    expect(leadNotes.some((n) => n.isTieDestination)).toBe(true);
    expect(leadNotes.some((n) => n.isPalmMute)).toBe(true);
    expect(leadNotes.some((n) => n.vibrato !== 0)).toBe(true);
    expect(leadNotes.some((n) => n.harmonicType !== 0)).toBe(true);
    // Tab positions as written (alphaTab counts strings from the low one).
    const n0 = lead.bars[0].voices[0].beats[0].notes[0];
    expect([lead.tuning.length - n0.string + 1, n0.fret]).toEqual([1, 5]);
  });
});

describe('MusicXML, read back by alphaTab', () => {
  it('writes chord symbols', () => {
    expect(harmonyXml('F#m7')).toBe('<harmony><root><root-step>F</root-step><root-alter>1</root-alter></root><kind text="m7">minor-seventh</kind></harmony>');
    expect(harmonyXml('D/F#')).toContain('<bass><bass-step>F</bass-step><bass-alter>1</bass-alter></bass>');
  });

  it('keeps the parts, bars, meters, tempo, sections, harmony, lyrics and tab', async () => {
    const { at, settings } = await alphaTab();
    const xml = writeMusicXml(song);
    if (out) writeFileSync(`${out}/River Lights.musicxml`, xml);
    const back = at.importer.ScoreLoader.loadScoreFromBytes(new TextEncoder().encode(xml), settings);
    expect(back.tracks.map((t) => t.name)).toEqual(['Guitar', 'Lead', 'Bass', 'Keys']);
    expect(back.masterBars.length).toBe(32);
    expect(back.masterBars[22].timeSignatureNumerator).toBe(3);
    expect(back.masterBars[30].timeSignatureDenominator).toBe(8);
    // alphaTab keeps a rehearsal mark as the section's marker.
    expect(back.masterBars.filter((b) => b.section).map((b) => b.section!.marker || b.section!.text)).toContain('Chorus (last)');
    const tempos = back.masterBars.flatMap((b) => b.tempoAutomations.map((a) => Math.round(a.value)));
    expect(tempos[0]).toBe(100);
    expect(tempos).toContain(104);
    const beats = back.tracks[0].staves[0].bars.flatMap((b) => b.voices[0].beats);
    expect(beats.filter((b) => b.chordId).map((b) => b.chord?.name).slice(0, 2)).toEqual(['G', 'C']);
    expect(beats.filter((b) => b.lyrics?.some(Boolean)).length).toBeGreaterThan(10);
    const lead = back.tracks[1].staves[0];
    expect(lead.tuning.length).toBe(6);
    const n0 = lead.bars[0].voices[0].beats[0].notes[0];
    expect(n0.fret).toBe(5);
    const leadNotes = lead.bars.flatMap((b) => b.voices[0].beats.flatMap((x) => x.notes));
    expect(leadNotes.some((n) => n.isHammerPullOrigin)).toBe(true);
    expect(leadNotes.some((n) => n.isTieDestination)).toBe(true);
  });
});
