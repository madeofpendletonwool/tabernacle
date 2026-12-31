// A mixdown's fingerprint: a short code for everything that decides how a
// song sounds. It's kept with the mixdown, taken from exactly what was
// rendered, and compared with the song as it is now: when they differ, the
// mix has changed since. mixprint.go works out the same (an album's list
// comes from there), and both are tested on print.fixture.json.
//
// Only what's heard counts: words, notes, names and marks don't, and nor do
// muted or empty tracks, a silent part's settings, or a default against the
// same thing picked by hand. Numbers are rounded to thousandths. Change what
// goes in, and PRINT_V must go up: codes of another version aren't compared.

import { clampTempo } from '../arrange/tempo';
import { played } from '../content';
import { chordChanges } from '../grid';
import { defaultPattern, partGains } from '../jam/plan';
import { audible, MIX } from '../studio/fx';
import { parseTimeSig, type TimeSig } from '../../strum';
import { type Draft, type JamSettings, migrateStructure, PARTS, type PartName, type Region, type Riff, type SectionJam, type Track } from '../types';
import type { SongFacts } from './types';

const PRINT_V = '1';

/** The song as it's played: a draft's own fields. */
export type Playable = Pick<Draft, 'structure' | 'bpm' | 'time_signature' | 'feel' | 'capo'>;

/** Thousandths. (The same sum as in Go, to the last bit.) */
const n = (v: number | undefined) => String(Math.floor((v ?? 0) * 1000 + 0.5));
const b = (v: unknown) => (v ? '1' : '0');
const JAM_KEY = { guitar: 'strum', bass: 'bass', drums: 'drums', perc: 'perc', keys: 'keys', riff: 'riff' } as const;

/** Two 32-bit mixes over the text's bytes, 16 hex digits. */
export function hashText(s: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (const c of new TextEncoder().encode(s)) {
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return [h2, h1].map((h) => (h >>> 0).toString(16).padStart(8, '0')).join('');
}

const riffText = (r: Riff) =>
  [r.inst, r.tuning.join(','), r.capo, r.cells, r.bars, ...r.notes.map((x) => [x.start, x.dur, x.midi, x.vel, x.string ?? '-', x.fret ?? '-', b(x.tie), (x.tech ?? []).join('+'), x.bend ?? 0].join(','))].join(' ');

/** One time a section is played, with the tempo and time signature it has by then. */
interface Item {
  id: string;
  /** Not the first thing played (a crash lands on it). */
  later: boolean;
  own: SectionJam;
  sec: SectionJam;
  ts: TimeSig;
  bars: string[][];
  text: string;
  hold: boolean;
  stop: boolean;
  transpose: number;
  energy: number;
  riffs: Riff[];
}

function itemsOf(s: Playable): Item[] {
  const out: Item[] = [];
  let ts = parseTimeSig(s.time_signature);
  let tempo = clampTempo(s.bpm ?? 90);
  played(migrateStructure(s.structure)).forEach((p, i) => {
    const it = p.item;
    if (it.ts) ts = parseTimeSig(it.ts);
    if (it.tempo) tempo = clampTempo(it.tempo);
    // What's played of it: its grid, else the chords over its words, else its riffs (as jam/plan.ts has it).
    const riffs = (p.src.riffs ?? []).filter((r) => r.notes.length);
    let bars = p.src.chords.filter((x) => x.length);
    if (!bars.some((x) => x.some(Boolean))) {
      const over = chordChanges(p.src.lyrics.map((l) => l.chords.map((c) => c.chord)));
      if (over.length) bars = over.map((c) => [c]);
      else if (!riffs.length) bars = [];
      else if (!bars.length) bars = Array.from({ length: Math.max(...riffs.map((r) => r.bars)) }, () => ['']);
    }
    const to = it.ramp ? clampTempo(it.ramp.to) : tempo;
    if (bars.length) {
      const reps = Math.max(1, Math.min(16, p.repeat));
      const over = it.ramp && to !== tempo ? Math.max(1, Math.min(reps * bars.length, it.ramp.bars)) : 0;
      out.push({
        id: it.id,
        later: i > 0,
        own: it.jam ?? {},
        sec: p.sec.jam ?? {},
        ts,
        bars,
        text: `${ts.num}/${ts.den} ${reps} ${bars.length} ${n(tempo)} ${n(to)} ${over} ${b(it.hold)}`,
        hold: !!it.hold,
        stop: !!it.stop,
        transpose: it.transpose ?? 0,
        energy: it.energy ?? 0,
        riffs,
      });
    }
    tempo = to;
  });
  return out;
}

/** A bar's chords on the beats they start on. */
function fitted(bar: string[], beats: number): string {
  const out = Array.from({ length: beats }, () => '-');
  bar.forEach((c, k) => {
    if (c) out[Math.min(beats - 1, Math.floor((k * beats) / bar.length))] = c;
  });
  return out.join(' ');
}

function jamText(items: Item[], jam: JamSettings | undefined, s: Playable, trackSolo: boolean): string[] {
  const gains = partGains(jam);
  if (trackSolo && !Object.values(jam?.parts ?? {}).some((p) => p?.solo)) return [];
  const muted = (it: Item, p: PartName) => !!(it.own.mute?.includes(p) || it.sec.mute?.includes(p));
  const own = (it: Item, p: PartName) => it.own[JAM_KEY[p]] || it.sec[JAM_KEY[p]] || '';
  const pattern = (it: Item, p: PartName): string => {
    if (muted(it, p) || (p === 'riff' && !it.riffs.length)) return 'off';
    if (p === 'bass' && !own(it, p) && it.riffs.some((r) => r.inst === 'bass')) return 'custom';
    const id = own(it, p) || jam?.parts?.[p]?.pattern || defaultPattern(p, it.ts, s.feel);
    // Energy brings these in where nobody has picked anything.
    return id === 'off' && !own(it, p) && (p === 'perc' || p === 'keys') && it.energy ? 'by-energy' : id;
  };
  const on = PARTS.filter((p) => gains[p] > 0 && items.some((it) => pattern(it, p) !== 'off'));
  if (!on.length) return [];
  const chords = on.some((p) => p === 'guitar' || p === 'bass' || p === 'keys');
  const riffs = on.includes('riff') || on.includes('bass');
  const drums = on.includes('drums');
  const known = new Map<Riff, string>();
  const riff = (r: Riff) => known.get(r) ?? (known.set(r, hashText(riffText(r))), known.get(r)!);
  return [
    `jam ${s.feel} ${chords ? (s.capo ?? 0) : 0} ${on.map((p) => `${p}=${n(gains[p])}`).join(' ')}`,
    ...items.map((it) => {
      const l = [it.stop && !it.hold ? 'stop' : '', String(it.energy), on.map((p) => pattern(it, p)).join(' ')];
      if (chords || on.includes('riff')) l.push(`t${it.transpose}`);
      if (chords) l.push(it.bars.map((x) => fitted(x, it.ts.num)).join('|'));
      if (riffs) l.push(it.riffs.map(riff).join(' '));
      if (drums) {
        const crash = it.own.crash ?? it.sec.crash;
        l.push(`${it.own.density || it.sec.density || 0} ${b((jam?.fills ?? true) && (it.own.fill ?? it.sec.fill) !== false)} ${it.own.filltype || it.sec.filltype || ''} ${crash === undefined ? '-' : b(crash)} ${b(it.later)}`);
      }
      return l.join(';');
    }),
  ];
}

function trackText(t: Track, at: Map<string, number>): string | null {
  const regions = t.regions.filter((r) => !r.mute && at.has(r.item) && r.takes[r.pick]);
  if (!regions.length) return null;
  const { amp, eq, comp, delay, reverb } = t.fx ?? {};
  const fx = [
    amp?.on ? `amp ${amp.model} ${[amp.drive, amp.bass, amp.mid, amp.treble, amp.level].map(n).join(' ')} ${b(amp.cab)}` : '',
    eq?.on ? `eq ${[eq.low, eq.mid, eq.high, eq.freq, eq.cut].map(n).join(' ')}` : '',
    comp?.on ? `comp ${[comp.thresh, comp.ratio, comp.makeup].map(n).join(' ')}` : '',
    delay?.on ? `delay ${delay.note} ${n(delay.fb)} ${n(delay.mix)}` : '',
    reverb?.on ? `reverb ${reverb.kind} ${n(reverb.mix)}` : '',
  ];
  const region = (r: Region) => {
    const k = r.takes[r.pick];
    return [at.get(r.item), r.bar, r.tick, n(r.ms), k.take, n(k.at), n(r.dur), n(r.gain), n(r.fade_in), n(r.fade_out)].join(' ');
  };
  // (Where regions overlap the later one is heard: their order counts.)
  return `track ${n(t.vol)} ${n(t.pan)};${fx.join(';')};${regions.map(region).join('|')}`;
}

/** What the code is made from (tests look at it when the two sides differ). */
export function printText(s: Playable): string {
  const st = s.structure;
  const items = itemsOf(s);
  const at = new Map(items.map((it, i) => [it.id, i]));
  const tracks = st.tracks ?? [];
  const partSolo = Object.values(st.jam?.parts ?? {}).some((p) => p?.solo);
  const heard = audible(tracks, partSolo);
  const mix = st.mix ?? MIX;
  return [
    `mix ${n(mix.vol)} ${b(mix.limiter)}`,
    ...items.map((it) => it.text),
    ...jamText(items, st.jam, s, tracks.some((t) => t.solo)),
    // Which order the tracks are in makes no difference.
    ...tracks.flatMap((t, i) => (heard[i] ? (trackText(t, at) ?? []) : [])).sort(),
  ].join('\n');
}

export const mixPrint = (s: Playable): string => `${PRINT_V}-${hashText(printText(s))}`;

/** Whether a mixdown still is what the song plays; undefined when there's no telling (it was made before codes, or by another version). */
export function mixedAs(print: string | undefined, s: Playable): SongFacts['mixed'] {
  if (!print?.startsWith(`${PRINT_V}-`)) return undefined;
  return print === mixPrint(s) ? 'same' : 'changed';
}
