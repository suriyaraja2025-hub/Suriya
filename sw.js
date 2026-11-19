// Watch Log — offline shell.
//
// The whole app is precached on install, so once it has been opened one time
// with a connection it keeps working with no network at all. Bump VERSION
// whenever any file below changes; the new worker precaches the new files and
// deletes the previous cache on activate.

const VERSION = 'watchlog-v3';

const SHELL = [
  './',
  './index.html',
  './styles.css',
  './manifest.webmanifest',
  './js/app.js',
  './js/db.js',
  './js/model.js',
  './js/photos.js',
  './js/backup.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    // addAll is all-or-nothing; add individually so one stray 404 during a
    // deploy cannot leave the app with no offline copy at all.
    await Promise.all(SHELL.map(url =>
      cache.add(new Request(url, { cache: 'reload' })).catch(() => {})));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    // Only this app's old caches: Cafe Duty (in /cafe/) shares this site.
    await Promise.all(keys.filter(k => k.startsWith('watchlog-') && k !== VERSION).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // Cafe Duty is a separate app in /cafe/ with its own service worker.
  // Never answer its requests, or it would open as Watch Log.
  if (url.pathname.startsWith(new URL('./cafe/', self.registration.scope).pathname)) return;

  // Navigations: serve the cached shell so a cold start with no signal works.
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      const cached = await caches.match('./index.html');
      if (cached) return cached;
      try { return await fetch(req); }
      catch { return new Response('Watch Log is offline and has no cached copy yet.', { status: 503 }); }
    })());
    return;
  }

  event.respondWith((async () => {
    const cached = await caches.match(req);
    if (cached) return cached;
    try {
      const res = await fetch(req);
      if (res && res.ok && res.type === 'basic') {
        const cache = await caches.open(VERSION);
        cache.put(req, res.clone());
      }
      return res;
    } catch (err) {
      return new Response('Offline', { status: 503 });
    }
  })());
});

self.addEventListener('message', e => {
  if (e.data === 'skipWaiting') self.skipWaiting();
});
