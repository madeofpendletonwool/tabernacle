// How a line's syllables might fall on the beat: a simple, advisory model.
//
// The line gets its share of the section's bars (8 bars, 4 lines: 2 bars
// a line). Chords written over the words pin syllables to bars: the line's
// chords split its bars between them, each landing on a downbeat. Between
// those, syllables go an eighth apart, a stressed one moving up to the next
// beat when there's room. Then: is it crowded (too many syllables a beat,
// or a second, at the tempo), and does a chord change land on an unstressed
// syllable when a stressed one is right there?

export interface Meter {
  /** Grid cells a bar (the time signature's top number). */
  cells: number;
  /** Cells in one counted beat: 3 in 6/8 and 12/8, else 1. */
  perBeat: number;
  /** Seconds a cell at the tempo. */
  cellSec: number;
  /** Cells that are strong in a bar: 0 and 2 in 4/4, 0 and 3 in 6/8. */
  strong: number[];
}

export function meter(timeSig: string, bpm: number): Meter {
  const m = /^(\d+)\/(\d+)$/.exec(timeSig || '4/4');
  const num = m ? Math.max(1, Math.min(16, Number(m[1]))) : 4;
  const den = m ? Number(m[2]) : 4;
  const b = Math.max(20, Math.min(400, bpm || 90));
  const compound = den === 8 && num % 3 === 0 && num > 3;
  const cellSec = den === 8 ? (compound ? 60 / b / 3 : 60 / b) : den === 16 ? 60 / b / 2 : 60 / b;
  let strong: number[];
  if (compound) strong = Array.from({ length: num / 3 }, (_, k) => k * 3);
  else if (num === 4) strong = [0, 2];
  else if (num === 5) strong = [0, 3];
  else if (num === 7) strong = [0, 4];
  else strong = [0];
  return { cells: num, perBeat: compound ? 3 : 1, cellSec, strong };
}

export interface FitSyl {
  /** 0 unstressed, 1 primary, 2 secondary. */
  stress: number;
  text: string;
  /** The word it's in (for what the hints say). */
  word?: string;
}

export interface FitWarning {
  kind: 'crowded' | 'weak-on-chord' | 'off-beat';
  /** The syllable it's about, if one. */
  syl?: number;
  text: string;
}

export interface Fit {
  /** Each syllable's place, in cells from the line's first downbeat (a pickup is negative). */
  pos: number[];
  /** Cells the line has. */
  cells: number;
  barCells: number;
  strong: number[];
  perBeat: number;
  perSec: number;
  warnings: FitWarning[];
}

export interface FitInput {
  syls: FitSyl[];
  /** Syllables with a chord on them, in order (index into syls). */
  anchors: number[];
  /** Bars this line has (may be fractional). */
  bars: number;
  meter: Meter;
}

// Too much to sing: more syllables than this in a beat, or in a second.
export const MAX_PER_BEAT = 4;
export const MAX_PER_SEC = 7;

export function fitLine({ syls, anchors, bars, meter: m }: FitInput): Fit {
  const n = syls.length;
  const cells = Math.max(m.cells, Math.round(bars * m.cells));
  // A step is an eighth: half a cell in x/4, a cell in x/8.
  const step = m.perBeat === 3 || m.cellSec < 0.3 ? 1 : 0.5;
  const pos = new Array<number>(n).fill(0);
  const out: Fit = { pos, cells, barCells: m.cells, strong: m.strong, perBeat: 0, perSec: 0, warnings: [] };
  if (!n) return out;

  // Anchors: the k-th of the line's chords lands on its share of the bars.
  const uniq = [...new Set(anchors.filter((a) => a >= 0 && a < n))].sort((a, b) => a - b);
  const barCount = cells / m.cells;
  const pins = uniq.map((syl, k) => ({
    syl,
    // A chord a bar (or fewer): on downbeats; more chords than bars: on beats.
    at: uniq.length <= barCount ? Math.round((k * barCount) / uniq.length) * m.cells : Math.round((k * cells) / uniq.length),
  }));
  // Keep them increasing.
  for (let k = 1; k < pins.length; k++) if (pins[k].at <= pins[k - 1].at) pins[k].at = pins[k - 1].at + step;

  const segs: { from: number; to: number; start: number; end: number }[] = [];
  if (!pins.length) segs.push({ from: 0, to: n, start: 0, end: cells });
  else {
    // Before the first chord: a pickup, back from its downbeat.
    const first = pins[0];
    for (let k = first.syl - 1, at = first.at - step; k >= 0; k--, at -= step) pos[k] = at;
    pins.forEach((p, k) => segs.push({ from: p.syl, to: k + 1 < pins.length ? pins[k + 1].syl : n, start: p.at, end: k + 1 < pins.length ? pins[k + 1].at : Math.max(cells, p.at + step) }));
  }

  for (const s of segs) {
    const count = s.to - s.from;
    const room = s.end - s.start;
    const st = count * step <= room ? step : room / count;
    let at = s.start;
    for (let k = s.from; k < s.to; k++) {
      if (k > s.from && syls[k].stress > 0 && !Number.isInteger(at)) {
        const up = Math.ceil(at);
        if (up + (s.to - k - 1) * st <= s.end - st * 0.5) at = up;
      }
      pos[k] = at;
      at += st;
    }
  }

  const beats = cells / m.perBeat;
  out.perBeat = n / beats;
  out.perSec = n / (cells * m.cellSec);
  if (out.perBeat > MAX_PER_BEAT || out.perSec > MAX_PER_SEC) {
    out.warnings.push({
      kind: 'crowded',
      text: `Crowded: ${n} syllables in ${fmt(beats)} beats (${fmt(out.perSec)} a second at this tempo)`,
    });
  }
  // A chord change on an unstressed syllable, with a stressed one next to it.
  for (const p of pins) {
    const k = p.syl;
    if (syls[k].stress > 0) continue;
    const next = syls[k + 1];
    if (next && next.stress > 0) {
      const a = syls[k].word ?? syls[k].text;
      const b = next.word && next.word !== a ? next.word : next.text;
      out.warnings.push({ kind: 'weak-on-chord', syl: k, text: `The chord lands on “${a}” (unstressed): “${b}” wants the beat` });
    }
  }
  // Squeezed: stressed syllables that couldn't reach a beat.
  if (!out.warnings.some((w) => w.kind === 'crowded')) {
    const off = syls.filter((s, k) => s.stress === 1 && !nearBeat(pos[k])).length;
    if (off >= 3) out.warnings.push({ kind: 'off-beat', text: `${off} stressed syllables fall between beats: the line may feel rushed` });
  }
  return out;
}

const nearBeat = (x: number) => Math.abs(x - Math.round(x)) < 0.26;
const fmt = (x: number) => (Number.isInteger(x) ? String(x) : x.toFixed(1));
