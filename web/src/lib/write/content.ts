// A draft's song text, made from its structure: the same UG markup as any
// song ([Verse], [ch]G[/ch]), so the reader, stage mode, print and band
// mode show a draft like any other song. Mirrors draftContent in drafts.go
// and arrange.go (the server makes it on every save; this one is for edits
// made offline); testdata/draft-content.json keeps the two in step.

import { kindLabel, migrateStructure, type ArrangeItem, type DraftStructure, type LyricChord, type LyricLine, type Riff, type RiffNote, type Section } from './types';

export function sectionLabel(s: Section): string {
  return s.name || kindLabel(s.kind);
}

/** An arrangement item resolved: the section, the one whose chords and words it plays, how many times. */
export interface PlayedItem {
  item: ArrangeItem;
  /** Index of the item in the arrangement (or of the section, without one). */
  index: number;
  sec: Section;
  src: Section;
  repeat: number;
}

/** The song as played: the arrangement, or every section once in order. */
export function played(st: DraftStructure): PlayedItem[] {
  const byId = new Map(st.sections.map((s) => [s.id, s]));
  const items: ArrangeItem[] = st.arrangement?.length ? st.arrangement : st.sections.map((s) => ({ id: s.id, section: s.id }));
  const out: PlayedItem[] = [];
  items.forEach((item, index) => {
    const sec = byId.get(item.section);
    if (!sec) return;
    const src = (sec.of && byId.get(sec.of)) || sec;
    out.push({ item, index, sec, src, repeat: item.repeat || Math.max(1, sec.repeat || 1) });
  });
  return out;
}

export function draftContent(structure: DraftStructure): string {
  const st = migrateStructure(structure);
  if (st.arrangement?.length) return arrangedContent(st);
  const lines: string[] = [];
  played(st).forEach((p, i) => {
    let label = sectionLabel(p.sec);
    if (p.repeat > 1) label += ' x' + p.repeat;
    if (i > 0) lines.push('');
    lines.push('[' + label + ']');
    lines.push(...sectionBody(p.sec, p.src, 0, false));
  });
  return lines.join('\n').replace(/[\n ]+$/, '');
}

/**
 * Sections in the order played. The first time a section is played (in a
 * key) its chords, words and tab are written out; after that only its
 * heading and what's different, as UG chord sheets do.
 */
export function arrangedContent(st: DraftStructure): string {
  const lines: string[] = [];
  const written = new Set<string>();
  played(st).forEach((p, i) => {
    const it = p.item;
    let label = sectionLabel(p.sec);
    if (it.label) label += ' (' + it.label + ')';
    if (p.repeat > 1) label += ' x' + p.repeat;
    if (i > 0) lines.push('');
    lines.push('[' + label + ']');
    const cues = itemCues(it);
    lines.push(...cues);
    const key = p.src.id + '@' + (it.transpose ?? 0);
    if (written.has(key)) return;
    written.add(key);
    lines.push(...sectionBody(p.sec, p.src, it.transpose ?? 0, cues.length > 0));
  });
  return lines.join('\n').replace(/[\n ]+$/, '');
}

/** What's different this time, a line each. */
export function itemCues(it: ArrangeItem): string[] {
  const out: string[] = [];
  if (it.coda) out.push('(Coda)');
  if (it.ts) out.push(`(In ${it.ts})`);
  if (it.tempo) out.push(`(Tempo ${fmtBpm(it.tempo)})`);
  const t = it.transpose ?? 0;
  if (t) {
    const n = Math.abs(t);
    out.push(`(${t < 0 ? 'Down' : 'Up'} ${n} semitone${n === 1 ? '' : 's'})`);
  }
  if (it.ramp) out.push(`(To ${fmtBpm(it.ramp.to)} BPM over the last ${it.ramp.bars} bar${it.ramp.bars === 1 ? '' : 's'})`);
  if (it.hold) out.push('(Hold the last chord)');
  if (it.stop) out.push('(Stop on the last bar)');
  return out;
}

/** As Go's strconv.FormatFloat(v, 'f', -1, 64). */
const fmtBpm = (v: number) => String(v);

/** A section's notes, chords, words and tab, transposed (above: lines already under the heading). */
function sectionBody(sec: Section, src: Section, semis: number, above: boolean): string[] {
  const lines: string[] = [];
  const note = (sec.notes ?? '').split(/\s+/).filter(Boolean).join(' ');
  if (note) lines.push('(' + note + ')');
  let lyrics = trimLyrics(src.lyrics);
  let chords = src.chords;
  if (semis) {
    chords = chords.map((b) => b.map((c) => transposeChordName(c, semis)));
    lyrics = lyrics.map((l) => ({ text: l.text, chords: l.chords.map((c) => ({ at: c.at, chord: transposeChordName(c.chord, semis) })) }));
  }
  const lyricChords = lyrics.some((l) => l.chords.length > 0);
  const lyricText = lyrics.some((l) => l.text.trim() !== '');
  if (!lyricChords && gridHasChord(chords)) {
    lines.push(...chartLines(chords));
    if (lyricText) lines.push('');
  }
  for (const l of lyrics) {
    if (l.chords.length) lines.push(chordLine(l.chords));
    if (l.text.trim() !== '' || !l.chords.length) lines.push(l.text.replace(/ +$/, ''));
  }
  for (const r0 of src.riffs ?? []) {
    const r = semis ? transposeRiffForText(r0, semis) : r0;
    const tab = riffLines(r);
    if (!tab.length) continue;
    if (lines.length || above) lines.push('');
    if (r.name) lines.push('(' + r.name + ')');
    lines.push('[tab]', ...tab, '[/tab]');
  }
  return lines;
}

function trimLyrics(ls: LyricLine[]): LyricLine[] {
  const blank = (l: LyricLine) => l.text.trim() === '' && l.chords.length === 0;
  let a = 0;
  let b = ls.length;
  while (a < b && blank(ls[a])) a++;
  while (b > a && blank(ls[b - 1])) b--;
  return ls.slice(a, b);
}

export function gridHasChord(bars: string[][]): boolean {
  return bars.some((b) => b.some((c) => c !== ''));
}

/** The grid as bar lines, four bars a line; % = the chord rings on. */
export function chartLines(bars: string[][]): string[] {
  const out: string[] = [];
  for (let i = 0; i < bars.length; i += 4) {
    const parts = bars.slice(i, i + 4).map((bar) => {
      const cs = bar.filter((c) => c !== '').map((c) => `[ch]${c}[/ch]`);
      return cs.length ? cs.join(' ') : '%';
    });
    out.push('| ' + parts.join(' | ') + ' |');
  }
  return out;
}

/** Each chord over its character; one that would run into the one before moves right. */
export function chordLine(cs: LyricChord[]): string {
  let s = '';
  let col = 0;
  let end = -1;
  for (const c of [...cs].sort((a, b) => a.at - b.at)) {
    let pos = c.at;
    if (end >= 0 && pos < end + 1) pos = end + 1;
    s += ' '.repeat(Math.max(0, pos - col)) + `[ch]${c.chord}[/ch]`;
    col = pos + c.chord.length;
    end = col;
  }
  return s;
}

// ---- transposing for the text (mirrors arrange.go) ----

const TAB_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'];
const SHARPS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLATS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const PCS: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** A note name moved, spelt with the accidental it had (♯ or ♭), or as TAB_NAMES spells it. */
export function transposeNote(n: string, semis: number): string {
  if (!n || PCS[n[0]] === undefined) return n;
  let pc = PCS[n[0]];
  let names = TAB_NAMES;
  if (n[1] === '#') {
    pc++;
    names = SHARPS;
  } else if (n[1] === 'b') {
    pc--;
    names = FLATS;
  }
  return names[(((pc + semis) % 12) + 12) % 12];
}

/** "F#m7/C#" up 2 → "G#m7/D#". N.C. stays. */
export function transposeChordName(c: string, semis: number): string {
  if (!semis || !c || c === 'N.C.') return c;
  const rootLen = c.length > 1 && (c[1] === '#' || c[1] === 'b') ? 2 : 1;
  let rest = c.slice(rootLen);
  let bass = '';
  const i = rest.lastIndexOf('/');
  if (i >= 0 && i + 1 < rest.length && 'ABCDEFG'.includes(rest[i + 1])) {
    bass = rest.slice(i + 1);
    rest = rest.slice(0, i);
  }
  return transposeNote(c.slice(0, rootLen), semis) + rest + (bass ? '/' + transposeNote(bass, semis) : '');
}

/** Notes moved; each stays on its string where the fret allows, else it's placed again. */
export function transposeRiffForText(r: Riff, semis: number): Riff {
  return {
    ...r,
    notes: r.notes.map((n) => {
      const out: RiffNote = { ...n, midi: n.midi + semis };
      if (n.fret !== undefined) {
        const f = n.fret + semis;
        if (f >= 0 && f <= 24) out.fret = f;
        else {
          delete out.string;
          delete out.fret;
        }
      }
      return out;
    }),
  };
}

// ---- a riff as ASCII tab ----

/** Ticks one tab column stands for: a sixteenth (an eighth in x/2). */
export function riffTicksPerChar(den: number): number {
  return den === 8 ? 6 : den === 16 ? 12 : 3;
}

/** Where a note goes on the tab: its own string and fret, else the lowest fret anywhere (the higher string on a tie). */
export function riffPlace(r: Riff, n: RiffNote): { string: number; fret: number } | null {
  const k = r.tuning.length;
  if (n.string !== undefined && n.fret !== undefined && n.string >= 1 && n.string <= k) return { string: n.string, fret: n.fret };
  let best: { string: number; fret: number } | null = null;
  for (let s = 1; s <= k; s++) {
    const f = n.midi - r.tuning[k - s] - r.capo;
    if (f >= 0 && f <= 24 && (best === null || f < best.fret)) best = { string: s, fret: f };
  }
  return best;
}

const TECH_CHARS = ['h', 'p', '/', '\\', 'b', 'r', '~'] as const;

/** The letter a note's technique is written with after its fret (the first it has of h p / \ b r ~). */
export function techChar(n: RiffNote): string {
  for (const t of TECH_CHARS) if (n.tech?.includes(t)) return t;
  return '';
}

/**
 * The riff as tab staff lines, four bars to a system, a column a sixteenth
 * (tabplay.ts reads it back the same way). A two-digit fret takes the next
 * column too; a note that won't fit (its column taken) is left out, and so
 * is a tied note (it carries on the one before). Techniques go in the column
 * after the fret when it's free, once every note has its place: h p / \ b r ~;
 * a dead note is "x"; a harmonic "<12>".
 */
export function riffLines(r: Riff): string[] {
  const k = r.tuning.length;
  if (!k || !r.notes.length) return [];
  const tpc = riffTicksPerChar(r.den);
  const per = Math.max(1, Math.floor((r.cells * 12) / tpc));
  const bars = Math.max(1, r.bars);
  const total = per * bars;
  const rows = Array.from({ length: k }, () => Array.from({ length: total }, () => '-'));
  const placed = r.notes
    .filter((n) => !n.tie)
    .map((n) => ({ n, p: riffPlace(r, n), col: 0, width: -1 }))
    .filter((x): x is { n: RiffNote; p: { string: number; fret: number }; col: number; width: number } => x.p !== null)
    .sort((a, b) => a.n.start - b.n.start || a.p.string - b.p.string || a.n.midi - b.n.midi);
  const free = (row: string[], from: number, n: number) => {
    for (let j = from; j < from + n; j++) if (j < 0 || j >= row.length || row[j] !== '-') return false;
    return true;
  };
  for (const x of placed) {
    const { n, p } = x;
    let col = Math.floor((2 * n.start + tpc) / (2 * tpc));
    if (col < 0 || col >= total) continue;
    const txt = n.tech?.includes('x') ? 'x' : String(p.fret);
    const bar = Math.floor(col / per);
    if (col + txt.length > (bar + 1) * per) col = (bar + 1) * per - txt.length;
    if (col < bar * per) continue;
    const row = rows[p.string - 1];
    if (!free(row, col, txt.length)) continue;
    for (let j = 0; j < txt.length; j++) row[col + j] = txt[j];
    x.col = col;
    x.width = txt.length;
  }
  for (const x of placed) {
    if (x.width < 0 || !x.n.tech?.length) continue;
    const row = rows[x.p.string - 1];
    const start = Math.floor(x.col / per) * per;
    const end = start + per;
    let after = x.col + x.width;
    if (x.n.tech.includes('<>') && x.col > start && after < end && free(row, x.col - 1, 1) && free(row, after, 1)) {
      row[x.col - 1] = '<';
      row[after] = '>';
      after++;
    }
    const c = techChar(x.n);
    if (c && after < end && free(row, after, 1)) row[after] = c;
  }
  const names = rows.map((_, i) => TAB_NAMES[r.tuning[k - 1 - i] % 12]);
  if (k > 1 && names[0] === names[k - 1]) names[0] = names[0].toLowerCase();
  const w = Math.max(...names.map((x) => x.length));
  const out: string[] = [];
  for (let b0 = 0; b0 < bars; b0 += 4) {
    if (b0 > 0) out.push('');
    const b1 = Math.min(bars, b0 + 4);
    rows.forEach((row, i) => {
      const parts: string[] = [];
      for (let b = b0; b < b1; b++) parts.push(row.slice(b * per, (b + 1) * per).join(''));
      out.push(names[i].padEnd(w) + '|' + parts.join('|') + '|');
    });
  }
  return out;
}
