/* Game Night service worker: makes the app open with no internet.
 * Cache-first so it loads instantly offline (even on a hotspot with no data).
 * Every launch also checks the server (bypassing the browser's HTTP cache); if the app
 * changed, the new copy is saved and open pages are told an update is ready. */
const CACHE = 'game-night-v3';
const FILES = ['./', './index.html', './manifest.webmanifest', './icon-192.png', './icon-512.png', './icon-180.png'];

async function notify(type) {
  const list = await self.clients.matchAll({ includeUncontrolled: true, type: 'window' });
  for (const c of list) c.postMessage({ type });
}
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE)
    .then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const old = (await caches.keys()).filter((k) => k !== CACHE);
    await Promise.all(old.map((k) => caches.delete(k)));
    await self.clients.claim();
    if (old.length) notify('updated'); // pages still showing the previous version
  })());
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // fonts etc. are optional
  const isPage = req.mode === 'navigate';
  const key = isPage ? './index.html' : url.pathname;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(key, { ignoreSearch: true });
    const before = isPage && cached ? cached.clone() : null; // copy now: `cached` itself is handed to the page below
    const fresh = (async () => {
      try {
        const res = await fetch(isPage ? new URL('./index.html', self.registration.scope).href : req.url, { cache: 'no-cache' });
        if (!res.ok) return null;
        if (before) {
          const [a, b] = await Promise.all([before.text(), res.clone().text()]);
          await cache.put(key, res.clone());
          if (a !== b) notify('updated');
        } else await cache.put(key, res.clone());
        return res;
      } catch (err) { return null; }
    })();
    if (cached) { e.waitUntil(fresh); return cached; }
    return (await fresh) || new Response('Offline and not saved yet. Open Game Night once with internet first.', { status: 503, headers: { 'Content-Type': 'text/plain' } });
  })());
});
