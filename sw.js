/* Drove keeps its own files for offline use. Trips live in this device's storage. */
'use strict';
const revision = 'drove-42';
const scope = self.registration.scope;
const prefix = 'unfunded-drove:' + new URL(scope).pathname + ':';
const cacheName = prefix + revision;
const url = path => new URL(path, scope).href;
const launch = url('Drove.html');
const assets = new Set(['Drove.html', 'drove.css', 'drove-how.css', 'drove.js', 'drove-how.js', 'drove-es.js', 'jspdf.umd.min.js', 'manifest.webmanifest',
  'drove-logo.svg', 'drove-icon.svg', 'icon-180.png', 'icon-192.png', 'icon-512.png', 'when-you-park-en.png', 'when-you-park-es.png'].map(url));
self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache =>
    cache.addAll(Array.from(assets, href => new Request(href, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(n => n.startsWith(prefix) && n !== cacheName).map(n => caches.delete(n)));
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const u = new URL(request.url); u.search = '';
  const href = u.href;
  if (href === url('Drove')) { event.respondWith(fetch(request).catch(() => caches.match(launch, { cacheName }))); return; }
  if (assets.has(href)) event.respondWith(fetch(request).catch(() => caches.match(href, { cacheName })));
});
