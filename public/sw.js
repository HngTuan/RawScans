/* =============================================================================
 * sw.js — Service Worker cho VisionBox (Cloudflare Pages)
 *  - Cache tĩnh stale-while-revalidate cho CSS/JS/icon để mở trang tức thì
 *  - HTML network-first + fallback cache khi mất mạng
 *  - Tự động kích hoạt phiên bản mới (skipWaiting + clients.claim)
 * ========================================================================== */
const BUILD_VER = 'vx-e89bcab18c';
const CACHE_SHELL = 'vx-shell-' + BUILD_VER;

const PRECACHE = [
  '/',
  '/index.html',
  '/proofread.html',
  '/context.html',
  '/batch.html',
  '/styles.css',
  '/vb-extra.css',
  '/assets/vx-theme.css',
  '/assets/vx-shell.js',
  '/assets/vx-proofread.css',
  '/assets/vx-proof-parser.js',
  '/assets/vx-proof-engine.js',
  '/assets/vx-proof-ui.js',
  '/icon.png',
  '/manifest.webmanifest'
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_SHELL).then((c) => c.addAll(PRECACHE).catch(() => {}))
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys.filter((k) => (k.startsWith('vx-shell-') && k !== CACHE_SHELL) || k === 'vx-data').map((k) => caches.delete(k))
    );
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  const isHTML = req.mode === 'navigate' || /\.html$/i.test(url.pathname) || url.pathname === '/';
  if (isHTML) {
    event.respondWith((async () => {
      try {
        const fresh = await fetch(req);
        if (fresh && fresh.ok) {
          const c = await caches.open(CACHE_SHELL);
          c.put(req, fresh.clone()).catch(() => {});
        }
        return fresh;
      } catch (_) {
        const cached = await caches.match(req);
        return cached || caches.match('/index.html');
      }
    })());
    return;
  }

  // Static assets: stale-while-revalidate
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_SHELL);
    const hit = await cache.match(req);
    const net = fetch(req).then((res) => {
      if (res && res.ok) cache.put(req, res.clone()).catch(() => {});
      return res;
    }).catch(() => hit);
    return hit || net;
  })());
});
