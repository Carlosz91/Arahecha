// Arahecha service worker.
// - App shell: precache, cache-first.
// - Radar/map tiles (CARTO, RainViewer, NASA GIBS) and the RainViewer JSON are cross-origin and
//   deliberately NOT handled here: the fetch handler ignores them, so they hit the network and stay fresh.
// - Supabase (REST, auth, realtime websocket) is cross-origin: never handled here, always straight to the network.
// - Open-Meteo: network-first, falling back to the last cached response
//   (tagged with `x-arahecha-cache: hit` so the UI can show an offline indicator).
const VERSION = 'v10';
const SHELL_CACHE = `arahecha-shell-${VERSION}`;
const DATA_CACHE = `arahecha-data-${VERSION}`;

const SHELL = [
  './',
  './index.html',
  './styles.css',
  './vendor/leaflet/leaflet.css',
  './vendor/leaflet/leaflet.js',
  './vendor/supabase/supabase.js',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/icon-maskable.svg',
  './src/app.js',
  './src/api.js',
  './src/alerts.js',
  './src/config.js',
  './src/push.js',
  './src/push-ui.js',
  './src/cities.js',
  './src/format.js',
  './src/radar.js',
  './src/radar-ui.js',
  './src/reports.js',
  './src/reports-logic.js',
  './src/reports-store.js',
  './src/reports-form.js',
  './src/reports-map.js',
  './src/ui.js',
  './src/weather.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(SHELL_CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => ![SHELL_CACHE, DATA_CACHE].includes(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

async function networkFirst(request) {
  const cache = await caches.open(DATA_CACHE);
  try {
    const res = await fetch(request);
    if (res.ok) cache.put(request, res.clone());
    return res;
  } catch (err) {
    const hit = await cache.match(request);
    if (!hit) throw err;
    const headers = new Headers(hit.headers);
    headers.set('x-arahecha-cache', 'hit');
    return new Response(await hit.blob(), { status: hit.status, statusText: hit.statusText, headers });
  }
}

async function cacheFirst(request) {
  const cached = await caches.match(request, { ignoreSearch: false });
  if (cached) return cached;
  const res = await fetch(request);
  if (res.ok && new URL(request.url).origin === self.location.origin) {
    (await caches.open(SHELL_CACHE)).put(request, res.clone());
  }
  return res;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.hostname === 'api.open-meteo.com') {
    event.respondWith(networkFirst(request));
  } else if (url.origin === self.location.origin) {
    event.respondWith(cacheFirst(request).catch(() => caches.match('./index.html')));
  }
});

// ---- Web Push ----
// Payload (JSON): { title, body, tag, url }. The same tag replaces an earlier notification,
// so repeated sends for the same alert window collapse into one.
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const title = typeof data.title === 'string' && data.title ? data.title : 'Arahecha';
  const options = {
    body: typeof data.body === 'string' ? data.body : '',
    tag: typeof data.tag === 'string' && data.tag ? data.tag : 'arahecha-alert',
    renotify: false,
    icon: './icons/icon.svg',
    badge: './icons/icon.svg',
    data: { url: typeof data.url === 'string' ? data.url : './#alertas' },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  // Only ever open URLs inside this app's own scope.
  let target = new URL('./#alertas', self.registration.scope);
  try {
    const candidate = new URL(event.notification.data?.url ?? './#alertas', self.registration.scope);
    if (candidate.origin === target.origin) target = candidate;
  } catch {
    /* keep default */
  }
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of windows) {
        if (new URL(client.url).origin === target.origin && 'focus' in client) {
          await client.focus();
          if ('navigate' in client) await client.navigate(target.href).catch(() => {});
          return;
        }
      }
      await self.clients.openWindow(target.href);
    })(),
  );
});
