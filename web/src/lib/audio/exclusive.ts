// One player at a time. Each thing that makes sound on its own (the
// practice player's recording or video, a tab line playing, a Guitar Pro
// score) claims the audio when it starts; whoever had it is told to pause.

type Holder = { id: symbol; pause: () => void };
let current: Holder | null = null;

/**
 * Takes the audio for `id`: the previous holder (if another) pauses.
 * Returns a release function (for when this one stops by itself).
 */
export function claimAudio(id: symbol, pause: () => void): () => void {
  if (current && current.id !== id) {
    const prev = current;
    current = null;
    try {
      prev.pause();
    } catch {}
  }
  current = { id, pause };
  return () => releaseAudio(id);
}

/** Gives the audio back (paused or gone). */
export function releaseAudio(id: symbol): void {
  if (current?.id === id) current = null;
}

/** Who holds it now (tests). */
export const audioHolder = (): symbol | null => current?.id ?? null;
