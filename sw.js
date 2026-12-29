// Offline shell. Same-origin files are fetched from the network first and fall back to the cache.
// Covers come from the saved copies that app.js keeps for books in the library. Other covers, and requests to
// Supabase and Open Library, go to the network untouched.
const CACHE = 'books-shell-v1';
const COVERS = 'books-covers-v1';
const SHELL = ['./', 'index.html', 'app.css', 'app.js', 'config.js', 'vendor/supabase.js',
  'fonts/instrument-sans-latin-wght-normal.woff2', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/speckle-dark.png', 'icons/speckle-light.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE && k !== COVERS).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (url.hostname === 'covers.openlibrary.org' || url.hostname === 'books.google.com') {
    e.respondWith(caches.open(COVERS).then(c => c.match(url.href)).then(r => r || fetch(e.request)));
    return;
  }
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(
    fetch(e.request).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
      return res;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('index.html')))
  );
});
