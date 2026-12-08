'use strict';

const CACHE_NAME = 'luma-pwa-v1.26';
const APP_SHELL = [
  '/',
  '/index.html',
  '/player.html',
  '/style.css',
  '/cinema.css',
  '/pwa-bridge.js',
  '/catalog-storage.js',
  '/app.js',
  '/catalog-adapter.js',
  '/site-catalog.js',
  '/hls.min.js',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/apple-touch-icon.png',
  '/icons/favicon.png'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Never cache live API / HLS proxy requests
  if (url.origin === self.location.origin && url.pathname.startsWith('/api/')) {
    return;
  }

  // Same-origin App Shell: Stale-While-Revalidate (fast startup + auto-update)
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.match(req).then(cached => {
        const netFetch = fetch(req).then(resp => {
          if (resp && resp.ok && resp.type === 'basic') {
            const copy = resp.clone();
            caches.open(CACHE_NAME).then(c => c.put(req, copy)).catch(() => {});
          }
          return resp;
        }).catch(() => cached);
        return cached || netFetch;
      })
    );
  }
});
