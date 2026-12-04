const CACHE_NAME = 'vnutri-campus-v1';
const CORE_SHELL = [
  './',
  './index.html',
  './today.html',
  './buildings.html',
  './events.html',
  './orientation.html',
  './about.html',
  './feedback.html',
  './map-editor.html',
  './usage.html',
  './privacy.html',
  './manifest.webmanifest',
  './favicon.svg',
  './campus-interface.css?v=20261125-skills-polish',
  './navigator.css?v=20261124-minimal-ui',
  './campus-orientation.css?v=20261125-skills-polish',
  './data/floor-geometry.json?v=20261106-hover1',
  './data/floor-spaces.json',
  './data/directory.json',
  './data/services.json',
];

globalThis.addEventListener('install', (event) => {
  event.waitUntil(
    globalThis.caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(CORE_SHELL))
      .then(() => globalThis.skipWaiting()),
  );
});

globalThis.addEventListener('activate', (event) => {
  event.waitUntil(
    globalThis.caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => globalThis.caches.delete(k))))
      .then(() => globalThis.clients.claim()),
  );
});

globalThis.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== globalThis.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  const isImmutable = url.pathname.includes('/fonts/') || url.pathname.includes('/vendor/') || url.pathname.includes('/assets/');
  if (isImmutable) {
    event.respondWith(
      globalThis.caches.match(req).then((cached) => cached || fetch(req).then((res) => {
        if (res.ok) {
          const copy = res.clone();
          void globalThis.caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
        }
        return res;
      })),
    );
    return;
  }

  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          void globalThis.caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
        }
        return res;
      })
      .catch(() => globalThis.caches.match(req)),
  );
});
