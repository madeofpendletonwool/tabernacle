// The tuner and metronome as sheets over whatever page is open: which one
// is showing, and the song (if any) that opened it, for its tuning and tempo.

import { loadPageTempo, loadSongTempo, metro } from './metronome/metronome.svelte';
import { meterFor } from './metronome/rhythm';
import { validBpm } from './tempo';

export interface SongTools {
  /** Tells one open song apart from the next (the reader instance). */
  key: string;
  title: string;
  bpm: number | null;
  timeSig: string;
  tuning: string;
  tuningName: string;
  /** The reader's instrument: guitar, bass, ukulele or piano. */
  instrument: string;
  /** The viewer may change the song's tempo. */
  canEdit: boolean;
  /** Save a BPM to the song (the reader's tempo save, permission checked there). */
  saveBpm?: (bpm: number) => void;
}

export type ToolName = 'tuner' | 'metronome';

export const tools = $state({
  sheet: null as ToolName | null,
  song: null as SongTools | null,
});

export function openTool(which: ToolName) {
  // A metronome that isn't running starts from the song's tempo (or the page's own).
  if (which === 'metronome' && !metro.running) {
    const s = tools.song;
    if (s) loadSongTempo(validBpm(s.bpm) ? s.bpm : null, meterFor(s.timeSig));
    else loadPageTempo();
  }
  tools.sheet = which;
}

export function closeTool() {
  tools.sheet = null;
}

/** A song page registers itself while it's open. */
export function setSongTools(s: SongTools | null) {
  tools.song = s;
}
