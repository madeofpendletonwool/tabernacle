// The service worker: registering it, and offering new versions.
//
// A new deploy installs a new worker in the background. It waits until the
// person picks "Reload" in the update prompt, so the page never reloads by
// itself in the middle of a song.

export const pwa = $state({ updateReady: false });

let waiting: ServiceWorker | null = null;
let reloading = false;
const CHECK_MS = 30 * 60_000;

export function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || !import.meta.env.PROD) return;
  const sw = navigator.serviceWorker;

  // A page that already had a worker gets a new one only through applyUpdate()
  // (here or in another tab). Reload only when this page asked for it.
  const hadController = !!sw.controller;
  sw.addEventListener('controllerchange', () => {
    if (reloading) location.reload();
    else if (hadController) pwa.updateReady = true;
  });

  addEventListener('load', async () => {
    let reg: ServiceWorkerRegistration;
    try {
      reg = await sw.register('/sw.js');
    } catch {
      return;
    }
    const offer = (w: ServiceWorker | null) => {
      // Only an update: the first install takes over without asking.
      if (w && sw.controller) {
        waiting = w;
        pwa.updateReady = true;
      }
    };
    offer(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w?.addEventListener('statechange', () => w.state === 'installed' && offer(w));
    });
    const check = () => navigator.onLine && reg.update().catch(() => {});
    setInterval(check, CHECK_MS);
    document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && check());
  });
}

/** Switches to the new version: the new worker takes over, then the page reloads. */
export function applyUpdate() {
  reloading = true;
  // Already taken over (from another tab): just reload.
  if (waiting?.state === 'installed') waiting.postMessage({ type: 'skip-waiting' });
  else location.reload();
}
