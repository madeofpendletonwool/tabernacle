// Plays a tab block (see tabplay.ts) through the audio engine: notes are
// scheduled a little ahead on the audio clock, each string damps its last
// note when it plays again, hammer-ons, pull-offs and slides glide the
// ringing note instead of picking a new one. `tabPlayer` follows the
// subdivision being heard, for the moving cursor. One block plays at a
// time, app-wide; starting a strumming pattern doesn't stop it, but a new
// block does.

import { prefs } from '../settings.svelte';
import { claimAudio } from './exclusive';
import { locate, planNotes, stepAt, stepSeconds, type Grid, type TabNote, type TabPlan } from '../tabplay';
import { audioTime, outputDelay, pluckAt, stopStrings, unlockAudio, type NoteHandle } from './engine';
import type { Timbre } from './synth';

const TAB_AUDIO = Symbol('tab');

export const tabPlayer = $state({
  /** Which block is playing (the caller's key), or '' when stopped. */
  key: '',
  playing: false,
  /** The subdivision being heard (-1: none yet). */
  step: -1,
  /** Cursor: the line in the block the group starts on, how many lines it covers, and the text column. */
  row: -1,
  rows: 0,
  col: -1,
  /** 0.5–1 of the song's tempo. */
  speed: 1,
  /** What one character of tab is: an 8th or a 16th. */
  grid: 16 as Grid,
  loop: false,
});

export const SPEEDS = [0.5, 0.6, 0.7, 0.75, 0.8, 0.9, 1];

const LOOKAHEAD = 0.15;
const TICK_MS = 25;

interface Run {
  key: string;
  plan: TabPlan;
  notes: (TabNote & { at: number; group: number })[];
  bpm: number;
  timbre: (instrument: string) => Timbre;
}

let run: Run | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let frame = 0;
/** Audio time of subdivision 0 of the current pass. */
let start = 0;
let sec = 0.125;
/** Next note (index into run.notes) to schedule, and the pass it's in. */
let next = 0;
let pass = 0;
let strings = new Map<string, NoteHandle>();

const timbreOf = (inst: string): Timbre => (inst === 'bass' ? 'bass' : inst === 'ukulele' ? 'ukulele' : 'guitar');

function schedule() {
  const now = audioTime();
  const r = run;
  if (!r || now === null) return;
  const horizon = now + LOOKAHEAD;
  for (;;) {
    if (next >= r.notes.length) {
      if (!tabPlayer.loop) break;
      // The next pass starts where this one ends.
      next = 0;
      pass++;
    }
    const n = r.notes[next];
    const t = start + (pass * r.plan.length + n.at) * sec;
    if (t > horizon) break;
    next++;
    if (t < now - 0.05) continue; // fell behind (tab in the background): skip, don't pile up
    play(n, t);
  }
}

function play(n: TabNote & { at: number; group: number }, t: number) {
  const r = run!;
  const g = r.plan.groups[n.group];
  const timbre = r.timbre(g.instrument);
  const key = `${n.group}:${n.string}`;
  const ringing = strings.get(key);
  if ((n.kind === 'legato' || n.kind === 'slide') && ringing) {
    ringing.glide(n.midi, t, n.kind === 'slide' ? Math.min(0.12, sec * 0.8) : 0);
    ringing.midi = n.midi;
  } else {
    ringing?.stop(t);
    const h = pluckAt(n.midi, t, { timbre, volume: prefs.volume, level: n.ghost ? 0.45 : n.kind === 'muted' ? 0.8 : 1, muted: n.kind === 'muted' });
    if (h && n.kind !== 'muted') strings.set(key, h);
    else strings.delete(key);
  }
  if (n.bendTo) strings.get(key)?.glide(n.bendTo, t + sec * 0.6, Math.max(0.08, sec * 1.4));
  // Let notes ring at most a bar or so: dry, like a real hand on the strings.
  // (The next note on the string damps it anyway.)
}

function follow() {
  const now = audioTime();
  const r = run;
  if (r && now !== null) {
    const el = now - outputDelay() - start;
    const step = el < 0 ? -1 : stepAt(el, sec, r.plan.length, tabPlayer.loop);
    if (!tabPlayer.loop && step >= r.plan.length) {
      stopTab();
      return;
    }
    if (step !== tabPlayer.step) {
      tabPlayer.step = step;
      const at = locate(r.plan, Math.max(0, step));
      if (at) {
        tabPlayer.row = at.row;
        tabPlayer.rows = at.rows;
        tabPlayer.col = at.col;
      }
    }
  }
  frame = requestAnimationFrame(follow);
}

function onHidden() {
  if (document.visibilityState === 'hidden') stopTab();
}

/**
 * Play a block's tab from its start (or from `fromStep`). Call from a tap or
 * click (it starts the audio). Playing another block stops this one.
 */
export function playTab(key: string, plan: TabPlan, bpm: number | null, fromStep = 0): boolean {
  stopTab();
  const c = unlockAudio();
  if (!c) return false;
  run = { key, plan, notes: planNotes(plan), bpm: bpm && bpm > 0 ? bpm : 90, timbre: timbreOf };
  tabPlayer.key = key;
  tabPlayer.playing = true;
  tabPlayer.step = -1;
  claimAudio(TAB_AUDIO, stopTab);
  const at = locate(plan, fromStep) ?? locate(plan, 0);
  if (at) Object.assign(tabPlayer, { row: at.row, rows: at.rows, col: at.col });
  begin(fromStep, 0.08);
  timer = setInterval(schedule, TICK_MS);
  frame = requestAnimationFrame(follow);
  document.addEventListener('visibilitychange', onHidden);
  return true;
}

/** (Re)start the clock so subdivision `step` sounds `lead` seconds from now. */
function begin(step: number, lead: number) {
  const r = run!;
  sec = stepSeconds(r.bpm, tabPlayer.grid, tabPlayer.speed);
  const now = audioTime() ?? 0;
  start = now + lead - step * sec;
  pass = 0;
  next = r.notes.findIndex((n) => n.at >= step);
  if (next < 0) next = r.notes.length;
  schedule();
}

/** Speed or grid changed while playing: carry on from the current spot at the new pace. */
function repace() {
  if (!run) return;
  const now = audioTime() ?? 0;
  const el = now - start;
  const at = el < 0 ? 0 : (el / sec) % run.plan.length;
  for (const h of strings.values()) h.stop(now);
  strings = new Map();
  begin(Math.ceil(at), 0.05);
}

export function setTabSpeed(v: number) {
  tabPlayer.speed = Math.min(1, Math.max(0.5, v));
  repace();
}

export function setTabGrid(g: Grid) {
  tabPlayer.grid = g;
  repace();
}

export function toggleTabLoop() {
  tabPlayer.loop = !tabPlayer.loop;
}

export function stopTab(): void {
  if (timer) clearInterval(timer);
  cancelAnimationFrame(frame);
  timer = null;
  if (run) {
    const now = audioTime();
    for (const h of strings.values()) h.stop(now ?? 0);
    if (now !== null) stopStrings(now);
  }
  strings = new Map();
  run = null;
  tabPlayer.key = '';
  tabPlayer.playing = false;
  tabPlayer.step = -1;
  tabPlayer.row = -1;
  tabPlayer.col = -1;
  document.removeEventListener('visibilitychange', onHidden);
}

/** Stop only if `key` is what's playing (a component going away). */
export function stopTabIf(prefix: string): void {
  if (tabPlayer.key.startsWith(prefix)) stopTab();
}
