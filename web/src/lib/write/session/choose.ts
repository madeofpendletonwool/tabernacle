// What to do with the next 25 minutes: one suggestion, and why. Pure, the
// same answer for the same situation. Every step a song could take next is
// made from what it's missing (album/stage.ts), then each rule below adds or
// takes points, and the most points wins. `points` keeps them by name.
// docs/architecture.md has the rules in words; change both.

import { songMissing, songStage, staleMix, dayOf, empty, stageRank, type RealStage } from '../album/stage';
import { couldCut, progress, songsToGo, timeLeft, trackSeconds } from '../album/goal';
import { albumFinish, masterState } from '../album/master';
import type { Album, AlbumSong, AlbumTrack, SongFacts } from '../album/types';
import { kindOf } from '../studio/place';
import { canEdit, type DraftSummary, type Idea } from '../types';
import { COUNTED, estimator, type Estimate } from './pace';
import type { PastSession, SelfNote, StepKind } from './types';

const DAY = 86_400_000;

export interface Situation {
  now: Date;
  minutes: number;
  quiet: boolean;
  albums: Album[];
  /** Drafts of their own, and others' they can change (which count when they're on an album). */
  drafts: DraftSummary[];
  ideas: Pick<Idea, 'id' | 'title' | 'kind'>[];
  history?: PastSession[];
  notes?: SelfNote[];
  /** Only this album. */
  album?: number | null;
  /** Suggestions turned down lately, by id. */
  passed?: string[];
  online?: boolean;
  /** Songs that can be opened without a connection. */
  here?: Set<number>;
  /** Where recording the parts was left (studio/tracking.ts). */
  left?: (song: number) => { track: string | null; skipped: string[] };
}

export interface Suggestion {
  /** The same thing has the same id next time. */
  id: string;
  kind: StepKind;
  song: { id: number; title: string } | null;
  album: { id: number; title: string; left: string } | null;
  /** "Record the bass". */
  what: string;
  why: string;
  est: Estimate;
  loud: boolean;
  part?: { id: string; name: string };
  /** An album's placeholder to start, an idea to use. */
  track?: number;
  idea?: number;
  note?: SelfNote;
  score: number;
  points: [rule: string, n: number][];
}

export interface Choice {
  /** Best first. */
  list: Suggestion[];
  /** When no song has a next step: why, in a sentence. */
  nothing: string;
}

// ---- how an album stands ----

interface Standing {
  album: Album;
  /** Not begun: a take now would be from before the start date. */
  before: boolean;
  dated: boolean;
  /** 0..1: how much finishing matters over starting. */
  push: number;
  behind: boolean;
  late: boolean;
  /** Songs the goal needs that nobody has begun. */
  toStart: number;
  toGo: number;
  met: boolean;
  /** Could be left out with the goal still met. */
  cut: Set<number>;
  left: string;
}

const LATE_DAYS = 4;

export function standing(a: Album, now: Date): Standing {
  const p = progress(a);
  const toGo = p.met ? 0 : songsToGo(a);
  const before = !!a.start_date && dayOf(now) < a.start_date;
  const end = a.deadline ? Date.parse(a.deadline) : 0;
  const dated = end > now.getTime();
  const rank = (t: AlbumTrack) => (t.song ? stageRank(songStage(t.song.written ? t.song : { stage: t.stage, facts: null }).stage) : 0);
  let gone = 0;
  let behind = false;
  if (dated && !before) {
    const from = a.start_date ? new Date(`${a.start_date}T00:00:00`).getTime() : Date.parse(a.created_at);
    gone = Math.max(0, Math.min(1, (now.getTime() - from) / Math.max(DAY, end - from)));
    // As if every song the goal needs moved along evenly: the furthest along are the ones that count.
    const need = Math.max(1, p.done + toGo);
    const along = a.tracks.map(rank).sort((x, y) => y - x).slice(0, need).reduce((n, r) => n + r / 5, 0) / need;
    behind = toGo > 0 && gone - along > 0.15;
  }
  const late = dated && !before && end - now.getTime() < LATE_DAYS * DAY;
  return {
    album: a,
    before,
    dated,
    push: !dated ? 0.3 : late ? 1 : Math.min(1, gone + (behind ? 0.2 : 0)),
    behind,
    late,
    toStart: Math.max(0, toGo - a.tracks.filter((t) => t.song && rank(t) < 5).length),
    toGo,
    met: p.met,
    cut: new Set(couldCut(a).map((t) => t.id)),
    left: timeLeft(a, now),
  };
}

// ---- a song's next steps ----

/** What a song brings, on an album or not. */
interface Song {
  id: number;
  title: string;
  stage: RealStage;
  facts: SongFacts;
  seconds: number;
  missing: ReturnType<typeof songMissing>;
}

type Step = Pick<Suggestion, 'kind' | 'what' | 'why' | 'loud' | 'part'> & { again?: boolean; bonus?: [string, number][] };

/** "Lead Vocal" in a sentence: "lead vocal"; "DI bass" stays. */
const low = (s: string) => s.replace(/\S+/g, (w) => (w.length > 1 && w === w.toUpperCase() ? w : w.toLowerCase()));
const list = (l: string[]) => (l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} and ${l[l.length - 1]}`);
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const cap = (s: string) => s && s[0].toUpperCase() + s.slice(1);

function steps(s: Song, x: Situation, before: boolean): Step[] {
  const out: Step[] = [];
  const { facts: f } = s;
  const lacks = (code: string) => s.missing.some((m) => m.code === code);
  const chords = lacks('chords');
  // (An instrumental: its vocal isn't needed.)
  const words = lacks('words') && !f.tracks.some((t) => t.kind === 'vocal' && t.unused);
  const need = lacks('takes') ? empty(f) : [];
  const partOf = (t: SongFacts['tracks'][number]) => low(t.name || (t.kind === 'other' ? 'next part' : kindOf(t.kind).label));

  if (!f.sections) return [{ kind: 'chords', what: 'Find its first chords', why: 'There’s nothing in it yet.', loud: false }];
  if (chords) {
    const n = f.no_chords.length;
    out.push({ kind: 'chords', what: `Find the chords for the ${low(f.no_chords[0])}`, why: n === 1 ? 'Everything else in it has chords.' : `${n} sections have none yet.`, loud: false, bonus: n === 1 ? [['last of its kind', 6]] : [] });
  }
  if (words) {
    const n = f.no_words.length;
    // The rest is recorded, and what's sung isn't written.
    const waiting = f.tracks.some((t) => t.regions) && need.every((t) => t.kind === 'vocal');
    out.push({
      kind: 'words',
      what: n && f.lines ? `Write words for the ${low(f.no_words[0])}` : 'Write some words',
      why: waiting ? 'The vocal is waiting for them. The rest is recorded.' : !f.lines ? 'It has none yet.' : n === 1 ? 'It’s the last section without any.' : `${n} sections have none yet.`,
      loud: false,
      bonus: waiting ? [['holds up the vocal', 14]] : n === 1 && f.lines ? [['last of its kind', 6]] : [],
    });
  }
  if (lacks('sections') && !chords) out.push({ kind: 'sections', what: 'Write a second section', why: 'It’s only one section so far.', loud: false });

  const written = !chords && !lacks('sections');
  if (!written) return out;
  if (lacks('arrangement') && !words) out.push({ kind: 'arrange', what: 'Arrange it', why: 'It’s written, but it doesn’t have a running order yet.', loud: false });

  if (lacks('takes')) {
    const sing = f.lines > 0 && !words;
    // Words to sing and no vocal track: the last part has nowhere to go yet.
    const noVocal = f.lines > 0 && !f.tracks.some((t) => t.kind === 'vocal');
    const can = need.filter((t) => t.kind !== 'vocal' || sing || !f.lines);
    if (!f.tracks.length || (!need.length && noVocal && sing)) {
      const it = f.tracks.length ? 'a vocal track' : 'its tracks';
      if (x.quiet || before) out.push({ kind: 'tracks', what: `Set up ${it}`, why: 'Then recording can start straight away.', loud: false });
      else out.push({ kind: 'take', what: f.tracks.length ? 'Add a vocal track and record it' : 'Add a track and record the first part', why: f.tracks.length ? 'It’s the only part missing.' : 'Nothing’s recorded yet.', loud: true });
    } else {
      const left = x.left?.(s.id);
      const skipped = (t: { id?: string }) => !!left?.skipped.some((k) => k.startsWith(`${t.id}@`));
      const open = can.filter((t) => !x.quiet || t.direct);
      const t = open.find((t) => t.id && t.id === left?.track) ?? open.find((t) => t.kind !== 'vocal' && !skipped(t)) ?? open.find((t) => !skipped(t)) ?? open[0];
      if (t) {
        const name = partOf(t);
        const others = need.filter((o) => o !== t).map(partOf);
        const last = !others.length && !noVocal && !words;
        const missing = last ? `It’s the only part missing. After that it’s ready to mix.` : others.length > 3 ? `${need.length} parts are still to record.` : others.length ? `After that, the ${list(others)}.` : 'The words come after that.';
        out.push({
          kind: 'take',
          what: `Record the ${name}`,
          why: x.quiet ? `${missing} It plugs straight in (its amp is on), so headphones will do.` : missing,
          loud: !t.direct,
          part: t.id ? { id: t.id, name } : undefined,
          bonus: last ? [['last part', 12]] : [],
        });
      }
    }
    if (before && !x.quiet && !words) out.push({ kind: 'practise', what: 'Play it through with the jam', why: 'So it’s in your hands when recording starts.', loud: true });
    // Only noise is left to make: it can still be heard.
    if (x.quiet && f.tracks.some((t) => t.regions) && !out.length) out.push({ kind: 'listen', what: 'Listen to it so far', why: 'What’s left needs some noise. Hear what you’d keep, and what you’d play again.', loud: false });
  }
  if (lacks('mixdown') && !lacks('takes')) {
    if (!f.rough) out.push({ kind: 'rough', what: 'Make a rough mix', why: 'Every part is recorded. One press sets the levels, and the rest is yours to change.', loud: false, bonus: [['all recorded', 10], ['one press', 4]] });
    out.push({ kind: 'mix', what: 'Mix it down', why: f.rough ? 'It has a rough mix. Change what you like, then make the file.' : 'Every part is recorded.', loud: false, bonus: [['all recorded', 10]] });
  }
  if (lacks('old-mixdown') && !lacks('takes')) out.push({ kind: 'mix', what: 'Mix it down again', why: staleMix(f) === 'changed' ? 'The mix has changed since the last mixdown.' : 'You’ve recorded since the last mixdown.', loud: false, again: true, bonus: [['all recorded', 10]] });
  if (s.stage === 'mixed' && !lacks('old-mixdown')) out.push({ kind: 'decide', what: 'Hear the mix, and say if it’s done', why: 'It’s mixed. That’s all that’s left.', loud: false, bonus: [['one press from done', 16]] });
  return out;
}

// ---- the choice ----

const asTrack = (d: DraftSummary): AlbumTrack => ({
  id: 0, title: '', note: '', key: '', bpm: null, energy: null, mood: '', stage: '',
  song: { id: d.id, title: d.title, artist: d.artist, key: d.key, capo: 0, tuning: '', tuning_name: '', bpm: d.bpm, time_signature: d.time_signature, duration_sec: null, draft: d.draft, access: d.access, written: true, stage: d.stage ?? '', facts: d.facts ?? null },
});

/** Everything that could be done now, best first, and never the same song twice running if another will do. */
export function choose(x: Situation): Choice {
  const online = x.online ?? true;
  const history = [...(x.history ?? [])].sort((a, b) => b.started_at.localeCompare(a.started_at));
  const estimate = estimator(history);
  const now = x.now.getTime();
  const known = new Map(x.drafts.map((d) => [d.id, d]));
  // A draft on this device may be ahead of the album's copy of it.
  const fresh = (t: AlbumTrack): AlbumTrack => {
    const d = t.song && known.get(t.song.id);
    return d?.facts ? { ...t, song: { ...t.song!, title: d.title, key: d.key, bpm: d.bpm, stage: d.stage ?? '', facts: d.facts } } : t;
  };
  const all = x.albums.filter((a) => !a.archived).map((a) => ({ ...a, tracks: a.tracks.map(fresh) }));
  const albums = all.filter((a) => !x.album || a.id === x.album).map((a) => standing(a, x.now));

  const out = new Map<string, Suggestion>();
  const add = (id: string, st: Standing | null, song: Suggestion['song'], step: Step, est: Estimate, rules: [string, number][], more: Partial<Suggestion> = {}) => {
    const points: [string, number][] = [...rules, ...(step.bonus ?? [])];
    if (st) points.push(st.dated ? ['on an album with a deadline', st.before ? 15 : 20] : ['on an album', 10]);
    // Noise is the scarcer thing: a loud quarter of an hour goes to what needs one.
    if (!x.quiet && (step.loud || step.kind === 'take')) points.push(['you can make noise', step.loud ? 24 : 16]);
    const over = est.min / x.minutes;
    points.push(over > 1 ? ['longer than you have', -Math.min(30, Math.round((over - 1) * 30))] : ['fits the time', over >= 0.5 ? 8 : 6]);
    const note = song ? x.notes?.find((n) => n.song_id === song.id && n.text) : undefined;
    if (note && now - Date.parse(note.at) < 14 * DAY) points.push(['you left yourself a note', 6]);
    // Where it was left, half done; and enough of one thing after a while.
    const [last] = history;
    const lastStep = last?.steps[last.steps.length - 1];
    let why = step.why;
    if (lastStep && song && lastStep.song_id === song.id && lastStep.kind === step.kind && !lastStep.units && COUNTED.includes(step.kind) && now - Date.parse(last.ended_at) < 4 * DAY) {
      points.push(['half done last time', 16]);
      why += ' You were on it last time.';
    } else if (step.kind === 'listen') {
      // (No hurry about hearing it.)
    } else if (st?.late && st.toGo > 0 && !st.cut.has(more.track ?? -1) && song?.id) why += ` ${cap(st.left)}, so finishing comes first.`;
    else if (st?.behind && st.toGo > 0 && song) why += ` ${count(st.toGo, 'song')} to finish, ${st.left}.`;
    const row = inARow(history, song?.id ?? null, step.kind, now);
    if (row.n > (row.moved ? 3 : 1)) points.push(['several sessions running', -Math.min(40, (row.n - (row.moved ? 3 : 1)) * 10)]);
    if (x.passed?.includes(id)) points.push(['turned down lately', -30]);
    const { again: _, bonus: __, ...rest } = step;
    const s: Suggestion = {
      ...rest, ...more, id, song, why, est, note, points,
      album: st && { id: st.album.id, title: st.album.title, left: st.left },
      score: points.reduce((n, p) => n + p[1], 0),
    };
    // (A song on two albums: the one that wants it more.)
    if (!out.has(id) || out.get(id)!.score < s.score) out.set(id, s);
  };

  const offer = (t: AlbumTrack, st: Standing | null, extra: [string, number][]) => {
    const g = t.song as AlbumSong;
    if (!g.written || !g.facts || !canEdit(g.access) || (!online && x.here && !x.here.has(g.id))) return 0;
    const song: Song = { id: g.id, title: g.title || 'Untitled', stage: songStage(g).stage, facts: g.facts, seconds: trackSeconds(t).seconds, missing: songMissing(g) };
    // (Done, but what would be exported isn't what it plays any more: that's still to do.)
    if (song.stage === 'done' && !song.missing.length) return 0;
    const list = steps(song, x, !!st?.before);
    for (const step of list) {
      const rules: [string, number][] = [...extra];
      const rank = stageRank(song.stage);
      if (rank) rules.push(['how far along it is', Math.round(6 * rank * (1 + (st?.push ?? 0.3)))]);
      if (st?.before) {
        if (step.kind === 'take') {
          rules.push(['would be from before the start', -100]);
          step.why = `It would count as recorded before ${day(st.album.start_date!)}.`;
        } else if (step.kind === 'rough' || step.kind === 'mix' || step.kind === 'decide') rules.push(['can wait for the start', -30]);
        else rules.push(['getting ready for the start', step.kind === 'practise' ? 0 : step.kind === 'tracks' ? 6 : 10]);
      } else {
        if (step.kind === 'take') rules.push(['recording', 12]);
        if (step.kind === 'chords' || step.kind === 'words') rules.push(['writing', 8]);
        if (st?.late && step.kind === 'arrange') rules.push(['a song can do without it now', -15]);
      }
      if (step.kind === 'listen') rules.push(['nothing gets finished by it', -12]);
      if (step.kind === 'chords') rules.push(['chords come first', 4]);
      if (st && !st.before && st.cut.has(t.id) && st.push > 0.5) rules.push(['the album can do without it', -25]);
      if (st?.met) rules.push(['the goal is met', -15]);
      add(`${step.kind}:${song.id}`, st, { id: song.id, title: song.title }, step, estimate(step.kind, song.seconds, step.again), rules, { track: t.id });
    }
    return list.length;
  };

  let open = 0;
  const onAny = new Set(all.flatMap((a) => a.tracks.flatMap((t) => (t.song ? [t.song.id] : []))));
  for (const st of albums) {
    for (const t of st.album.tracks) if (t.song) open += offer(t, st, []);
    /** Beginning something: good early on, wrong near the end. */
    const begin: [string, number][] = st.late ? [['too late to start another', -80]] : [st.toStart ? ['songs still to start', Math.round(12 * (1 - 2 * st.push))] : ['enough songs begun', -20]];
    const whole = st.album.goal.min ?? st.album.tracks.length;
    const why = st.toStart ? (st.toStart >= whole ? `Nothing on ${st.album.title} is begun yet.` : `${count(st.toStart, 'song')} for ${st.album.title} ${st.toStart === 1 ? 'isn’t' : 'aren’t'} begun yet.`) : '';
    const { id, title } = st.album;
    if (online) {
      for (const t of st.album.tracks.filter((t) => !t.song && !t.gone).slice(0, 3)) {
        open++;
        const step: Step = { kind: 'start', what: 'Start this song', why: t.note ? `You noted: “${t.note.split('\n')[0]}”` : 'It’s only a title so far.', loud: false };
        add(`start:t${t.id}`, st, { id: 0, title: t.title || 'An untitled track' }, step, estimate('start', 0), begin, { track: t.id });
      }
      if (st.toStart && x.ideas.length) offerIdea(`${st.toStart > 1 ? `${title} needs ${st.toStart} more songs` : `${title} needs one more song`}, and ${x.ideas.length === 1 ? 'this idea is' : `${x.ideas.length} ideas are`} waiting.`, st, [...begin, ['it has a beginning', 8]]);
    }
    // The album itself, once its songs are mixed: making them sit together, then the files.
    const mixed = st.album.tracks.filter((t) => t.song?.mix);
    if (online && mixed.length > 1) {
      const f = albumFinish(st.album);
      const todo = mixed.filter((t) => masterState(f, t) !== 'ok').length;
      const unmixed = st.album.tracks.length - mixed.length;
      const rules: [string, number][] = [['finishing the album', Math.round(30 * st.push)], ...(unmixed ? ([['songs still to mix', -25]] as [string, number][]) : ([['every song is mixed', 25]] as [string, number][]))];
      const all = unmixed ? `${mixed.length} of its songs have a mixdown.` : 'Every song has a mixdown.';
      if (todo) {
        open++;
        const again = todo < mixed.length;
        add(`master:a${id}`, st, null, { kind: 'master', what: again ? `Master ${count(todo, 'song')} again` : 'Master the album', why: again ? `${todo === 1 ? 'One has' : `${todo} have`} changed, or ${todo === 1 ? 'isn’t' : 'aren’t'} mastered yet.` : `${all} This makes them sound like one record.`, loud: false }, estimate('master', 0), rules);
      } else if (!unmixed) {
        open++;
        add(`export:a${id}`, st, null, { kind: 'export', what: 'Make the album’s files', why: 'Every song is mastered. This makes the zip, and the one MP3 to send.', loud: false }, estimate('export', 0), rules);
      }
    }
    // Enough ideas for the songs that are missing: use those first.
    if (!x.quiet && st.toStart > 2 * x.ideas.length) add(`noodle:a${id}`, st, null, { ...NOODLE, why: `${why} It listens, and keeps the good bits.` }, estimate('noodle', 0), begin);
    if (x.quiet && online && st.toStart && !x.ideas.length) add(`new:a${id}`, st, null, { ...NEW, why }, estimate('new', 0), [...begin, ['from nothing', -6]]);
  }
  if (!x.album) {
    for (const d of x.drafts) {
      if (onAny.has(d.id) || !d.mine || !d.draft) continue;
      const recent = now - Date.parse(d.updated_at) < 7 * DAY;
      open += offer(asTrack(d), null, recent ? [['worked on this week', 6]] : []);
    }
    if (online && x.ideas.length && !out.has(`idea:${x.ideas[0].id}`)) offerIdea(x.ideas.length === 1 ? 'It’s been waiting in your inbox.' : `The newest of ${x.ideas.length} in your inbox.`, null, []);
  }
  function offerIdea(why: string, st: Standing | null, rules: [string, number][]) {
    const [i] = x.ideas;
    const title = i.title || (i.kind === 'audio' ? 'Riff' : i.kind === 'progression' ? 'Progression' : 'Words');
    add(`idea:${i.id}`, st, null, { kind: 'idea', what: `Make a draft from “${title}”`, why, loud: false }, estimate('idea', 0), rules, { idea: i.id });
  }

  // There's always something to play, or somewhere to write.
  let nothing = '';
  if (!open) {
    const where = x.album ? all.find((a) => a.id === x.album)?.title : '';
    const songs = x.album ? (all.find((a) => a.id === x.album)?.tracks.length ?? 0) : onAny.size + x.drafts.filter((d) => d.mine).length;
    const waiting = albums.some((s) => s.album.tracks.some((t) => t.song?.written && t.song.facts && songStage(t.song).stage !== 'done')) || (!x.album && x.drafts.some((d) => d.mine && d.draft && d.facts && songStage({ stage: d.stage, facts: d.facts }).stage !== 'done'));
    if (!songs) nothing = where ? `There are no songs on ${where} yet.` : 'There are no songs yet.';
    else if (waiting) nothing = online ? 'What’s left in your songs needs some noise.' : 'None of your songs that need something are saved on this device.';
    else nothing = where ? `Everything on ${where} is done.` : 'Every song is done.';
  }
  const loose = [['nothing else', 0]] as [string, number][];
  if (!x.quiet && ![...out.values()].some((s) => s.kind === 'noodle')) add('noodle', null, null, { ...NOODLE, why: 'It listens while you play, and keeps the good bits.' }, estimate('noodle', 0), [['no song asks for it', -25]]);
  if (online && ![...out.values()].some((s) => s.kind === 'new')) add('new', null, null, { ...NEW, why: 'Pick a key and tap some chords, or jot some words.' }, estimate('new', 0), x.quiet ? loose : [['no song asks for it', -25]]);

  // Best first; a song already in the list steps back a little for another,
  // and after four of a kind come the others that need doing (starting
  // something new isn't one), or ten mixed songs would hide them.
  const list: Suggestion[] = [];
  const rest = [...out.values()];
  const seen = new Map<number, number>();
  const kinds = new Map<StepKind, number>();
  const like = (s: Suggestion) => (s.kind === 'rough' ? 'mix' : s.kind);
  const enough = (s: Suggestion) => (s.kind === 'noodle' || s.kind === 'new' ? [...kinds.values()].some((n) => n >= 4) : (kinds.get(like(s)) ?? 0) >= 4);
  while (rest.length) {
    const at = (s: Suggestion) => s.score - 12 * (seen.get(s.song?.id ?? 0) ?? 0) - (enough(s) ? 100 : 0);
    let b = 0;
    for (let i = 1; i < rest.length; i++) if (at(rest[i]) > at(rest[b])) b = i;
    const [s] = rest.splice(b, 1);
    if (s.song?.id) seen.set(s.song.id, (seen.get(s.song.id) ?? 0) + 1);
    kinds.set(like(s), (kinds.get(like(s)) ?? 0) + 1);
    list.push(s);
  }
  return { list, nothing };
}

const NOODLE = { kind: 'noodle', what: 'Noodle for a new idea', loud: true } as const;
const NEW = { kind: 'new', what: 'Start something new', loud: false } as const;

const day = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { month: 'long', day: 'numeric' });

/** The latest sessions, one after another, spent on this song (or, without one, on this kind of thing), and whether any of it got finished. */
function inARow(history: PastSession[], song: number | null, kind: StepKind, now: number): { n: number; moved: boolean } {
  let n = 0;
  let moved = false;
  for (const s of history) {
    const on = s.steps.filter((t) => (song ? t.song_id === song : !t.song_id && t.kind === kind));
    if (!on.length || now - Date.parse(s.ended_at) > 10 * DAY) break;
    n++;
    moved ||= on.some((t) => t.units > 0);
  }
  return { n, moved };
}

/** Where it starts: the exact place. (A placeholder has to become a draft first.) */
export function landing(s: Pick<Suggestion, 'kind' | 'song' | 'part' | 'idea'> & { album?: Pick<NonNullable<Suggestion['album']>, 'id'> | null }, song = s.song?.id): string {
  if (s.kind === 'noodle') return '/write/noodle';
  if (s.kind === 'new') return '/write?new=1';
  if (s.kind === 'idea') return `/write?draft=${s.idea}`;
  if (s.kind === 'master' || s.kind === 'export') return `/write/albums/${s.album!.id}?go=finish`;
  if (s.kind === 'take' && s.part) return `/write/${song}?tracking=1&part=${encodeURIComponent(s.part.id)}`;
  return `/write/${song}?go=${s.kind === 'take' ? 'tracks' : s.kind === 'start' ? 'chords' : s.kind}`;
}
