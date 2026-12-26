/**
 * Service Worker for つづくノート (Design 6-3)
 * - App shell precache: shell-v1 (cache-first)
 * - Content packs: content-v1 (stale-while-revalidate)
 * - Navigation requests: fallback to ./index.html
 * - External links: never intercepted
 * - Personal data: never placed in Cache Storage (kept strictly in localStorage)
 * - Update flow: new SW waits until user clicks [更新] which sends SKIP_WAITING
 */

const SHELL_CACHE = 'shell-v1';
const CONTENT_CACHE = 'content-v1';

const SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './assets/app.css',
  './assets/icons.svg',
  './icons/180.png',
  './icons/192.png',
  './icons/512.png',
  './icons/512-maskable.png',
  './src/main.js',
  './src/router.js',
  './src/i18n/ja.js',
  './src/content/loader.js',
  './src/store/index.js',
  './src/store/migrate.js',
  './src/store/adapters/local.js',
  './src/domain/daykey.js',
  './src/domain/demo.js',
  './src/domain/export.js',
  './src/domain/id.js',
  './src/domain/markdown.js',
  './src/domain/plan.js',
  './src/domain/review.js',
  './src/domain/streak.js',
  './src/domain/today.js',
  './src/ui/icon.js',
  './src/ui/press.js',
  './src/ui/components/chip.js',
  './src/ui/components/heatmap.js',
  './src/ui/components/minibar.js',
  './src/ui/components/row.js',
  './src/ui/components/segmented.js',
  './src/ui/components/sheet.js',
  './src/ui/components/toast.js',
  './src/ui/screens/clock.js',
  './src/ui/screens/kit.js',
  './src/ui/screens/map.js',
  './src/ui/screens/placeholder.js',
  './src/ui/screens/plan.js',
  './src/ui/screens/record.js',
  './src/ui/screens/session.js',
  './src/ui/screens/settings.js',
  './src/ui/screens/shell.js',
  './src/ui/screens/today.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(SHELL_ASSETS))
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== SHELL_CACHE && k !== CONTENT_CACHE)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // Never intercept cross-origin external links (quiz, guide, video, etc.)
  if (url.origin !== self.location.origin) return;

  // Navigation requests -> serve cached index.html
  if (req.mode === 'navigate') {
    event.respondWith(
      caches.match('./index.html').then((cached) => cached || fetch(req))
    );
    return;
  }

  // Content packs -> stale-while-revalidate in content-v1
  if (url.pathname.includes('/content/packs/')) {
    event.respondWith(
      caches.open(CONTENT_CACHE).then((cache) =>
        cache.match(req).then((cached) => {
          const networkPromise = fetch(req)
            .then((res) => {
              if (res && res.ok) {
                cache.put(req, res.clone());
              }
              return res;
            })
            .catch(() => cached);
          return cached || networkPromise;
        })
      )
    );
    return;
  }

  // App shell assets -> cache-first
  event.respondWith(
    caches.match(req).then((cached) => cached || fetch(req))
  );
});
