/* Service worker: офлайн-режим.
   Стратегия network-first: в сети всегда свежая версия, без сети — из кэша. */
const VERSION = 'freadly-v5';
const SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/app.css',
  './css/reader.css',
  './js/app.js',
  './js/db.js',
  './js/fb2.js',
  './js/epub.js',
  './js/book.js',
  './js/ui.js',
  './js/settings.js',
  './js/importer.js',
  './js/library.js',
  './js/reader.js',
  './js/highlights.js',
  './js/share.js',
  './js/cloud.js',
  './js/cloud-ui.js',
  './js/backup.js',
  './js/platform.js',
  './assets/sample.fb2',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
  './icons/favicon-64.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(VERSION).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith((async () => {
    const cache = await caches.open(VERSION);
    let fresh = null;
    try {
      // no-cache: всегда сверяемся с сервером (при неизменном файле придёт быстрый 304)
      fresh = await fetch(req, { cache: 'no-cache' });
    } catch { /* нет сети — ниже возьмём из кэша */ }

    if (fresh && fresh.ok && fresh.type === 'basic') {
      cache.put(req, fresh.clone()).catch(() => {});
      return fresh;
    }

    // Сеть недоступна или прокси/сервер ответил 5xx — пробуем кэш
    if (!fresh || fresh.status >= 500) {
      const cached = await cache.match(req, { ignoreSearch: true });
      if (cached) return cached;
      if (req.mode === 'navigate') {
        const fallback = await cache.match('./index.html');
        if (fallback) return fallback;
      }
      if (fresh) return fresh;
      return new Response('Нет соединения с интернетом', {
        status: 503,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }

    // Прочие ответы (например, 404) отдаём как есть
    return fresh;
  })());
});

self.addEventListener('message', (event) => {
  if (event.data === 'skip-waiting') self.skipWaiting();
});
