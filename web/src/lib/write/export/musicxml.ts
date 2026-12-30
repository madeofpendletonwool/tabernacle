// The arrangement as MusicXML 4.0 (partwise), for notation programs
// (MuseScore, Finale, Sibelius, Dorico): a part per pitched track (guitar
// with chord symbols and the words, each riff lane, bass, keys; drums are
// left out, notation programs differ too much on unpitched kits). Guitar
// parts carry their tuning (staff-details) and each note's string and fret,
// with the techniques MusicXML has (hammer-on, pull-off, slide, bend,
// vibrato, natural harmonic, dead notes as x noteheads, palm mute). Bars carry
// time signatures, tempo marks (in quarters a minute, as <sound> needs),
// section names as rehearsal marks, and a fermata on a held bar.

import { segmentBar, type Placed, type Seg } from '../../listen/alphatex';
import { cellFactor } from '../arrange/tempo';
import type { XBar, XSong, XTrack } from './song';

/** Divisions a quarter: every grid tick is a whole number of them (16 / den a tick). */
export const DIVISIONS = 48;

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const STEPS: [string, number][] = [
  ['C', 0],
  ['C', 1],
  ['D', 0],
  ['D', 1],
  ['E', 0],
  ['F', 0],
  ['F', 1],
  ['G', 0],
  ['G', 1],
  ['A', 0],
  ['A', 1],
  ['B', 0],
];
const TYPES: Record<number, string> = { 1: 'whole', 2: 'half', 4: 'quarter', 8: 'eighth', 16: '16th', 32: '32nd' };

function pitch(midi: number): string {
  const [step, alter] = STEPS[((midi % 12) + 12) % 12];
  return `<pitch><step>${step}</step>${alter ? `<alter>${alter}</alter>` : ''}<octave>${Math.floor(midi / 12) - 1}</octave></pitch>`;
}

const KINDS: [RegExp, string][] = [
  [/^$/, 'major'],
  [/^(m|min|-)$/, 'minor'],
  [/^7$/, 'dominant'],
  [/^(maj7|M7|Δ7?)$/, 'major-seventh'],
  [/^(m7|min7|-7)$/, 'minor-seventh'],
  [/^(dim|°|o)$/, 'diminished'],
  [/^(dim7|°7|o7)$/, 'diminished-seventh'],
  [/^(m7b5|ø7?)$/, 'half-diminished'],
  [/^(aug|\+)$/, 'augmented'],
  [/^6$/, 'major-sixth'],
  [/^m6$/, 'minor-sixth'],
  [/^9$/, 'dominant-ninth'],
  [/^maj9$/, 'major-ninth'],
  [/^m9$/, 'minor-ninth'],
  [/^11$/, 'dominant-11th'],
  [/^13$/, 'dominant-13th'],
  [/^sus4?$/, 'suspended-fourth'],
  [/^sus2$/, 'suspended-second'],
  [/^5$/, 'power'],
];

function stepAlter(s: string): string {
  const step = s[0].toUpperCase();
  const alter = s.slice(1).replace(/♯/g, '#').replace(/♭/g, 'b');
  const a = alter === '#' ? 1 : alter === 'b' ? -1 : 0;
  return `${step}</root-step>${a ? `<root-alter>${a}</root-alter>` : ''}`;
}

/** A chord symbol as <harmony> (root, kind with the written suffix as its text, bass). */
export function harmonyXml(name: string): string {
  const m = /^([A-G][#b♯♭]?)(.*?)(?:\/([A-G][#b♯♭]?))?$/.exec(name.trim());
  if (!m) return '';
  const [, root, suffix, bass] = m;
  const kind = KINDS.find(([re]) => re.test(suffix))?.[1] ?? 'other';
  let x = `<harmony><root><root-step>${stepAlter(root)}</root><kind text="${esc(suffix)}">${kind}</kind>`;
  if (bass) x += `<bass><bass-step>${stepAlter(bass).replace('</root-step>', '</bass-step>').replace(/root-alter/g, 'bass-alter')}</bass>`;
  return x + '</harmony>';
}

/** Quarter notes a minute for a bar's tempo (what <sound tempo> means). */
const quarters = (b: XBar, bpm: number) => 60 / (((cellFactor(b.ts) / bpm) * b.ts.den) / 4);

interface XmlNote {
  head: string[];
  tieStart?: boolean;
  tieStop?: boolean;
  notations: string[];
  technical: string[];
  tail: string[];
}

function noteXml(n: XmlNote): string {
  const nots = [...n.notations];
  if (n.tieStop) nots.unshift('<tied type="stop"/>');
  if (n.tieStart) nots.unshift('<tied type="start"/>');
  if (n.technical.length) nots.push(`<technical>${n.technical.join('')}</technical>`);
  const ties = (n.tieStop ? '<tie type="stop"/>' : '') + (n.tieStart ? '<tie type="start"/>' : '');
  // Order matters in MusicXML: pitch, duration, tie, voice, type, dot, time-modification, notehead, notations, lyric.
  const [p, dur, ...rest] = n.head;
  return `<note>${p}${dur}${ties}${rest.join('')}${nots.length ? `<notations>${nots.join('')}</notations>` : ''}${n.tail.join('')}</note>`;
}

function part(song: XSong, tr: XTrack, main: boolean): string {
  const out: (string | XmlNote)[] = [];
  const lastOn = new Map<number, XmlNote>();
  let lastTs = '';
  let lastBpm = -1;
  song.bars.forEach((b, bi) => {
    const k = 16 / b.ts.den;
    const m: (string | XmlNote)[] = [`<measure number="${bi + 1}">`];
    const ts = `${b.ts.num}/${b.ts.den}`;
    if (bi === 0 || ts !== lastTs) {
      const attrs = [bi === 0 ? `<divisions>${DIVISIONS}</divisions><key><fifths>0</fifths></key>` : '', `<time><beats>${b.ts.num}</beats><beat-type>${b.ts.den}</beat-type></time>`];
      if (bi === 0) {
        attrs.push(tr.kind === 'bass' ? '<clef><sign>F</sign><line>4</line><clef-octave-change>-1</clef-octave-change></clef>' : tr.tab ? '<clef><sign>G</sign><line>2</line><clef-octave-change>-1</clef-octave-change></clef>' : '<clef><sign>G</sign><line>2</line></clef>');
        if (tr.tab) {
          const lines = tr.tuning.map((t, i) => `<staff-tuning line="${i + 1}">${pitch(t).replace('<pitch>', '').replace('</pitch>', '').replace(/<(\/?)step>/g, '<$1tuning-step>').replace(/<(\/?)alter>/g, '<$1tuning-alter>').replace(/<(\/?)octave>/g, '<$1tuning-octave>')}</staff-tuning>`);
          attrs.push(`<staff-details><staff-lines>${tr.tuning.length}</staff-lines>${lines.join('')}${tr.capo ? `<capo>${tr.capo}</capo>` : ''}</staff-details>`);
        }
      }
      m.push(`<attributes>${attrs.join('')}</attributes>`);
      lastTs = ts;
    }
    if (b.marker) m.push(`<direction placement="above"><direction-type><rehearsal>${esc(b.marker)}</rehearsal></direction-type></direction>`);
    if (bi === 0 || Math.abs(b.bpm0 - lastBpm) > 0.05) {
      const q = Math.round(quarters(b, b.bpm0) * 100) / 100;
      m.push(`<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${Math.round(q)}</per-minute></metronome></direction-type><sound tempo="${q}"/></direction>`);
    }
    lastBpm = b.bpm0;
    const placed: Placed[] = tr.tab
      ? tr.bars[bi].filter((n) => n.string !== undefined && n.fret !== undefined).map((n) => ({ n, p: { string: n.string!, fret: n.fret! } }))
      : tr.bars[bi].map((n) => ({ n, p: { string: n.midi, fret: 0 } }));
    const segs: Seg[] = segmentBar(placed, b.ticks, b.ts.den);
    const chordAt = new Map<number, string[]>();
    const words = new Map<number, string[]>();
    if (main) {
      const segAt = (t: number) => segs.reduce((k, s, i) => (s.at <= t ? i : k), 0);
      for (const c of b.chords) chordAt.set(segAt(c.tick), [...(chordAt.get(segAt(c.tick)) ?? []), c.name]);
      for (const l of b.lyrics) words.set(segAt(l.tick), [...(words.get(segAt(l.tick)) ?? []), l.text]);
    }
    segs.forEach((s, si) => {
      // Tempo changing through the bar: a mark on each beat starting a cell.
      if (si > 0 && s.at % 12 === 0 && Math.abs(b.bpm1 - b.bpm0) > 0.05) {
        const q = Math.round(quarters(b, b.bpm0 + ((b.bpm1 - b.bpm0) * s.at) / b.ticks) * 100) / 100;
        m.push(`<direction><direction-type><words>rit.</words></direction-type><sound tempo="${q}"/></direction>`);
      }
      for (const c of chordAt.get(si) ?? []) m.push(harmonyXml(c));
      const dur = `<duration>${Math.round(s.v.ticks * k)}</duration>`;
      const value = `<voice>1</voice><type>${TYPES[s.v.dur] ?? 'quarter'}</type>${s.v.dot ? '<dot/>' : ''}${s.v.tuplet ? '<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>' : ''}`;
      const lyric = words.get(si)?.length ? `<lyric number="1"><syllabic>single</syllabic><text>${esc(words.get(si)!.join(' '))}</text></lyric>` : '';
      const fermata = si === 0 && b.hold && main ? '<fermata type="upright"/>' : '';
      if (!s.notes.length) {
        m.push(`<note><rest/>${dur}${value}${fermata ? `<notations>${fermata}</notations>` : ''}</note>`);
        return;
      }
      s.notes.forEach((x, ni) => {
        const n = x.n;
        const t = n.tech ?? [];
        const xn: XmlNote = { head: [(ni ? '<chord/>' : '') + pitch(n.midi), dur, value + (t.includes('x') ? '<notehead>x</notehead>' : '')], notations: [], technical: [], tail: [] };
        if (ni === 0 && fermata) xn.notations.push(fermata);
        if (tr.tab) xn.technical.push(`<string>${x.p.string}</string><fret>${x.p.fret}</fret>`);
        if (t.includes('h')) xn.technical.push('<hammer-on type="start">H</hammer-on>');
        if (t.includes('p')) xn.technical.push('<pull-off type="start">P</pull-off>');
        if (t.includes('b')) xn.technical.push(`<bend><bend-alter>${n.bend || 2}</bend-alter></bend>`);
        if (t.includes('r')) xn.technical.push(`<bend><bend-alter>${-(n.bend || 2)}</bend-alter><release/></bend>`);
        if (t.includes('<>')) xn.technical.push('<harmonic><natural/></harmonic>');
        if (t.includes('pm')) xn.technical.push('<other-technical>P.M.</other-technical>');
        if (t.includes('/') || t.includes('\\')) xn.notations.push('<slide type="start" line-type="solid"/>');
        if (t.includes('~')) xn.notations.push('<ornaments><wavy-line type="start"/></ornaments>');
        if (n.tie) {
          const prev = lastOn.get(tr.tab ? x.p.string : n.midi);
          if (prev) {
            prev.tieStart = true;
            xn.tieStop = true;
          }
        }
        if (ni === 0 && lyric) xn.tail.push(lyric);
        lastOn.set(tr.tab ? x.p.string : n.midi, xn);
        m.push(xn);
      });
    });
    m.push('</measure>');
    out.push(...m);
  });
  // Notes are written last (a tie start is known only when its stop is reached).
  return out.map((x) => (typeof x === 'string' ? x : noteXml(x))).join('\n');
}

export function writeMusicXml(song: XSong): string {
  const tracks = song.tracks.filter((t) => t.kind !== 'drums');
  const list = tracks
    .map((t, i) => `<score-part id="P${i + 1}"><part-name>${esc(t.name)}</part-name><score-instrument id="P${i + 1}-I1"><instrument-name>${esc(t.name)}</instrument-name></score-instrument><midi-instrument id="P${i + 1}-I1"><midi-channel>${t.channel + 1}</midi-channel><midi-program>${t.program + 1}</midi-program></midi-instrument></score-part>`)
    .join('\n');
  const parts = tracks.map((t, i) => `<part id="P${i + 1}">\n${part(song, t, i === 0)}\n</part>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">
<score-partwise version="4.0">
<work><work-title>${esc(song.title)}</work-title></work>
${song.artist ? `<identification><creator type="composer">${esc(song.artist)}</creator></identification>\n` : ''}<part-list>
${list}
</part-list>
${parts}
</score-partwise>
`;
}
