// Sound templates: a draft's setup (tracks without recordings, master,
// backing jam) kept by name, and put onto another draft. Pure; the editor
// runs it inside one DraftDoc.edit, so it's one step to undo and goes
// through the same merge and save as any edit.
//
// Applying never touches a region or a take, and never removes or renames a
// track. A template's track goes onto the draft's track of the same kind and
// name; failing that, onto the only one of its kind (when the template has
// one left of it too) or an unnamed one; failing that it's added, while
// there's room.

import { MAX_TRACKS } from '../studio/place';
import { newSectionId, type DraftStructure, type JamSettings, type Track } from '../types';
import { same } from '../merge';
import type { SetupTrack, SoundSetup } from './types';

const copy = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

/** What a template keeps of a draft. Mute and solo are of the moment: left out. */
export function setupOf(st: DraftStructure): SoundSetup {
  const out: SoundSetup = {
    tracks: (st.tracks ?? []).map((t) => ({ name: t.name, kind: t.kind, ...(t.color ? { color: t.color } : {}), vol: t.vol, pan: t.pan, ...(t.fx ? { fx: t.fx } : {}) })),
  };
  if (st.mix) out.mix = st.mix;
  if (st.jam) out.jam = withoutSolo(st.jam);
  return copy(out);
}

function withoutSolo(jam: JamSettings): JamSettings {
  const j = copy(jam);
  for (const p of Object.values(j.parts ?? {})) delete p?.solo;
  return j;
}

export const isEmptySetup = (s: SoundSetup) => !s.tracks.length && !s.mix && !s.jam;

/** What applying a template does, to read first. */
export interface TemplatePlan {
  changed: { name: string; what: string[] }[];
  added: string[];
  /** Tracks of the template there's no room for (8 at most). */
  noRoom: string[];
  /** The draft's own tracks it leaves as they are. */
  kept: string[];
  mix: boolean;
  jam: boolean;
  /** It would change nothing. */
  nothing: boolean;
}

const norm = (s: string) => s.trim().toLowerCase();
const nameOf = (t: { name: string; kind: string }) => t.name || t.kind[0].toUpperCase() + t.kind.slice(1);

/** Which of the draft's tracks each of the template's goes onto. */
function match(tracks: Track[], setup: SetupTrack[]): Map<SetupTrack, Track> {
  const out = new Map<SetupTrack, Track>();
  const left = new Set(tracks);
  const take = (s: SetupTrack, t: Track | undefined) => {
    if (!t) return;
    out.set(s, t);
    left.delete(t);
  };
  for (const s of setup) take(s, [...left].find((t) => t.kind === s.kind && norm(t.name) === norm(s.name)));
  for (const s of setup) {
    if (out.has(s)) continue;
    const mine = [...left].filter((t) => t.kind === s.kind);
    const theirs = setup.filter((x) => !out.has(x) && x.kind === s.kind);
    take(s, mine.length === 1 && theirs.length === 1 ? mine[0] : mine.find((t) => !t.name.trim()));
  }
  return out;
}

/** Puts a template on a draft's structure (changed in place) and says what it did. */
export function applyTemplate(st: DraftStructure, setup: SoundSetup): TemplatePlan {
  const plan: TemplatePlan = { changed: [], added: [], noRoom: [], kept: [], mix: false, jam: false, nothing: false };
  const tracks = [...(st.tracks ?? [])];
  const onto = match(tracks, setup.tracks);
  const ids = new Set(tracks.map((t) => t.id));
  for (const s of setup.tracks) {
    const t = onto.get(s);
    if (!t) {
      if (tracks.length >= MAX_TRACKS) {
        plan.noRoom.push(nameOf(s));
        continue;
      }
      const id = newSectionId(ids);
      ids.add(id);
      tracks.push({ id, ...copy(s), regions: [] });
      plan.added.push(nameOf(s));
      continue;
    }
    const what: string[] = [];
    if (t.vol !== s.vol) what.push('volume');
    if (t.pan !== s.pan) what.push('pan');
    if (!same(t.fx ?? {}, s.fx ?? {})) what.push('effects');
    if (!what.length) continue;
    t.vol = s.vol;
    t.pan = s.pan;
    if (s.fx) t.fx = copy(s.fx);
    else delete t.fx;
    plan.changed.push({ name: nameOf(t), what });
  }
  const used = new Set(onto.values());
  plan.kept = (st.tracks ?? []).filter((t) => !used.has(t)).map(nameOf);
  if (tracks.length) st.tracks = tracks;
  if (setup.mix && !same(st.mix, setup.mix)) {
    st.mix = copy(setup.mix);
    plan.mix = true;
  }
  if (setup.jam && !same(st.jam && withoutSolo(st.jam), setup.jam)) {
    st.jam = copy(setup.jam);
    plan.jam = true;
  }
  plan.nothing = !plan.changed.length && !plan.added.length && !plan.mix && !plan.jam;
  return plan;
}

/** The same, on a copy: what it would do. */
export const previewTemplate = (st: DraftStructure, setup: SoundSetup): TemplatePlan => applyTemplate(copy(st), setup);
