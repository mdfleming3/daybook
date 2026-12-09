// Daybook service worker: keeps the app itself available with no internet.
// Journal data lives in IndexedDB, not here. Bump VERSION whenever any file below changes.

const VERSION = 'daybook-v0.4.1';
const SHELL = [
  './',
  './index.html',
  './css/app.css',
  './js/app.js',
  './js/store.js',
  './js/db.js',
  './js/util.js',
  './js/sync.js',
  './manifest.webmanifest',
  './icons/icon-180.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;                        // sync POSTs go straight to the network
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;         // never cache anything from Google

  // App files: answer from the cache at once (works offline), refresh it in the background.
  event.respondWith(
    caches.open(VERSION).then(async (cache) => {
      const cached = await cache.match(req, { ignoreSearch: true }) ||
        (req.mode === 'navigate' ? await cache.match('./index.html') : undefined);
      const network = fetch(req, { cache: 'no-cache' }).then((res) => {
        if (res && res.ok && res.type === 'basic') cache.put(req, res.clone());
        return res;
      }).catch(() => undefined);
      return cached || (await network) || new Response('Offline', { status: 503 });
    }));
});
