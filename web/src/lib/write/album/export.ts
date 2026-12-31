// What goes in an album's files: names, tags, the text beside them, the one
// MP3 small enough to send, and what to look over first. Pure; finishing.svelte.ts
// does the work.

import { played, sectionLabel } from '../content';
import { type DraftStructure, migrateStructure } from '../types';
import { goalText, hasGoal, isRpm, progress, trackSeconds, trackTitle } from './goal';
import { albumFinish, lengthOf, masterState, type Shape, shapeOf } from './master';
import { earlyTakes, STALE_MIX, staleMix } from './stage';
import type { Album, AlbumTrack, MasterResult } from './types';

export type Format = 'mp3' | 'flac' | 'wav';
export const FORMATS: { id: Format; label: string; note: string; /** Bytes a second, about. */ size: number }[] = [
  { id: 'mp3', label: 'MP3', note: 'Small. Plays anywhere', size: 40_000 },
  { id: 'flac', label: 'FLAC', note: 'Full quality, half the size of WAV', size: 170_000 },
  { id: 'wav', label: 'WAV', note: 'Biggest. For sites that ask for it', size: 192_000 },
];

/** The most the RPM Challenge takes for its one MP3, and about how long it may be. */
export const MOST_BYTES = 10_000_000;
export const MOST_SECONDS = 7 * 60;
const RATES = [320, 256, 224, 192, 160, 128, 112, 96, 80, 64, 56, 48, 40, 32];

/** Bytes of an MP3 at a steady rate, a frame or three over for its ends. */
export const mp3Bytes = (seconds: number, kbps: number) => Math.ceil((seconds * kbps * 1000) / 8) + 4 * Math.ceil((kbps * 144) / 48);
/** The best rates that fit with `tag` bytes of labels, best first (the file is measured once it's made). */
export const ratesThatFit = (seconds: number, tag: number, most = MOST_BYTES) => RATES.filter((k) => mp3Bytes(seconds, k) + tag <= most);

/** For a file on any system: no reserved characters, no dots or spaces at the end, not too long. */
export function safeName(s: string, fallback = 'Untitled'): string {
  const t = s
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100)
    .replace(/^\.+|[. ]+$/g, '');
  return !t ? fallback : /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(t) ? `${t}_` : t;
}
export const fileNameOf = (n: number, of: number, title: string, f: Format) => `${String(n).padStart(Math.max(2, String(of).length), '0')} ${safeName(title)}.${f}`;

/** Short, and different for anything that would change the audio in the file. */
export function audioKey(mix: string, r: MasterResult, s: Shape, f: Format): string {
  const text = JSON.stringify(['v1', mix, r.key, r.low, r.high, s.from, s.to, s.fadeIn, s.fadeOut, s.gap]);
  let [a, b] = [0x811c9dc5, 0x1000193];
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 0x01000193) >>> 0;
    b = Math.imul(b ^ text.charCodeAt(i), 0x85ebca6b) >>> 0;
  }
  return `${a.toString(36)}${b.toString(36)}.${f}`;
}

export interface Out {
  t: AlbumTrack;
  /** Its number in the files: the ones without a mixdown aren't counted. */
  n: number;
}
/** The songs that go in, numbered in album order. */
export const going = (a: Album): Out[] => a.tracks.filter((t) => t.song?.mix && !(t.master?.mix === t.song.mix.uid && t.master.heard.lufs <= -99)).map((t, i) => ({ t, n: i + 1 }));

const clock = (s: number) => {
  const n = Math.round(s);
  return n >= 3600 ? `${Math.floor(n / 3600)}:${String(Math.floor((n % 3600) / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}` : `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
};
export { clock as lengthText };

/** The words of a song as sung: every section in order, one that comes round again written out again. */
export function lyricsOf(structure: DraftStructure): string {
  const out: string[] = [];
  for (const p of played(migrateStructure(structure))) {
    const lines = p.src.lyrics.map((l) => l.text.trim()).filter(Boolean);
    if (!lines.length) continue;
    out.push([`[${sectionLabel(p.sec)}]`, ...lines].join('\n'));
  }
  return out.join('\n\n');
}

export function sheet(a: Pick<Album, 'title' | 'artist'>, year: number | undefined, songs: { n: number; title: string; seconds: number; lyrics?: string }[]): string {
  const total = songs.reduce((n, s) => n + s.seconds, 0);
  const head = [a.title || 'Untitled', a.artist, year ? String(year) : ''].filter(Boolean);
  const wide = Math.max(...songs.map((s) => String(s.n).length), 2);
  const list = songs.map((s) => `${String(s.n).padStart(wide, ' ')}. ${s.title} (${clock(s.seconds)})`);
  const words = songs.filter((s) => s.lyrics).map((s) => `${s.n}. ${s.title}\n\n${s.lyrics}`);
  return [head.join('\n'), [...list, '', `${songs.length} ${songs.length === 1 ? 'song' : 'songs'}, ${clock(total)}`].join('\n'), ...words].join('\n\n\n') + '\n';
}

// ---- before exporting ----

export interface Check {
  /** note: worth a look. Nothing here stops an export. */
  ok: boolean;
  text: string;
  /** Which songs. */
  songs?: string[];
}

export function checklist(a: Album): Check[] {
  const out: Check[] = [];
  const f = albumFinish(a);
  const songs = (l: AlbumTrack[]) => l.map(trackTitle);
  const count = (n: number) => `${n} ${n === 1 ? 'song' : 'songs'}`;
  const inIt = going(a);
  const seconds = inIt.reduce((n, { t }, i) => n + (t.master?.heard && t.master.mix === t.song!.mix!.uid ? lengthOf(shapeOf(t, t.master.heard, i === inIt.length - 1)) : t.song!.mix!.duration_ms / 1000), 0);
  if (hasGoal(a.goal)) {
    const met = (a.goal.min != null && inIt.length >= a.goal.min) || (a.goal.sec != null && inIt.length > 0 && seconds >= a.goal.sec);
    out.push({ ok: met, text: `${met ? 'It meets the goal' : 'It doesn’t meet the goal yet'}: ${goalText(a.goal)}. It has ${count(inIt.length)}, ${clock(seconds)}.` });
    if (a.goal.max != null && inIt.length > a.goal.max) out.push({ ok: false, text: `That’s more than ${count(a.goal.max)}, the most this kind of release takes.` });
    const p = progress(a);
    if (met && !p.met) out.push({ ok: false, text: 'Some songs aren’t marked done.', songs: songs(inIt.map((x) => x.t).filter((t) => t.song?.stage !== 'done')) });
  } else if (inIt.length) out.push({ ok: true, text: `${count(inIt.length)}, ${clock(seconds)}.` });

  const none = a.tracks.filter((t) => !t.song?.mix);
  if (none.length) out.push({ ok: false, text: `No mixdown, so left out: ${count(none.length)}. Mix ${none.length === 1 ? 'it' : 'them'} down in the editor.`, songs: songs(none) });
  else if (inIt.length) out.push({ ok: true, text: 'Every song has a mixdown.' });
  const silent = a.tracks.filter((t) => t.song?.mix && !inIt.some((x) => x.t === t));
  if (silent.length) out.push({ ok: false, text: 'Nothing to hear in the mixdown, so left out.', songs: songs(silent) });

  for (const why of ['recorded', 'changed'] as const) {
    const old = inIt.map((x) => x.t).filter((t) => t.song!.facts && staleMix(t.song!.facts) === why);
    if (old.length) out.push({ ok: false, text: `${STALE_MIX[why]}. The older mixdown goes in unless you mix down again.`, songs: songs(old) });
  }
  const small = inIt.map((x) => x.t).filter((t) => t.song!.mix!.mime === 'audio/mpeg');
  if (small.length) out.push({ ok: false, text: 'The mixdown is a small MP3. It works, but a full-quality one sounds a little better: mix down again with “full quality” on.', songs: songs(small) });

  const todo = inIt.map((x) => x.t).filter((t) => masterState(f, t) !== 'ok');
  if (todo.length) out.push({ ok: false, text: `${todo.length === inIt.length ? 'Not mastered yet' : 'The master is missing or out of date'}. That’s done first when you export.`, songs: todo.length === inIt.length ? undefined : songs(todo) });
  else if (inIt.length) out.push({ ok: true, text: 'Every master is up to date.' });

  const early = a.tracks.filter((t) => earlyTakes(t, a.start_date) > 0);
  if (early.length) out.push({ ok: false, text: 'Has takes from before the album’s start date.', songs: songs(early) });
  const bare = inIt.filter(({ t }) => !t.song!.title.trim() || /^untitled\b/i.test(t.song!.title.trim()));
  if (bare.length) out.push({ ok: false, text: `No title: track ${bare.map((x) => x.n).join(', ')}.` });
  if (!a.artist.trim()) out.push({ ok: false, text: 'No artist name. Add it under Details, and it goes in the files.' });
  if (isRpm(a.preset)) {
    const pick = f.pick ? inIt.find((x) => x.t.id === f.pick) : undefined;
    if (!pick) out.push({ ok: false, text: 'Pick the one song to send as an MP3.' });
    else {
      const s = pickSeconds(pick.t);
      out.push({ ok: s < MOST_SECONDS, text: s < MOST_SECONDS ? `${trackTitle(pick.t)} is the song to send (${clock(s)}).` : `${trackTitle(pick.t)} runs ${clock(s)}. The song you send should be under about 7 minutes.` });
    }
  }
  return out;
}

export const pickSeconds = (t: AlbumTrack) => (t.master?.heard && t.master.mix === t.song?.mix?.uid ? lengthOf(shapeOf(t, t.master.heard, true)) : t.song?.mix ? t.song.mix.duration_ms / 1000 : trackSeconds(t).seconds);
