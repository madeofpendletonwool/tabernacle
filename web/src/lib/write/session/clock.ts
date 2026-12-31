// A session's time: what's left of it, and when it's plainly over. By the
// clock on the wall, so a closed laptop or a reload changes nothing.

const MIN = 60_000;

/** Past its end and nobody's touched it for this long: it's over. */
export const IDLE_AFTER = 15 * MIN;
/** Nobody's touched it for this long, whatever was planned. */
export const IDLE_EVER = 90 * MIN;
export const NEAR_END = 3 * MIN;

export interface Running {
  /** ms */
  started: number;
  minutes: number;
  /** Last time anything was done. */
  touched: number;
}

export const endsAt = (r: Running) => r.started + r.minutes * MIN;
export const msLeft = (r: Running, now: number) => endsAt(r) - now;

/** When it ended by itself (the last thing done), or null while it's on. */
export function over(r: Running, now: number): number | null {
  // (A clock set back: it can't have been touched later than now.)
  const quiet = now - Math.min(r.touched, now);
  return quiet > IDLE_EVER || (now > endsAt(r) && quiet > IDLE_AFTER) ? Math.min(r.touched, now) : null;
}

/** "18 min left", "2 min over": whole minutes, so it's not a ticking clock. */
export function leftText(ms: number): string {
  const m = Math.ceil(ms / MIN);
  if (m > 0) return `${m} min left`;
  return -ms < MIN ? 'Time’s up' : `${Math.floor(-ms / MIN)} min over`;
}
