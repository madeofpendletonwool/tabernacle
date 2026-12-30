// Playing ASCII tab: turns the staff lines of a tab block into timed notes.
// Pure functions; lib/audio/tabplayer.svelte.ts plays the result.
//
// Assumptions (UG tabs are written by hand, so everything is best effort):
//  - A staff group is 1–7 consecutive staff lines (strings), top line = the
//    highest string. Lines are named by their prefix ("e|", "B|", "Eb|",
//    "G|" …) or not at all. Longer runs (two systems written back to back)
//    are split into groups by string count / repeated names. Drum staffs
//    (HH|, SD|, BD| …) are recognised and not played.
//  - Time is a fixed character grid: every column after the first "|" is one
//    subdivision (default a 16th), whether it holds a dash, a fret or a
//    technique letter. Bar lines ("|", ":") take no time. A 2-digit fret
//    (10–24) is one note on its first column; its second column still takes
//    time, as the other strings have a dash there.
//  - Techniques: h p / \ s (hammer-on, pull-off, slides) and r (release) make
//    the next note legato (no new pick); "7b9" bends 7 up to 9 (no new note);
//    "7b" alone bends a whole step; ~ v and the like are ignored; x is a
//    muted (dead) note; (7) is a ghost note, played softly.
//  - Tuning: the line names when they're notes, else the song's tuning, else
//    the instrument's standard. Frets are relative to the capo, as UG writes
//    them, so the capo is added.
//  - Anything that doesn't parse is skipped (fail soft): lyrics or chord
//    lines between staffs end a group, ragged line lengths are fine, text
//    after the last bar line ("|  x4", "| repeat") is dropped.

export type TabInstrument = 'guitar' | 'bass' | 'ukulele';

/** Open strings, top line (highest) first. */
export const STANDARD: Record<string, number[]> = {
  guitar: [64, 59, 55, 50, 45, 40], // e B G D A E
  guitar7: [64, 59, 55, 50, 45, 40, 35], // + low B
  bass: [43, 38, 33, 28], // G D A E
  bass5: [43, 38, 33, 28, 23], // + low B
  ukulele: [69, 64, 60, 67], // A E C G (re-entrant high G)
};

const LETTER: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const pc = (n: number) => ((n % 12) + 12) % 12;

/** A note name ("e", "Eb", "D#", "F♯") → pitch class, or null. */
export function notePc(name: string): number | null {
  const m = /^([A-Ga-g])(#|♯|b|♭)?$/.exec(name.trim());
  if (!m) return null;
  let p = LETTER[m[1].toUpperCase()];
  if (m[2] === '#' || m[2] === '♯') p++;
  else if (m[2] === 'b' || m[2] === '♭') p--;
  return pc(p);
}

/** "E A D G B E" (low to high, as UG gives tunings) → pitch classes, or null. */
export function tuningPcs(s: string | null | undefined): number[] | null {
  const t = (s ?? '').trim();
  if (!t) return null;
  let parts = t.split(/[\s,\-/|]+/).filter(Boolean);
  if (parts.length === 1) parts = t.match(/[A-G](?:#|♯|b|♭)?/g) ?? [];
  const out: number[] = [];
  for (const p of parts) {
    const n = notePc(p);
    if (n === null) return null;
    out.push(n);
  }
  return out.length ? out : null;
}

/** The pitch nearest `ref` with pitch class `p` (at most a tritone away). */
const nearest = (p: number, ref: number) => {
  const up = ref + pc(p - ref);
  return up - ref > 6 ? up - 12 : up;
};

// ---- staff lines ----

export interface StaffRow {
  /** Index of the line within the block (chord lines count too). */
  index: number;
  text: string;
  /** The line's name ("e", "Eb", "HH"), or null. */
  name: string | null;
  /** Column in `text` where the notation starts (just after the first "|"). */
  start: number;
  /** The notation: from `start`, with any trailing text cut off. */
  body: string;
}

const DRUM_NAMES =
  /^(hh|hf|hhf|hp|oh|ch|sd|sn|s|bd|bk|kd|k|b|cr|cc|c|c1|c2|rd|rc|r|ri|t|t1|t2|t3|t4|ht|mt|lt|ft|f|fl|sp|spl|ch|cy|cb|tb|ws|x)$/i;

/** Read one staff line: its name and notation. null when there's no "|" or ":" to start from. */
export function staffRow(text: string, index: number): StaffRow | null {
  const m = /^\s*([A-Za-z][A-Za-z0-9#♯b♭]{0,3})?\s*([|:]+)/.exec(text);
  if (!m) return null;
  const start = m[0].length;
  let body = text.slice(start);
  // Text after the last bar line that starts with a space: "|  x4", "| repeat 2x".
  const bar = body.lastIndexOf('|');
  if (bar >= 0 && /^\s+\S/.test(body.slice(bar + 1))) body = body.slice(0, bar + 1);
  // A line not closed by a bar: drop trailing words ("---5---   (let ring)").
  else if (bar < 0) body = body.replace(/\s{2,}\S.*$/, '');
  return { index, text, name: m[1] ?? null, start, body: body.replace(/\s+$/, '') };
}

const isDrumRow = (r: StaffRow) => r.name !== null && notePc(r.name) === null && DRUM_NAMES.test(r.name);

/**
 * Split a run of consecutive staff lines into staff groups (one system each).
 * `strings` is the string count to expect when nothing says otherwise.
 */
export function splitGroups(rows: StaffRow[], strings: number): StaffRow[][] {
  if (rows.length <= 7) return rows.length ? [rows] : [];
  // Named lines: a new group starts where the first name comes round again
  // (after at least 4 lines, so "E B G D A E" stays one group).
  const first = rows[0].name;
  if (first) {
    const out: StaffRow[][] = [];
    let cur: StaffRow[] = [];
    for (const r of rows) {
      if (cur.length >= 4 && r.name === first && cur.length <= 7 && (cur.length >= strings || cur.length === 6 || cur.length === 4)) {
        out.push(cur);
        cur = [];
      }
      cur.push(r);
    }
    if (cur.length) out.push(cur);
    if (out.every((g) => g.length <= 7)) return out;
  }
  // Unnamed, or names that don't help: chunks of the expected size.
  const n = [strings, 6, 4, 5, 7].find((k) => rows.length % k === 0) ?? strings;
  const out: StaffRow[][] = [];
  for (let i = 0; i < rows.length; i += n) out.push(rows.slice(i, i + n));
  return out;
}

export interface TuningContext {
  /** The instrument the song is for (bass tabs: bass), or the reader's. */
  instrument: TabInstrument;
  /** The song's tuning as UG writes it, low string first ("D A D G B E"). */
  tuning?: string;
  /** Capo fret: tab frets are relative to it. */
  capo?: number;
}

/** Which instrument a group is for, and its open strings (MIDI, top line first). */
export function groupTuning(rows: StaffRow[], ctx: TuningContext): { instrument: TabInstrument; strings: number[] } {
  const n = rows.length;
  const names = rows.map((r) => (r.name ? notePc(r.name) : null));
  const named = names.every((p) => p !== null);
  const is = (pcs: number[]) => named && pcs.length === n && pcs.every((p, i) => names[i] === p);
  let instrument: TabInstrument;
  let base: number[];
  if (n === 4 && is([9, 4, 0, 7])) [instrument, base] = ['ukulele', STANDARD.ukulele];
  else if (n === 4 && is([7, 2, 9, 4])) [instrument, base] = ['bass', STANDARD.bass];
  else if (n === 6) [instrument, base] = ['guitar', STANDARD.guitar];
  else if (n === 7) [instrument, base] = ['guitar', STANDARD.guitar7];
  else if (n === 5 && ctx.instrument === 'bass') [instrument, base] = ['bass', STANDARD.bass5];
  else if (n === 4 && ctx.instrument === 'ukulele') [instrument, base] = ['ukulele', STANDARD.ukulele];
  else if (n === 4) [instrument, base] = ['bass', STANDARD.bass]; // a 4-line staff in a guitar song is usually the bass part
  else {
    // A partial staff (1–3 lines, or 5 on guitar): the instrument's strings, matched by name where possible.
    const full = ctx.instrument === 'bass' ? STANDARD.bass : ctx.instrument === 'ukulele' ? STANDARD.ukulele : STANDARD.guitar;
    instrument = ctx.instrument;
    base = full.slice(0, n);
    if (named) {
      // Find where the names sit in the full set ("B G D" = the 2nd to 4th guitar strings).
      for (let off = 0; off + n <= full.length; off++) {
        if (names.every((p, i) => pc(full[off + i]) === p)) {
          base = full.slice(off, off + n);
          break;
        }
      }
    }
  }
  let strings = base.slice();
  // The song's tuning, when it has as many strings (low first) as the group.
  const song = tuningPcs(ctx.tuning);
  if (song && song.length === n && instrument !== 'ukulele') strings = song.slice().reverse().map((p, i) => nearest(p, base[i]));
  // The line names are the most specific: "D|" at the bottom is drop D.
  strings = strings.map((m, i) => (names[i] !== null ? nearest(names[i]!, m) : m));
  const capo = Math.max(0, ctx.capo ?? 0);
  return { instrument, strings: strings.map((m) => m + capo) };
}

// ---- notes and time ----

export type NoteKind = 'pick' | 'legato' | 'slide' | 'muted';

export interface TabNote {
  /** Subdivision the note starts on, counted from the start of its group. */
  step: number;
  /** String (row in the group, 0 = top line). */
  string: number;
  /** Fret, or -1 for a muted note. */
  fret: number;
  midi: number;
  kind: NoteKind;
  /** Bends up to this pitch (MIDI) over the next subdivisions. */
  bendTo?: number;
  /** Ghost note, "(7)": softly. */
  ghost?: boolean;
}

export interface TabGroup {
  rows: StaffRow[];
  instrument: TabInstrument;
  /** Open strings with the capo, MIDI, top line first. */
  strings: number[];
  /** Drum staff: shown, not played. */
  drums: boolean;
  /** Text column (in the lines' coordinates) of each subdivision, for the cursor. */
  cols: number[];
  notes: TabNote[];
}

const TECH_LEGATO = /[hHpP]/;
const TECH_SLIDE = /[/\\sS]/;

/**
 * Time and notes of one staff group. Columns are read across every line at
 * once: a column with only bar lines (and blanks) takes no time; any other
 * column within the notation is one subdivision.
 */
export function readGroup(rows: StaffRow[], ctx: TuningContext): TabGroup {
  const drums = rows.some(isDrumRow);
  const { instrument, strings } = groupTuning(rows, ctx);
  // Lines are aligned at their first bar line, which is what tab writers line up.
  const start = mode(rows.map((r) => r.start));
  const width = Math.max(0, ...rows.map((r) => r.body.length));
  const at = (r: StaffRow, j: number) => r.body[j] ?? '';
  const cols: number[] = [];
  const stepOf = new Int32Array(width + 1).fill(-1);
  for (let j = 0; j < width; j++) {
    const cs = rows.map((r) => at(r, j));
    const present = cs.filter((c) => c !== '');
    if (!present.length) continue;
    const barish = (c: string) => c === '|' || c === ':' || c === '';
    if (cs.every((c) => barish(c) || c === ' ') && present.some((c) => c === '|' || c === ':')) continue;
    stepOf[j] = cols.length;
    cols.push(start + j);
  }
  const notes: TabNote[] = [];
  if (!drums) {
    rows.forEach((r, s) => {
      let last: TabNote | null = null;
      const b = r.body;
      for (let j = 0; j < b.length; j++) {
        const c = b[j];
        if (c === 'x' || c === 'X') {
          if (stepOf[j] >= 0) notes.push({ step: stepOf[j], string: s, fret: -1, midi: strings[s], kind: 'muted' });
          last = null;
          continue;
        }
        if (!/[0-9]/.test(c)) continue;
        // A fret: one or two digits (2 only when it makes 10–24).
        let fret = Number(c);
        let len = 1;
        if (/[0-9]/.test(b[j + 1] ?? '') && Number(c + b[j + 1]) <= 24) {
          fret = Number(c + b[j + 1]);
          len = 2;
        }
        const before = b[j - 1] ?? '';
        const midi = strings[s] + fret;
        if (before === 'b' || before === 'B') {
          // "7b9": the bend's target, not a new note.
          if (last && !last.bendTo) {
            last.bendTo = midi;
            j += len - 1;
            continue;
          }
        }
        const kind: NoteKind =
          last && (TECH_LEGATO.test(before) || before === 'r' || before === 'R') ? 'legato' : last && TECH_SLIDE.test(before) ? 'slide' : 'pick';
        const n: TabNote = { step: Math.max(0, stepOf[j]), string: s, fret, midi, kind };
        if (before === '(' && b[j + len] === ')') n.ghost = true;
        // "7b" with no target: a whole-step bend.
        const after = b[j + len] ?? '';
        if ((after === 'b' || after === 'B') && !/[0-9]/.test(b[j + len + 1] ?? '')) n.bendTo = midi + 2;
        notes.push(n);
        last = n;
        j += len - 1;
      }
    });
    notes.sort((a, b) => a.step - b.step || a.string - b.string);
  }
  return { rows, instrument, strings, drums, cols, notes };
}

function mode(xs: number[]): number {
  const count = new Map<number, number>();
  let best = xs[0] ?? 0;
  for (const x of xs) {
    const n = (count.get(x) ?? 0) + 1;
    count.set(x, n);
    if (n > (count.get(best) ?? 0)) best = x;
  }
  return best;
}

/** A line of a tab block, as tabparse gives it. */
export type BlockLine = { kind: 'staff'; text: string } | { kind: 'chords' };

export interface TabPlan {
  groups: TabGroup[];
  /** Playable groups (not drums, with notes), in order. */
  playable: number[];
  /** Subdivisions in all playable groups together. */
  length: number;
  /** For each playable group, its first subdivision in the whole. */
  offsets: number[];
}

/**
 * Everything playable in a tab block: its staff groups in order (repeated
 * systems play one after another). null when nothing in it can be played.
 */
export function planTab(lines: BlockLine[], ctx: TuningContext): TabPlan | null {
  const runs: StaffRow[][] = [];
  let cur: StaffRow[] = [];
  lines.forEach((l, i) => {
    const r = l.kind === 'staff' ? staffRow(l.text, i) : null;
    if (r && r.body.length) cur.push(r);
    else if (cur.length) {
      runs.push(cur);
      cur = [];
    }
  });
  if (cur.length) runs.push(cur);
  const strings = ctx.instrument === 'guitar' ? 6 : 4;
  const groups = runs.flatMap((run) => splitGroups(run, strings)).map((g) => readGroup(g, ctx));
  const playable: number[] = [];
  const offsets: number[] = [];
  let length = 0;
  groups.forEach((g, i) => {
    if (g.drums || !g.notes.length || !g.cols.length) return;
    playable.push(i);
    offsets.push(length);
    length += g.cols.length;
  });
  return playable.length ? { groups, playable, length, offsets } : null;
}

/** Where a subdivision of the whole plan is: its group and the text column to put the cursor on. */
export function locate(plan: TabPlan, step: number): { group: number; col: number; row: number; rows: number } | null {
  if (step < 0 || step >= plan.length) return null;
  let k = plan.offsets.length - 1;
  while (k > 0 && plan.offsets[k] > step) k--;
  const g = plan.groups[plan.playable[k]];
  return { group: plan.playable[k], col: g.cols[step - plan.offsets[k]], row: g.rows[0].index, rows: g.rows[g.rows.length - 1].index - g.rows[0].index + 1 };
}

/** Every note of the plan with its subdivision in the whole, in time order. */
export function planNotes(plan: TabPlan): (TabNote & { at: number; group: number })[] {
  return plan.playable.flatMap((gi, k) => plan.groups[gi].notes.map((n) => ({ ...n, at: n.step + plan.offsets[k], group: gi })));
}

// ---- timing ----

/** Subdivisions per beat: 8ths = 2, 16ths = 4. */
export type Grid = 8 | 16;

/** Seconds per subdivision at a tempo, grid and speed (0.5–1). */
export function stepSeconds(bpm: number, grid: Grid, speed = 1): number {
  const b = bpm > 0 ? bpm : 90;
  const s = Math.min(1, Math.max(0.25, speed));
  return 60 / b / (grid / 4) / s;
}

/** The subdivision sounding `elapsed` seconds in (looping when asked); -1 before the start, `length` after the end. */
export function stepAt(elapsed: number, stepSec: number, length: number, loop: boolean): number {
  if (elapsed < 0) return -1;
  const k = Math.floor(elapsed / stepSec + 1e-9);
  if (loop) return length ? k % length : 0;
  return Math.min(k, length);
}

/** How long a note rings, in subdivisions: until the next note on its string (or the end), at most `max`. */
export function ringSteps(notes: { at: number; string: number; group: number }[], i: number, length: number, max = 16): number {
  const n = notes[i];
  for (let k = i + 1; k < notes.length; k++) {
    const m = notes[k];
    if (m.string === n.string && m.group === n.group) return Math.min(max, m.at - n.at);
    if (m.group !== n.group) break;
  }
  return Math.min(max, Math.max(1, length - n.at));
}
