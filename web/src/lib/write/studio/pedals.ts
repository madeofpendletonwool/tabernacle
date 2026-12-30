// Foot pedals for tracking and Noodle. A page-turner pedal is a keyboard
// with one or two keys: the ones the reader and stage mode know work as they
// are (lib/stage.ts), and any other can be taught by pressing it. Kept per
// device: it's the pedal that's plugged in here.
//
// Two jobs is all there is. "Go" is the way forward (record, stop, keep it
// and on to the next part); "again" is the other one (skip, mark this pass,
// another go). What each does right now is always on the screen
// (tracking.ts, press()).

import { pedalAction } from '../../stage';

export type Pedal = 'go' | 'again';
export interface PedalMap {
  /** With one pedal, "again" is pressing it twice. */
  count: 1 | 2;
  /** The keys taught (keyId), or null: the usual page-turner keys. */
  go: string | null;
  again: string | null;
}
export const PEDALS: PedalMap = { count: 2, go: null, again: null };

const KEY = 'tbn-pedals';
type Press = Pick<KeyboardEvent, 'key' | 'code' | 'shiftKey'>;

/** A key by where it is on the keyboard (a pedal's layout is nobody's business), or by name if it doesn't say. */
export const keyId = (e: Press) => (e.shiftKey ? 'Shift+' : '') + (e.code || e.key);

/** Keys that can't be a pedal: ways out, and halves of other keys. */
export const teachable = (e: Press) => !['Escape', 'Tab', 'Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Dead', 'Process', 'Unidentified'].includes(e.key);

export function pedalOf(e: Press, m: PedalMap): Pedal | null {
  const id = keyId(e);
  let p: Pedal | null = null;
  if (m.go === id) p = 'go';
  else if (m.again === id) p = 'again';
  else {
    const a = pedalAction(e);
    // (Taught one pedal only: the other keeps its usual keys.)
    if (a) p = a === 'next' ? 'go' : 'again';
  }
  return p && m.count === 1 ? 'go' : p;
}

/** Teaching: this key does that, and nothing else. */
export function teach(m: PedalMap, what: Pedal, e: Press): PedalMap {
  const id = keyId(e);
  const other = what === 'go' ? 'again' : 'go';
  return { ...m, [what]: id, [other]: m[other] === id ? null : m[other] };
}

/** "Page Down", "Right", "B": what to call a taught key. */
export function keyName(id: string | null, what: Pedal): string {
  if (!id) return what === 'go' ? 'Space, Enter, → or Page Down' : 'Backspace, ← or Page Up';
  return id
    .replace(/^Shift\+/, 'Shift ')
    .replace(/Key([A-Z])$/, '$1')
    .replace(/Digit(\d)$/, '$1')
    .replace(/Numpad(\w+)$/, 'Keypad $1')
    .replace(/Arrow/, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2');
}

export function loadPedals(): PedalMap {
  try {
    const m = { ...PEDALS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') } as PedalMap;
    return { count: m.count === 1 ? 1 : 2, go: typeof m.go === 'string' ? m.go : null, again: typeof m.again === 'string' ? m.again : null };
  } catch {
    return { ...PEDALS };
  }
}
export function savePedals(m: PedalMap) {
  try {
    localStorage.setItem(KEY, JSON.stringify(m));
  } catch {}
}

/** Pressed again this soon, with one pedal, is "again" (ms). */
export const TWICE = 450;
/** Sooner than this is the switch bouncing. */
const BOUNCE = 90;

/**
 * Turns presses into pedals. With one pedal, and only where two presses mean
 * something (`waits`), a press waits a moment to see if another follows.
 */
export class PedalTimer {
  private last = -1e9;
  private wait: ReturnType<typeof setTimeout> | null = null;
  constructor(
    private act: (p: Pedal) => void,
    private now = () => performance.now(),
  ) {}

  press(p: Pedal, waits: boolean) {
    const t = this.now();
    if (t - this.last < BOUNCE) return;
    this.last = t;
    if (this.wait) {
      this.cancel();
      return this.act('again');
    }
    if (!waits) return this.act(p);
    this.wait = setTimeout(() => {
      this.wait = null;
      this.act('go');
    }, TWICE);
  }
  cancel() {
    if (this.wait) clearTimeout(this.wait);
    this.wait = null;
  }
}
