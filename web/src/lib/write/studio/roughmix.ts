// A rough mix: starting levels, places left to right and gentle effects,
// worked out by rule from what kind of part a track is and what's in its
// audio (sound.ts). Pure: roughrun.ts renders and measures, this decides.
// It only ever touches mixer settings, never the audio, never mutes, and
// never an amp or an echo, which are part of the sound somebody chose.
//
// What it may change: a level, a pan or an effect that's still as a new
// track has it, as a sound template left it (levels only: the rest of a
// template is a choice), or as the last rough mix left it (the draft's
// `rough` keeps that). Anything else was set by hand, stays, and the rest is
// balanced around it, unless the person says to do those over too.

import { defaultJam, partSettings, PART_LABELS } from '../jam/plan';
import type { DraftStructure, MixSettings, PartName, RoughMark, Track, TrackFX } from '../types';
import type { Clipping, Sound } from './sound';
import { COMP, EQ, faderGain, MIX, TRACK_PRESETS } from './fx';
import { energyOf, fromDb, integrated, toDb } from './loudness';
import { trackName } from './place';
import { same } from '../merge';
import type { SoundSetup } from '../album/types';

/** What the song as a whole should come out at, before mastering (LUFS). */
export const MIX_LUFS = -16;
/** The lead's own level, before the master. */
const LEAD = -20;

export type Role = 'lead' | 'backing' | 'solo' | 'rhythm' | 'acoustic' | 'bass' | 'drums' | 'keys' | 'other';
const ROLE: Record<Role, { under: number; cut: number; sides: boolean; say: string }> = {
  // `under`: LU below the lead. `cut`: Hz under which there's only rumble.
  lead: { under: 0, cut: 90, sides: false, say: 'in front' },
  solo: { under: 1.5, cut: 90, sides: true, say: 'just behind the voice' },
  drums: { under: 2, cut: 0, sides: false, say: 'under the lead' },
  bass: { under: 3.5, cut: 30, sides: false, say: 'under the lead' },
  rhythm: { under: 6, cut: 90, sides: true, say: 'behind the lead' },
  acoustic: { under: 5.5, cut: 80, sides: true, say: 'behind the lead' },
  keys: { under: 7, cut: 60, sides: true, say: 'behind the lead' },
  backing: { under: 6, cut: 120, sides: true, say: 'behind the lead voice' },
  other: { under: 6, cut: 40, sides: true, say: 'behind the lead' },
};
/** The jam's parts, and how far under the lead each belongs. */
const PART_UNDER: Record<PartName, number> = { guitar: 7, bass: 4, drums: 3, perc: 11, keys: 9, riff: 5 };
/** Where the jam puts them (engine.svelte.ts). */
const PART_PAN: Partial<Record<PartName, number>> = { guitar: -0.25, riff: 0.2, perc: 0.35, keys: 0.2 };

/** One track as heard: the recording through its amp if it has one, and nothing else. */
export interface TrackIn {
  id: string;
  /** Null: nothing's on it. */
  dry: Sound | null;
  /** Its takes were cut flat, `first` in song seconds. */
  clip?: Clipping;
  stereo?: boolean;
  /** Takes whose audio couldn't be had. */
  missing?: number;
}
export interface PartIn {
  part: PartName;
  /** At full volume. */
  sound: Sound;
}

export type Aspect = 'level' | 'pan' | 'effects';
/** Whose a setting is: still untouched, a template's, the last rough mix's, or set by hand. */
export type Whose = 'new' | 'template' | 'rough' | 'hand';

type OurFx = Pick<TrackFX, 'eq' | 'comp' | 'reverb'>;
const oursOf = (fx: TrackFX | undefined): OurFx => ({ ...(fx?.eq ? { eq: fx.eq } : {}), ...(fx?.comp ? { comp: fx.comp } : {}), ...(fx?.reverb ? { reverb: fx.reverb } : {}) });
/** The effects a rough mix sets, in a few letters: enough to know whether they've been changed since. */
export function fxMark(fx: TrackFX | undefined): string {
  const flat = (x: unknown): unknown => (x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, flat(v)])) : x);
  const s = JSON.stringify(flat(oursOf(fx)));
  let [a, b] = [0x811c9dc5, 0x1000193];
  for (let i = 0; i < s.length; i++) {
    a = Math.imul(a ^ s.charCodeAt(i), 0x01000193) >>> 0;
    b = Math.imul(b ^ s.charCodeAt(i), 0x85ebca6b) >>> 0;
  }
  return a.toString(36) + b.toString(36);
}

const near = (a: number, b: number) => Math.abs(a - b) < 0.0051;

/** Whose each of a track's settings are. */
export function whose(t: Track, rough: RoughMark | undefined, templates: SoundSetup[] = []): Record<Aspect, Whose> {
  const last = rough?.tracks?.[t.id];
  const from = templates.flatMap((s) => s.tracks).filter((s) => s.kind === t.kind);
  const mark = fxMark(t.fx);
  const temp = from.some((s) => near(s.vol, t.vol) && near(s.pan, t.pan) && fxMark(s.fx) === mark);
  const plain = [undefined, ...TRACK_PRESETS.map((p) => p.fx)].some((fx) => fxMark(fx) === mark);
  return {
    level: last?.vol !== undefined && near(last.vol, t.vol) ? 'rough' : near(t.vol, 1) ? 'new' : temp ? 'template' : 'hand',
    pan: last?.pan !== undefined && near(last.pan, t.pan) ? 'rough' : near(t.pan, 0) ? 'new' : temp ? 'template' : 'hand',
    effects: last?.fx === mark ? 'rough' : plain ? 'new' : temp ? 'template' : 'hand',
  };
}
/** (A template's pan and effects are choices; its levels were for other recordings.) */
const mayChange = (a: Aspect, w: Whose, all: boolean) => all || w === 'new' || w === 'rough' || (a === 'level' && w === 'template');

export interface Options {
  /** Do over what was set by hand too. */
  all?: boolean;
  templates?: SoundSetup[];
}

// ---- who's who ----

/** Tenths of a second it's playing in. */
const playing = (s: Sound) => {
  const gate = energyOf(s.lufs - 12);
  return s.tenths.reduce((n, v) => n + (v > gate ? 1 : 0), 0);
};

export function roles(tracks: Track[], sounds: Map<string, TrackIn>): Map<string, Role> {
  const out = new Map<string, Role>();
  const heard = tracks.filter((t) => Number.isFinite(sounds.get(t.id)?.dry?.lufs ?? NaN));
  const time = (t: Track) => playing(sounds.get(t.id)!.dry!);
  const back = (t: Track) => /\b(back|backing|bv|bvs|harmon\w*|double|dbl|choir|oohs?|aahs?)\b/i.test(t.name);
  const voices = heard.filter((t) => t.kind === 'vocal').sort((a, b) => +back(a) - +back(b) || time(b) - time(a));
  for (const t of heard) {
    if (t.kind === 'vocal') out.set(t.id, t === voices[0] ? 'lead' : 'backing');
    else if (t.kind === 'electric') out.set(t.id, (t.fx?.amp?.on && t.fx.amp.model === 'lead') || /\b(lead|solo)\b/i.test(t.name) ? 'solo' : 'rhythm');
    else out.set(t.id, t.kind === 'acoustic' || t.kind === 'bass' || t.kind === 'drums' || t.kind === 'keys' ? t.kind : 'other');
  }
  return out;
}

// ---- effects ----

/** How a kind of part's octaves usually lie, against its middle (500 Hz and 1 kHz): what's well over is too much. */
const USUAL: Record<Role, { mud: number; harsh: number; air: number }> = {
  lead: { mud: 2, harsh: -7, air: -14 },
  backing: { mud: 2, harsh: -7, air: -14 },
  acoustic: { mud: 4, harsh: -6, air: -14 },
  rhythm: { mud: 3, harsh: -3, air: -16 },
  solo: { mud: 2, harsh: -2, air: -14 },
  keys: { mud: 5, harsh: -9, air: -18 },
  other: { mud: 4, harsh: -4, air: -10 },
  bass: { mud: 99, harsh: 0, air: 0 },
  drums: { mud: 99, harsh: 99, air: 99 },
};
const power = (b: number[], ...k: number[]) => 10 * Math.log10(k.reduce((n, i) => n + 10 ** (b[i] / 10), 0) / k.length);
const half = (v: number) => Math.round(v * 2) / 2;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export interface FxChoice {
  fx: OurFx;
  why: string[];
}

/** The tone, evening out and room for one part. The make-up gain is set with the level, after. */
export function chooseFx(role: Role, s: Sound, o: { bass: boolean; parts: number; amp?: string }): FxChoice {
  const why: string[] = [];
  const fx: OurFx = {};
  const mid = power(s.bands, 3, 4);
  const u = USUAL[role];
  const mud = power(s.bands, 2) - mid - u.mud - 2;
  const harsh = power(s.bands, 5, 6) - mid - u.harsh - 2;
  const air = power(s.bands, 7) - mid - u.air - 3;
  const low = power(s.bands, 0, 1) - mid;
  const eq = { ...EQ };
  // Low down there's only room for the bass.
  let cut = ROLE[role].cut;
  if (role === 'acoustic' || role === 'keys') cut = o.bass ? cut + 20 : 50;
  eq.cut = cut;
  if (role !== 'bass' && role !== 'drums' && o.bass && low > 0) {
    eq.low = -clamp(half(low / 3), 0, 4);
    if (eq.low <= -1.5) why.push('less low end, to leave it to the bass');
  }
  const [m, h] = [clamp(half(mud / 2), 0, 4), clamp(half(harsh / 2), 0, 3)];
  // One middle band: for whichever's further out.
  if (m >= 1 && m >= h) {
    eq.freq = 300;
    eq.mid = -m;
    why.push('a little less boxiness (250 to 400 Hz)');
  } else if (h >= 1) {
    eq.freq = 3200;
    eq.mid = -h;
    why.push('a little less harshness (2 to 5 kHz)');
  }
  if (role !== 'bass' && role !== 'drums') {
    if (air > 2) {
      eq.high = -clamp(half(air / 2), 0, 3);
      if (eq.high <= -1) why.push('a softer top end');
    } else if ((role === 'lead' || role === 'acoustic') && air < -14 && s.noise < s.lufs - 35) {
      eq.high = 2;
      why.push('a touch more air at the top');
    }
  }
  if (eq.cut || eq.low || eq.mid || eq.high) fx.eq = eq;

  // Evening out: for what needs to stay put. A driven amp has already done it.
  const dense = o.amp === 'crunch' || o.amp === 'lead';
  const ratio = role === 'lead' ? 3 : role === 'backing' || role === 'bass' ? 3.5 : role === 'acoustic' ? 2 : role === 'rhythm' || role === 'solo' ? 2 : 0;
  if (ratio && !(dense && role !== 'bass') && (role === 'lead' || role === 'backing' || role === 'bass' || s.spread > 6)) {
    const noisy = s.noise > s.lufs - 25;
    fx.comp = { ...COMP, thresh: clamp(Math.round(s.loud - (s.spread > 10 ? 1 : -1)), -60, -3), ratio: noisy ? Math.min(ratio, 2) : ratio, makeup: 0 };
    why.push(s.spread > 10 ? 'loud and quiet bits evened out (compression)' : 'evened out a little (compression)');
  }
  // A little room, less when there's a lot going on.
  const wet = { lead: 0.16, backing: 0.2, acoustic: 0.14, rhythm: 0.1, solo: 0.14, keys: 0.1, other: 0.08, bass: 0, drums: 0 }[role] * (o.parts > 5 ? 0.75 : o.parts < 3 ? 1.25 : 1);
  if (wet) why.push('a little reverb');
  if (wet) fx.reverb = { on: true, kind: role === 'lead' || role === 'backing' || role === 'solo' ? 'hall' : 'room', mix: Math.round(wet * 100) / 100 };
  return { fx, why };
}

// ---- left to right ----

/** Where each sits, given what's kept in place: pairs of a kind wide apart, one alone a little to the emptier side. */
export function places(list: { id: string; role: Role; stereo?: boolean; at?: number }[], jam: number[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const x of list) out.set(x.id, x.at ?? 0);
  const free = list.filter((x) => x.at === undefined && ROLE[x.role].sides && !x.stereo);
  // Nothing to be to one side of.
  if (list.length + jam.length < 2) return out;
  let lean = jam.reduce((a, b) => a + b, 0) + list.reduce((n, x) => n + (x.at ?? 0), 0);
  const done = new Set<string>();
  for (const x of free) {
    if (done.has(x.id)) continue;
    const pair = free.filter((y) => y.role === x.role && !done.has(y.id)).slice(0, 2);
    const side = lean > 0.01 ? -1 : 1;
    if (pair.length === 2) {
      out.set(pair[0].id, side * 0.6);
      out.set(pair[1].id, side * -0.6);
      pair.forEach((y) => done.add(y.id));
    } else {
      const w = x.role === 'solo' ? 0.2 : x.role === 'other' ? 0.35 : 0.3;
      out.set(x.id, side * w);
      lean += side * w;
      done.add(x.id);
    }
  }
  return out;
}

// ---- the whole thing ----

/** What's decided before the tracks are heard through their new effects. */
export interface Draft1 {
  roles: Map<string, Role>;
  whose: Map<string, Record<Aspect, Whose>>;
  fx: Map<string, FxChoice>;
  /** The structure to measure: those effects, faders at 1, in the middle. */
  tracks: Track[];
}

const bassy = (parts: PartIn[], r: Map<string, Role>) => [...r.values()].includes('bass') || parts.some((p) => p.part === 'bass' && Number.isFinite(p.sound.lufs));

export function firstPass(st: DraftStructure, tracks: TrackIn[], parts: PartIn[], o: Options = {}): Draft1 {
  const list = st.tracks ?? [];
  const sounds = new Map(tracks.map((t) => [t.id, t]));
  const r = roles(list, sounds);
  const w = new Map(list.map((t) => [t.id, whose(t, st.rough, o.templates)]));
  const fx = new Map<string, FxChoice>();
  const out: Track[] = [];
  const n = r.size + parts.length;
  for (const t of list) {
    const role = r.get(t.id);
    if (!role) continue;
    let next = t.fx;
    if (mayChange('effects', w.get(t.id)!.effects, !!o.all)) {
      const c = chooseFx(role, sounds.get(t.id)!.dry!, { bass: bassy(parts, r), parts: n, amp: t.fx?.amp?.on ? t.fx.amp.model : undefined });
      fx.set(t.id, c);
      const { eq: _e, comp: _c, reverb: _r, ...rest } = t.fx ?? {};
      next = { ...rest, ...c.fx };
    }
    const { mute: _m, solo: _s, fx: _f, ...bare } = t;
    out.push({ ...bare, vol: 1, pan: 0, ...(next && Object.keys(next).length ? { fx: next } : {}) });
  }
  return { roles: r, whose: w, fx, tracks: out };
}

export interface Said {
  /** Empty: about the song. */
  name: string;
  text: string;
}
export interface Result {
  /** Changes the draft (inside one edit). */
  apply: (st: DraftStructure) => void;
  did: Said[];
  /** What a mix can't put right. */
  warn: Said[];
  /** Left as it was set by hand, by track. */
  kept: { name: string; what: Aspect[] }[];
  /** Nothing to hear. */
  nothing: boolean;
}

const FADER_TOP = 1.5;
/** A fader position for a gain in dB, to a hundredth. */
const faderFor = (db: number) => Math.round(clamp(fromDb(db) ** (1 / 1.5), 0.02, FADER_TOP) * 100) / 100;
const dbOfFader = (v: number) => toDb(faderGain(v));
const signed = (d: number) => `${d > 0 ? '+' : d < 0 ? '−' : ''}${Math.abs(d).toFixed(1).replace(/\.0$/, '')} dB`;
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const sideOf = (p: number) => (Math.abs(p) < 0.05 ? 'in the middle' : `${Math.abs(p) < 0.4 ? 'a little ' : ''}to the ${p < 0 ? 'left' : 'right'}`);

const ASPECT = { level: 'level', pan: 'place', effects: 'effects' } as const;
export const aspectText = (l: Aspect[]) => l.map((a) => ASPECT[a]).join(', ').replace(/, ([^,]*)$/, ' and $1');

/**
 * `wet`: each heard track again, through the effects it's going to have
 * (make-up at 0), fader at 1.
 */
export function decide(st: DraftStructure, first: Draft1, tracks: TrackIn[], wet: Map<string, Sound>, parts: PartIn[], o: Options = {}): Result {
  const all = !!o.all;
  const list = st.tracks ?? [];
  const jam = st.jam ?? defaultJam();
  const did: Said[] = [];
  const warn: Said[] = [];
  const kept: Result['kept'] = [];
  const byId = new Map(tracks.map((t) => [t.id, t]));
  const nameOf = (t: Track) => trackName(t, list.indexOf(t));
  const lufs = (id: string) => wet.get(id)?.lufs ?? -Infinity;
  const live = list.filter((t) => first.roles.has(t.id) && Number.isFinite(lufs(t.id)));
  const heardParts = parts.filter((p) => Number.isFinite(p.sound.lufs));

  for (const t of list) {
    const x = byId.get(t.id);
    const name = nameOf(t);
    if (x?.missing) warn.push({ name, text: x.missing > 1 ? `${x.missing} of its recordings aren’t on this device and couldn’t be fetched, so they aren’t counted.` : 'A recording on it isn’t on this device and couldn’t be fetched, so it isn’t counted.' });
    if (!x?.dry) continue;
    if (!Number.isFinite(x.dry.lufs)) {
      warn.push({ name, text: 'There’s nothing to hear on it: the recording is silent. Check what it was plugged into.' });
      continue;
    }
    const c = x.clip;
    if (c && c.times >= 3) warn.push({ name, text: `It was recorded too loud, so it crackles or sounds torn in places (first at ${clock(c.first)}). A mix can’t mend that: turn the input down and play it again.` });
    if (x.dry.noise > x.dry.lufs - 22) warn.push({ name, text: 'There’s a lot of noise behind it. It will be heard in the quiet bits.' });
    else if (x.dry.peak < -36) warn.push({ name, text: 'It was recorded very quietly. It’s been turned up, and its hiss with it.' });
  }
  if (!live.length && !heardParts.length) return { apply: () => {}, did, warn, kept, nothing: true };

  // ---- levels ----
  const may = (t: Track, a: Aspect) => mayChange(a, first.whose.get(t.id)![a], all);
  const partMay = (p: PartName) => {
    const v = partSettings(jam, p).vol ?? 1;
    const last = st.rough?.jam?.[p];
    return all || jam.parts?.[p]?.vol === undefined || near(v, partSettings(undefined, p).vol ?? 1) || (last !== undefined && near(last, v)) || (o.templates ?? []).some((x) => near(x.jam?.parts?.[p]?.vol ?? -1, v));
  };
  const roleOf = (t: Track) => first.roles.get(t.id)!;
  const counts = new Map<Role, number>();
  for (const t of live) counts.set(roleOf(t), (counts.get(roleOf(t)) ?? 0) + 1);
  // Two of the same share the room of one, near enough.
  const under = (t: Track) => ROLE[roleOf(t)].under + (roleOf(t) === 'lead' ? 0 : Math.min(3, (counts.get(roleOf(t))! - 1) * 1.5));
  const compOf = (t: Track) => first.tracks.find((x) => x.id === t.id)?.fx?.comp;
  /** The most the make-up gain may add: less when there's noise to bring up with it. */
  const mostUp = (t: Track) => (!may(t, 'effects') ? 0 : byId.get(t.id)!.dry!.noise > lufs(t.id) - 25 ? 12 : 24);
  /** A track's gain when it stays as it is. */
  const own = (t: Track) => dbOfFader(t.vol);

  // The level the lead sits at: what was set by hand on the tracks says it, else the usual, if the jam's parts can
  // come up that far. (A part of the jam that was set just stays where it was put.)
  const fixed = live.filter((t) => !may(t, 'level')).map((t) => ({ lead: roleOf(t) === 'lead', at: lufs(t.id) + own(t) + under(t) }));
  const says = fixed.sort((a, b) => a.at - b.at);
  const ref = says.length ? (says.find((f) => f.lead) ?? says[Math.floor(says.length / 2)]).at : Math.min(LEAD, ...heardParts.filter((p) => p.part === 'drums' || p.part === 'bass' || p.part === 'guitar').map((p) => p.sound.lufs + PART_UNDER[p.part]));
  // One too quiet to come up that far brings the rest down to it: better a quiet song than a voice that's lost.
  const voice = live.find((t) => roleOf(t) === 'lead' && may(t, 'level'));
  const reach = voice ? lufs(voice.id) + mostUp(voice) + dbOfFader(1.5) : Infinity;
  const lead = clamp(Math.min(ref, reach), -34, -12);

  /** Where each ends up, LUFS. */
  const target = new Map<string, number>();
  for (const t of live) target.set(t.id, may(t, 'level') ? lead - under(t) : lufs(t.id) + own(t));
  const partAt = new Map<PartName, number>();
  for (const p of heardParts) partAt.set(p.part, partMay(p.part) ? Math.min(p.sound.lufs, lead - PART_UNDER[p.part]) : p.sound.lufs + dbOfFader(partSettings(jam, p.part).vol ?? 1));

  // Is the voice (or what leads) on top while it's going? If not, the rest makes room.
  const front = live.find((t) => roleOf(t) === 'lead');
  let room = 0;
  if (front && live.length + heardParts.length > 1) {
    const over = onTop(front, live, wet, target, heardParts, partAt);
    if (over !== null && over < 0) {
      room = Math.min(3, half(-over));
      if (room) {
        for (const t of live) if (t !== front && may(t, 'level')) target.set(t.id, target.get(t.id)! - room * (roleOf(t) === 'bass' || roleOf(t) === 'drums' ? 0.5 : 1));
        for (const p of heardParts) if (partMay(p.part)) partAt.set(p.part, partAt.get(p.part)! - room * (p.part === 'bass' || p.part === 'drums' ? 0.5 : 1));
      }
    }
  }

  // ---- places ----
  const pans = places(
    live.map((t) => ({ id: t.id, role: roleOf(t), stereo: byId.get(t.id)?.stereo, ...(may(t, 'pan') ? {} : { at: t.pan }) })),
    heardParts.map((p) => PART_PAN[p.part] ?? 0),
  );

  // ---- as settings ----
  const set = new Map<string, { vol?: number; pan?: number; fx?: TrackFX }>();
  for (const t of live) {
    const name = nameOf(t);
    const s: { vol?: number; pan?: number; fx?: TrackFX } = {};
    const hand = (['level', 'pan', 'effects'] as Aspect[]).filter((a) => !may(t, a));
    if (hand.length) kept.push({ name, what: hand });
    const bits: string[] = [];
    const fxNow = first.tracks.find((x) => x.id === t.id)!.fx;
    let makeup = 0;
    if (may(t, 'level')) {
      const want = target.get(t.id)! - lufs(t.id);
      if (may(t, 'effects')) {
        // The make-up gain does the lifting, so the fader has room both ways.
        const most = mostUp(t);
        const comp = compOf(t);
        if (comp) makeup = clamp(half(want), 0, most);
        else if (want > 4) makeup = clamp(half(want), 0, most);
      }
      s.vol = faderFor(want - makeup);
      const step = dbOfFader(s.vol) + makeup;
      bits.push(`${Math.abs(step) < 0.5 ? 'left about as loud as it was recorded' : `turned ${step > 0 ? 'up' : 'down'} ${signed(Math.abs(step)).replace('+', '')}`} to sit ${ROLE[roleOf(t)].say}`);
      if (want - step > 1) warn.push({ name, text: `It’s too quiet to bring up to where it should be: it’s still ${signed(want - step).replace('+', '')} short.${t === voice ? ' The rest has been kept down for it.' : ''}` });
    }
    if (may(t, 'effects')) {
      const fx: TrackFX = { ...fxNow };
      // Nothing to even out, only to turn up: 1 to 1.
      if (makeup) fx.comp = fx.comp ? { ...fx.comp, makeup } : { on: true, thresh: 0, ratio: 1, makeup };
      s.fx = fx;
      bits.push(...(first.fx.get(t.id)?.why ?? []));
    }
    if (may(t, 'pan')) {
      s.pan = pans.get(t.id)!;
      if (s.pan) bits.push(sideOf(s.pan));
    }
    set.set(t.id, s);
    if (bits.length) did.push({ name, text: bits.join('; ') });
  }
  const jamSet: Partial<Record<PartName, number>> = {};
  const jamKept: string[] = [];
  const steps: string[] = [];
  for (const p of heardParts) {
    if (!partMay(p.part)) {
      jamKept.push(PART_LABELS[p.part].toLowerCase());
      continue;
    }
    const was = partSettings(jam, p.part).vol ?? 1;
    const v = Math.round(clamp(fromDb(partAt.get(p.part)! - p.sound.lufs) ** (1 / 1.5), 0.05, 1) * 100) / 100;
    jamSet[p.part] = v;
    const d = dbOfFader(v) - dbOfFader(was);
    if (Math.abs(d) >= 0.5) steps.push(`${PART_LABELS[p.part].toLowerCase()} ${d > 0 ? 'up' : 'down'} ${signed(Math.abs(d)).replace('+', '')}`);
  }
  if (steps.length) did.push({ name: 'Backing band', text: steps.join(', ') });
  if (jamKept.length) kept.push({ name: `Backing band’s ${jamKept.join(', ')}`, what: ['level'] });
  if (room) did.push({ name: '', text: `The rest came down up to ${signed(room).replace('+', '')} so the voice stays on top.` });
  for (const p of ['bass', 'drums', 'keys'] as const)
    if (counts.get(p) && heardParts.some((x) => x.part === p)) warn.push({ name: '', text: `The backing band’s ${p} ${p === 'bass' ? 'is' : 'are'} playing along with yours. Mute one of them if yours was meant to replace it.` });

  // ---- the master ----
  const mix: MixSettings = st.mix ?? MIX;
  const lastMix = st.rough?.mix;
  const mixMay = all || same(mix, MIX) || (!!lastMix && near(lastMix.vol, mix.vol) && lastMix.limiter === mix.limiter) || (o.templates ?? []).some((t) => t.mix && near(t.mix.vol, mix.vol));
  let master: MixSettings | null = null;
  if (mixMay) {
    const sum = songLoudness(live.map((t) => ({ s: wet.get(t.id)!, at: target.get(t.id)! })).concat(heardParts.map((p) => ({ s: p.sound, at: partAt.get(p.part)! }))));
    master = { vol: faderFor(clamp(MIX_LUFS - sum, -20, 5.2)), limiter: true };
    const out = Math.round(sum + dbOfFader(master.vol));
    did.push({ name: 'Master', text: `set so the song comes out around ${String(out).replace('-', '−')} LUFS (${out < MIX_LUFS - 1 ? 'on the quiet side, and as far up as it goes: mastering the album brings it up' : 'a middling loudness'}), with the limiter on to catch peaks` });
  } else kept.push({ name: 'Master', what: ['level'] });

  const muted = list.filter((t) => t.mute && t.regions.length).map(nameOf);
  if (muted.length) did.push({ name: '', text: `Muted, so left alone: ${muted.join(', ')}.` });
  const soloed = [...list.filter((t) => t.solo).map(nameOf), ...Object.entries(jam.parts ?? {}).filter(([, p]) => p?.solo).map(([k]) => PART_LABELS[k as PartName])];
  if (soloed.length) did.push({ name: '', text: `Solo is off (${soloed.join(', ')}): a mix needs everything heard.` });

  const apply = (d: DraftStructure) => {
    const mark: RoughMark = { tracks: {} };
    for (const t of d.tracks ?? []) {
      delete t.solo;
      const s = set.get(t.id);
      if (!s) continue;
      if (s.vol !== undefined) t.vol = s.vol;
      if (s.pan !== undefined) t.pan = s.pan;
      if (s.fx) {
        if (Object.keys(s.fx).length) t.fx = structuredClone(s.fx);
        else delete t.fx;
      }
      // Only what's this mix's own is marked as such.
      if (s.vol !== undefined || s.pan !== undefined || s.fx) mark.tracks![t.id] = { ...(s.vol !== undefined ? { vol: s.vol } : {}), ...(s.pan !== undefined ? { pan: s.pan } : {}), ...(s.fx ? { fx: fxMark(t.fx) } : {}) };
    }
    for (const p of Object.values(d.jam?.parts ?? {})) delete p?.solo;
    if (Object.keys(jamSet).length) {
      const j = (d.jam ??= defaultJam());
      j.parts ??= {};
      for (const [p, v] of Object.entries(jamSet) as [PartName, number][]) j.parts[p] = { ...partSettings(j, p), vol: v };
      mark.jam = jamSet;
    }
    if (master) {
      d.mix = { ...master };
      mark.mix = { ...master };
    }
    d.rough = mark;
  };
  return { apply, did, warn, kept, nothing: false };
}

/** The median, over the moments the lead's going, of how far it's over (or under) everything else, LU. */
function onTop(front: Track, live: Track[], wet: Map<string, Sound>, target: Map<string, number>, parts: PartIn[], partAt: Map<PartName, number>): number | null {
  const lead = wet.get(front.id)!;
  const others = [
    ...live.filter((t) => t !== front).map((t) => ({ s: wet.get(t.id)!, g: 10 ** ((target.get(t.id)! - wet.get(t.id)!.lufs) / 10) })),
    ...parts.map((p) => ({ s: p.sound, g: 10 ** ((partAt.get(p.part)! - p.sound.lufs) / 10) })),
  ];
  const g = 10 ** ((target.get(front.id)! - lead.lufs) / 10);
  const gate = energyOf(lead.lufs - 6);
  const diff: number[] = [];
  // Over a second at a time: a word, not a syllable.
  for (let i = 0; i + 10 <= lead.tenths.length; i += 10) {
    const sum = (x: Float32Array) => {
      let n = 0;
      for (let k = i; k < i + 10; k++) n += x[k] ?? 0;
      return n / 10;
    };
    const v = sum(lead.tenths);
    if (v < gate) continue;
    const rest = others.reduce((n, o2) => n + sum(o2.s.tenths) * o2.g, 0);
    if (rest > 0) diff.push(10 * Math.log10((v * g) / rest));
  }
  if (!diff.length) return null;
  // (Level with all of the rest together is where a voice reads clearly without shouting.)
  return diff.sort((a, b) => a - b)[Math.floor(diff.length / 2)];
}

/** About how loud the parts are together: their energies added, moment by moment. */
export function songLoudness(list: { s: Sound; at: number }[]): number {
  const len = Math.max(0, ...list.map((x) => x.s.tenths.length));
  const sum = new Float64Array(len);
  for (const { s, at } of list) {
    const g = 10 ** ((at - s.lufs) / 10);
    for (let i = 0; i < s.tenths.length; i++) sum[i] += s.tenths[i] * g;
  }
  return integrated(sum);
}

/** The half minute (or `len` seconds) with the most going on: what to compare before and after on. */
export function busiest(sounds: Sound[], len = 24): [number, number] {
  const n = Math.max(0, ...sounds.map((s) => s.tenths.length));
  const w = Math.min(n, len * 10);
  if (!w) return [0, 0];
  const each = sounds.map((s) => energyOf(s.lufs - 10));
  let best = -1;
  let at = 0;
  let sum = 0;
  const score = (i: number) => sounds.reduce((k, s, j) => k + ((s.tenths[i] ?? 0) > each[j] ? 1 : 0), 0);
  for (let i = 0; i < n; i++) {
    sum += score(i);
    if (i >= w) sum -= score(i - w);
    if (i >= w - 1 && sum > best) {
      best = sum;
      at = i - w + 1;
    }
  }
  return [at / 10, (at + w) / 10];
}
