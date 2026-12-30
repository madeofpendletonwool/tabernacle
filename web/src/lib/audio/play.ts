// Tap a chord, hear it: picks the voicing shown in the diagram, applies the
// capo, and plays it with the user's sound settings.

import { diagramsReady, loadDiagrams, type Instrument } from '../chorddb';
import { prefs } from '../settings.svelte';
import { getVoicing } from '../voicings.svelte';
import { playNotes, unlockAudio } from './engine';
import { chordMidi } from './voicing';

/**
 * Play a chord as it sounds on the instrument. capo is the fret the shapes
 * are played under (guitar; pass 0 for chords shown as they sound). Call it
 * from inside a tap/click handler: the first call starts the audio.
 */
export function playChord(name: string, instrument: Instrument, capo = 0, voicing?: number): boolean {
  if (!prefs.sound) return false;
  if (!unlockAudio()) return false;
  const go = () => {
    const { notes } = chordMidi(name, instrument, { capo, voicing: voicing ?? getVoicing(instrument, name) });
    playNotes(notes, { timbre: instrument, style: prefs.strum, volume: prefs.volume });
  };
  if (diagramsReady(instrument)) go();
  else loadDiagrams(instrument).then(go, go);
  return true;
}

const pulses = new WeakMap<Element, ReturnType<typeof setTimeout>>();

/** Restart a short glow on the element that was tapped. */
export function pulse(el: Element | null | undefined) {
  if (!el) return;
  clearTimeout(pulses.get(el));
  el.classList.remove('sounding');
  void (el as HTMLElement).offsetWidth; // restart the animation
  el.classList.add('sounding');
  pulses.set(
    el,
    setTimeout(() => el.classList.remove('sounding'), 650),
  );
}

/** Play a chord and, if it sounded, light up what was tapped. */
export function tapChord(el: Element | null | undefined, name: string, instrument: Instrument, capo = 0, voicing?: number) {
  if (playChord(name, instrument, capo, voicing)) pulse(el);
}
