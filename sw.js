/* Drove keeps its own files for offline use. Trips live in this device's storage. */
'use strict';
const revision = 'drove-44';
const scope = self.registration.scope;
const prefix = 'unfunded-drove:' + new URL(scope).pathname + ':';
const cacheName = prefix + revision;
const url = path => new URL(path, scope).href;
const launch = url('Drove.html');
const canonical = url('Drove');
const assets = new Set(['Drove.html', 'drove.css', 'drove-how.css', 'drove.js', 'drove-how.js', 'drove-es.js', 'jspdf.umd.min.js', 'manifest.webmanifest',
  'drove-logo.svg', 'drove-icon.svg', 'icon-180.png', 'icon-192.png', 'icon-512.png', 'when-you-park-en.png', 'when-you-park-es.png'].map(url));
// A browser can refuse a followed redirect when reopening a cached navigation.
function plain(response) {
  if (!response.redirected) return response;
  const headers = new Headers(response.headers);
  headers.delete('content-encoding');
  headers.delete('content-length');
  return new Response(response.body, { status: response.status, headers });
}
self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => Promise.all(Array.from(assets, async href => {
    const answer = await fetch(new Request(href, { cache: 'reload' }));
    // Only the original site sends Drove.html to Drove. Never cache a different page in its place.
    if (answer.status !== 200 || (answer.redirected && answer.url !== href &&
      !(href === launch && answer.url === canonical))) throw new Error('missing: ' + href);
    await cache.put(href, plain(answer));
  }))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(n => n.startsWith(prefix) && n !== cacheName).map(n => caches.delete(n)));
    await self.clients.claim();
  })());
});
async function networkFirst(request, fallback) {
  let response;
  try {
    response = await fetch(request);
  } catch (error) {
    const copy = await caches.match(fallback, { cacheName });
    if (copy) return plain(copy);
    throw error;
  }
  // Keep real access errors and let the browser follow ordinary redirects.
  const status = response.status;
  if (status === 408 || status === 429 || (status >= 500 && status < 600) ||
      (response.redirected && response.ok && request.mode === 'navigate')) {
    const copy = await caches.match(fallback, { cacheName }).catch(() => null);
    if (copy) return plain(copy);
    if (response.redirected && response.ok) return plain(response);
  }
  return response;
}
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const u = new URL(request.url); u.search = '';
  const href = u.href;
  const entry = request.mode === 'navigate' && (href === scope || href === url('index.html'));
  if (entry || href === canonical) event.respondWith(networkFirst(request, launch));
  else if (assets.has(href)) event.respondWith(networkFirst(request, href));
});
