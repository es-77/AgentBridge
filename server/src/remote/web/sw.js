// Chrome Bridge phone app: service worker. It shows the notifications your computer sends (Web Push, encrypted for
// this phone only), keeps the computer's newest address when it changes, and opens the right session on a tap.
// No caching of the app itself: it always loads fresh.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data?.text() || '' }; }
  e.waitUntil((async () => {
    // A new address for the computer: keep it where the app reads it on its next start, and tell open windows now.
    if (d.kind === 'address' && d.host) {
      const cache = await caches.open('chrome-bridge');
      await cache.put('./computer-address', new Response(JSON.stringify({ host: d.host, at: Date.now() })));
      for (const c of await self.clients.matchAll({ type: 'window', includeUncontrolled: true })) c.postMessage({ type: 'address', host: d.host });
    }
    // Every push shows a notification (iOS requires it).
    await self.registration.showNotification(d.title || 'Chrome Bridge', {
      body: d.body || '', tag: d.tag || undefined, renotify: !!d.tag, icon: 'icon-192.png', badge: 'icon-192.png',
      data: { url: d.url || './' },
    });
  })());
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || './', self.registration.scope).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if ('focus' in w) { await w.focus(); w.postMessage({ type: 'open', url }); return; }
    }
    await self.clients.openWindow(url);
  })());
});
