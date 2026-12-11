/* Eduphilic service worker */
const VERSION='eduphilic-v31';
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
const DBU = 'https://eduphilic-e94b3-default-rtdb.asia-southeast1.firebasedatabase.app/';

/* push is small: only the class id comes in. The thumbnail is loaded from the database here. */
async function thumbFor(d) {
  if (!d.cid) return undefined;
  const path = d.t === 'live' ? 'live/thumb.json' : 'schedule/' + encodeURIComponent(d.cid) + '/th.json';
  try {
    const ctl = new AbortController(), tm = setTimeout(() => ctl.abort(), 2500);
    const r = await fetch(DBU + path, { signal: ctl.signal, cache: 'no-store' });
    clearTimeout(tm);
    if (!r.ok) return undefined;
    const v = await r.json();
    return /^data:image\/(jpeg|png|webp);base64,/.test(v || '') ? v : undefined;
  } catch (x) { return undefined; }
}

self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (x) {}
  d = d.data || d;
  e.waitUntil((async () => {
    const image = d.image || await thumbFor(d);
    const teacher = d.for === 'teacher';
    await self.registration.showNotification(d.title || 'Eduphilic', {
      body: d.body || '',
      icon: d.icon || 'icon-192.png',
      badge: 'badge-96.png',
      image: image,
      tag: d.tag || undefined,          // same tag = one notification, no duplicates
      renotify: !!d.tag,
      requireInteraction: teacher,
      data: d.page === 'approvals' || /approv/i.test((d.tag || '') + ' ' + (d.title || ''))
        ? { url: './#approvals=' + encodeURIComponent(d.k || d.uid || ''), page: 'approvals', k: d.k || d.uid || '' }
        : { url: d.url || './#live', page: d.page || 'live' }
    });
  })());
});

/* tap → always land on the Live page: app closed, in background, or already open */
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const target = new URL((e.notification.data && e.notification.data.url) || './#live', self.registration.scope).href;
  e.waitUntil((async () => {
    const all = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    const mine = all.filter(c => c.url.startsWith(self.registration.scope));
    if (!mine.length) return clients.openWindow(target);            // app closed
    const c = mine.find(x => x.focused) || mine.find(x => x.visibilityState === 'visible') || mine[0];
    try { await c.focus(); } catch (x) {}
    // app is running: ask it to switch to Live (no reload)
    const ack = await new Promise(ok => {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => ok(true);
      setTimeout(() => ok(false), 900);
      try { c.postMessage({ type: 'goto', page: (e.notification.data && e.notification.data.page) || 'live', k: e.notification.data && e.notification.data.k }, [ch.port2]); } catch (x) { ok(false); }
    });
    // old open page that does not listen yet: load the Live link instead
    if (!ack) { try { await c.navigate(target); } catch (x) { await clients.openWindow(target); } }
  })());
});
