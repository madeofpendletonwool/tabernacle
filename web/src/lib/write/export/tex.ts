// The arrangement as alphaTex, for alphaTab: the Guitar Pro 7 export goes
// through it (alphaTab reads it into its score model, its Gp7Exporter writes
// the file), and the Arrange view's score preview draws it. One track per
// part (tab and standard notation for the guitars and bass, notation for
// keys, a GM drum staff). Every bar carries its time signature and tempo
// where they change, the section markers, the chord names (on the first
// track, where they change) and the words (lyrics on the first track's
// beats); a held bar gets a fermata, a gradual change a tempo on each beat
// that starts a cell (alphaTex has no linear tempo ramps).

import { segmentBar, segsToTex, texNote, texPitch, texString, type Placed, type Seg } from '../../listen/alphatex';
import type { XSong, XTrack } from './song';

const fmt = (b: number) => String(Math.round(b * 10) / 10);

function placed(tr: XTrack, notes: XTrack['bars'][number], barTicks: number): Placed[] {
  if (tr.tab) return notes.filter((n) => n.string !== undefined && n.fret !== undefined).map((n) => ({ n, p: { string: n.string!, fret: n.fret! } }));
  // Notation and drums: the pitch stands in for the string (one of each a beat).
  // Drums ring until the next hit (no rests between them).
  return notes.map((n) => ({ n: tr.kind === 'drums' ? { ...n, dur: barTicks } : n, p: { string: n.midi, fret: 0 } }));
}

/** The segment holding a tick (the last starting at or before it). */
const segAt = (segs: Seg[], tick: number) => {
  let k = 0;
  for (let i = 0; i < segs.length; i++) if (segs[i].at <= tick) k = i;
  return k;
};

export function songToAlphaTex(song: XSong): string {
  const out: string[] = [`\\title ${texString(song.title)}`];
  if (song.artist) out.push(`\\artist ${texString(song.artist)}`);
  out.push(`\\tempo ${fmt(song.bars[0]?.bpm0 ?? song.bpm)}`, '.');
  song.tracks.forEach((tr, ti) => {
    out.push(`\\track ${texString(tr.name)}`);
    if (tr.kind === 'drums') out.push('\\instrument percussion');
    else out.push(`\\instrument ${tr.program}`);
    if (tr.tab) {
      out.push('\\staff {score tabs}');
      out.push(`\\tuning (${[...tr.tuning].reverse().map(texPitch).join(' ')})`);
      if (tr.capo) out.push(`\\capo ${tr.capo}`);
    } else if (tr.kind !== 'drums') out.push('\\staff {score}');
    let lastTs = '';
    let lastBpm = -1;
    const bars = song.bars.map((b, bi) => {
      const head: string[] = [];
      const ts = `${b.ts.num} ${b.ts.den}`;
      if (ts !== lastTs) head.push(`\\ts ${ts}`);
      lastTs = ts;
      // Tempo belongs to the bar (all tracks): written on the first track only.
      if (ti === 0 && bi > 0 && Math.abs(b.bpm0 - lastBpm) > 0.05) head.push(`\\tempo ${fmt(b.bpm0)}`);
      if (b.marker) head.push(`\\section ${texString(b.marker)}`);
      const segs = segmentBar(placed(tr, tr.bars[bi], b.ticks), b.ticks, b.ts.den);
      const fx = new Map<number, string[]>();
      const add = (k: number, s: string) => fx.set(k, [...(fx.get(k) ?? []), s]);
      if (ti === 0) {
        for (const c of b.chords) add(segAt(segs, c.tick), `ch ${texString(c.name)}`);
        const words = new Map<number, string[]>();
        for (const l of b.lyrics) {
          const k = segAt(segs, l.tick);
          words.set(k, [...(words.get(k) ?? []), l.text]);
        }
        for (const [k, ws] of words) add(k, `lyrics ${texString(ws.join(' '))}`);
        if (b.hold) add(0, 'fermata medium 4');
      }
      // A gradual change: the tempo on each beat starting a cell.
      if (ti === 0 && Math.abs(b.bpm1 - b.bpm0) > 0.05)
        segs.forEach((s, k) => {
          if (k > 0 && s.at % 12 === 0) {
            const bpm = b.bpm0 + ((b.bpm1 - b.bpm0) * s.at) / b.ticks;
            add(k, `tempo ${fmt(bpm)}`);
          }
        });
      lastBpm = b.bpm1;
      const note = tr.tab ? (x: Placed) => texNote(x.n, x.p) : tr.kind === 'drums' ? (x: Placed) => String(x.n.midi) : (x: Placed) => texPitch(x.n.midi);
      return (head.length ? head.join(' ') + ' ' : '') + segsToTex(segs, (_, k) => fx.get(k) ?? [], note);
    });
    out.push(bars.join(' |\n'));
  });
  return out.join('\n');
}
