/* Gym: keeps the page shell available with no signal. Data sync is handled in app.js. */
const CACHE = 'gym-v2';
const SHELL = ['/gym/', '/gym/app.css', '/gym/app.js', '/gym/manifest.webmanifest', '/gym/icon.svg', '/gym/icon-180.png'];

// addAll stores every file or none, so the cached shell is always from one deploy.
const refresh = () => caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'no-cache' }))));

self.addEventListener('install', (e) => {
  e.waitUntil(refresh().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('gym-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Cache first for instant, offline-safe loads; each launch refreshes the shell for the next one.
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith('/gym')) return;
  const nav = req.mode === 'navigate' && /^\/gym(\/|\/index\.html)?$/.test(url.pathname);
  const key = nav ? '/gym/' : url.pathname;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(key);
    if (nav) e.waitUntil(refresh().catch(() => {}));
    return cached || fetch(nav ? '/gym/' : req);
  })());
});
