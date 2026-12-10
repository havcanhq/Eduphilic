/* Eduphilic service worker */
const VERSION='eduphilic-v11';
const SHELL = [
  './', 'index.html', 'manifest.webmanifest',
  'logo.png', 'wordmark.png', 'badge-96.png', 'favicon.ico', 'favicon-32.png', 'icon-192.png', 'icon-512.png',
  'maskable-192.png', 'maskable-512.png', 'apple-touch-icon.png'
];
const CDN = 'https://cdnjs.cloudflare.com/';   // pdf.js slide viewer

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== VERSION && k !== 'edu-pdf').map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // pdf.js from CDN: cache once, then works offline
  if (req.url.startsWith(CDN)) {
    e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(VERSION).then(c => c.put(req, copy)); }
      return res;
    })));
    return;
  }

  if (url.origin !== location.origin) return;            // Apps Script API, videos → network
  if (req.headers.has('range') || req.destination === 'video' || req.destination === 'audio') return;

  // Pages: network first, cached app when offline
  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req).then(res => {
        const copy = res.clone();
        caches.open(VERSION).then(c => c.put('index.html', copy));
        return res;
      }).catch(() => caches.match('index.html'))
    );
    return;
  }

  // Other files: serve from cache instantly, refresh in background (stale-while-revalidate)
  e.respondWith(caches.open(VERSION).then(c => c.match(req).then(hit => {
    const net = fetch(req).then(res => { if (res.ok) c.put(req, res.clone()); return res; }).catch(() => hit);
    return hit || net;
  })));
});

/* ---- real push notifications (sent through Firebase Cloud Messaging) ---- */
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (x) {}
  d = d.data || d;
  e.waitUntil(self.registration.showNotification(d.title || 'Eduphilic', {
    body: d.body || '',
    icon: d.icon || 'icon-192.png',
    badge: 'badge-96.png',
    image: d.image || undefined,
    data: { url: d.url || './#live' }
  }));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const u = (e.notification.data && e.notification.data.url) || './';
  e.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then(l => {
    for (const c of l) if ('focus' in c) return c.focus();
    return clients.openWindow(u);
  }));
});
