/* Precaches the whole app, so it opens and works with no network after the first visit.
   The data is not here: it lives in the browser's IndexedDB. */
const CACHE = 'minibra-1fc6adec80';
const FILES = ["./","./app.css","./app.js","./assets/fonts/plex-400-arabic.woff2","./assets/fonts/plex-400-latin.woff2","./assets/fonts/plex-500-arabic.woff2","./assets/fonts/plex-500-latin.woff2","./assets/fonts/plex-600-arabic.woff2","./assets/fonts/plex-600-latin.woff2","./assets/fonts/plex-700-arabic.woff2","./assets/fonts/plex-700-latin.woff2","./assets/fonts/plex.css","./assets/photos/hw/bag.webp","./assets/photos/hw/bits.webp","./assets/photos/hw/bolts.webp","./assets/photos/hw/disc.webp","./assets/photos/hw/drill.webp","./assets/photos/hw/gloves.webp","./assets/photos/hw/goggles.webp","./assets/photos/hw/grinder.webp","./assets/photos/hw/hacksaw.webp","./assets/photos/hw/hammer.webp","./assets/photos/hw/nails.webp","./assets/photos/hw/pliers.webp","./assets/photos/hw/screwdrivers.webp","./assets/photos/hw/screws.webp","./assets/photos/hw/tape.webp","./assets/photos/hw/wrench.webp","./core.js","./excel.js","./icons/icon-192.png","./icons/icon-512.png","./icons/icon-maskable-512.png","./index.html","./manifest.webmanifest","./pwa.css","./pwa.js","./sql-wasm.wasm"];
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
