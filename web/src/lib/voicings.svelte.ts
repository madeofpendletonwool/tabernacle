// Which voicing (fretted shape, or piano inversion) is picked for each chord,
// shared by every diagram of it and by the chord sound, for this session.

import type { Instrument } from './chorddb';

const chosen = $state<Record<string, number>>({});

export function getVoicing(instrument: Instrument, name: string): number {
  return chosen[instrument + ':' + name] ?? 0;
}

export function setVoicing(instrument: Instrument, name: string, voicing: number) {
  chosen[instrument + ':' + name] = voicing;
}
