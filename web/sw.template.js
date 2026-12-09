/* Precaches the whole app, so it opens and works with no network after the first visit.
   The data is not here: it lives in the browser's IndexedDB. */
const CACHE = 'minibra-__VERSION__';
const FILES = __FILES__;
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('minibra-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  e.respondWith(caches.match(req, { ignoreSearch: true }).then((hit) => hit
    || fetch(req).catch(() => (req.mode === 'navigate' ? caches.match('./') : new Response('غير متاح بدون اتصال', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })))));
});
self.addEventListener('message', (e) => { if (e.data === 'skipWaiting') self.skipWaiting(); });
