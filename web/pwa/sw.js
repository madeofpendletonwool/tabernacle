// Tabernacle service worker. The build fills in VERSION and PRECACHE (see
// vite.config.ts), so every deploy is a new worker with its own cache.
//
// - The app shell and every built file (JS/CSS chunks, the chord-shape data,
//   the PDF fonts, icons) are cached at install, so the app starts and works
//   with no connection.
// - Page loads get the cached shell; files come from the cache first.
// - /api/ is never touched here: the app keeps its own per-user copy of the
//   data in IndexedDB. That includes band mode's live event stream and its
//   session calls, which must always reach the server. The one exception is
//   artist pictures (/api/artists/<id>/image?v=…): they never change at a
//   given URL, so they're kept in a cache of their own for offline use. The
//   app empties it on sign-out.
// - Score files' engine (alphaTab's code, its music font and sound font,
//   ~3 MB) isn't precached: most people never open one. The first score
//   opened fetches them, and they're kept (LAZY, in a cache that outlives
//   versions; entries no build lists any more are dropped on activate).
// - A new version waits until the page asks it to take over (the "Update
//   available" prompt), so nothing reloads in the middle of a song.

const VERSION = '__VERSION__';
const PRECACHE = /* __PRECACHE__ */ [];
const LAZY = /* __LAZY__ */ [];
const LAZY_CACHE = 'tbn-lazy';
const CACHE = 'tabernacle-' + VERSION;
const PREFIX = 'tabernacle-';
// The previous version stays around for pages still running it.
const KEEP = 2;
// Not under PREFIX, so new versions of the worker don't throw it away.
const IMAGES = 'tbn-artist-images';

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await cache.addAll(PRECACHE.map((url) => new Request(url, { cache: 'reload' })));
      // The very first install has nobody to interrupt: take over right away.
      if (!self.registration.active) await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = (await caches.keys()).filter((n) => n.startsWith(PREFIX) && n !== CACHE);
      const order = JSON.parse((await readMeta('order')) || '[]').filter((n) => names.includes(n));
      // Keep the most recent older version(s); drop the rest.
      const keep = order.slice(-(KEEP - 1));
      await Promise.all(names.filter((n) => !keep.includes(n)).map((n) => caches.delete(n)));
      await writeMeta('order', JSON.stringify([...keep, CACHE]));
      // Lazy files: keep this version's and the previous one's.
      const prev = JSON.parse((await readMeta('lazy')) || '[]');
      const wanted = new Set([...LAZY, ...prev]);
      const lazy = await caches.open(LAZY_CACHE);
      for (const req of await lazy.keys()) if (!wanted.has(new URL(req.url).pathname)) await lazy.delete(req);
      await writeMeta('lazy', JSON.stringify(LAZY));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'skip-waiting') self.skipWaiting();
  if (event.data?.type === 'version') event.source?.postMessage({ type: 'version', version: VERSION });
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  // Live streams (band mode) always go straight to the network, whatever the URL.
  if ((req.headers.get('Accept') || '').includes('text/event-stream')) return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (/^\/api\/artists\/\d+\/image$/.test(url.pathname)) {
    event.respondWith(artistImage(req, url));
    return;
  }
  if (url.pathname.startsWith('/api/') || url.pathname === '/sw.js') return;

  // App routes never have a file extension; opened files load as themselves.
  if (req.mode === 'navigate' && !/\.[a-z0-9]+$/i.test(url.pathname)) {
    event.respondWith(shell(req));
    return;
  }
  if (LAZY.includes(url.pathname) || url.pathname.startsWith('/alphatab/')) {
    event.respondWith(lazyFile(req, url));
    return;
  }
  event.respondWith(fromCache(req, url));
});

// Fetched the first time it's needed, then kept.
async function lazyFile(req, url) {
  const cache = await caches.open(LAZY_CACHE);
  const hit = await cache.match(url.pathname);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok && res.status === 200) await cache.put(url.pathname, res.clone()).catch(() => {});
  return res;
}

// The app shell for any page: the cached index.html, so a cold start works
// offline. Falls back to the network if it isn't cached for some reason.
async function shell(req) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match('/');
  if (hit) return hit;
  try {
    return await fetch(req);
  } catch {
    return (await caches.match('/')) ?? Response.error();
  }
}

async function fromCache(req, url) {
  // Any of our caches: a page still on the previous version can load its
  // own lazy chunks after a newer worker has taken over.
  const hit = (await caches.match(url.pathname, { ignoreSearch: true })) ?? (await caches.match(req));
  if (hit) return hit;
  return fetch(req);
}

// Artist pictures: from the cache when we have them, otherwise fetched and
// kept (replacing older versions of the same artist's picture).
async function artistImage(req, url) {
  const cache = await caches.open(IMAGES);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) {
    await cache.put(req, res.clone());
    for (const k of await cache.keys()) {
      if (new URL(k.url).pathname === url.pathname && k.url !== req.url) await cache.delete(k);
    }
  }
  return res;
}

// A tiny key/value store for the worker's own bookkeeping.
const META = 'tabernacle.meta';
async function readMeta(key) {
  const res = await (await caches.open(META)).match('/__meta/' + key);
  return res ? res.text() : null;
}
async function writeMeta(key, value) {
  await (await caches.open(META)).put('/__meta/' + key, new Response(value));
}
