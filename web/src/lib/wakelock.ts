// Keeps the screen on while something needs it (the tuner open, the
// metronome running). Several holders can ask; the lock goes when the last
// lets go. The browser drops the lock when the page is hidden, so it's taken
// again when the page comes back. Fails soft where wake locks don't exist.

const holders = new Set<string>();
let lock: WakeLockSentinel | null = null;
let asking = false;

async function acquire() {
  if (lock || asking || !holders.size || document.visibilityState !== 'visible') return;
  asking = true;
  try {
    lock = (await navigator.wakeLock?.request('screen')) ?? null;
    lock?.addEventListener('release', () => (lock = null));
    if (!holders.size) release();
  } catch {
    lock = null;
  }
  asking = false;
}

function release() {
  lock?.release().catch(() => {});
  lock = null;
}

function onVisible() {
  if (document.visibilityState === 'visible') acquire();
}

export function holdWakeLock(who: string) {
  if (!holders.size) document.addEventListener('visibilitychange', onVisible);
  holders.add(who);
  acquire();
}

export function releaseWakeLock(who: string) {
  if (!holders.delete(who) || holders.size) return;
  document.removeEventListener('visibilitychange', onVisible);
  release();
}
