const CACHE_NAME = 'deephalo-adlms-v1.13-network-first';
const PRECACHE_ASSETS = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './formulary_ui.js',
  './telemetry_ui.js',
  './camera_guide.js',
  './camera_capture_ui.js',
  './breakpoints_data.js',
  './plates_data.js',
  './models/ppocr_rec.onnx',
  './inference/disk_classifier.js',
  './manifest.webmanifest',
  './icons/option-3-refined-aperture-d.svg',
  './sample_plates/gn_a.jpg',
  './sample_plates/gp_a.jpg',
  './sample_plates/gn_b.jpg',
  './sample_plates/test_01.jpg'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

function isAppShellRequest(request, url) {
  if (request.mode === 'navigate') return true;
  return /\.(html|js|css|webmanifest)$/i.test(url.pathname) || url.pathname === '/';
}

function cacheIfOk(request, response) {
  if (response && response.status === 200 && response.type === 'basic') {
    const clone = response.clone();
    caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
  }
  return response;
}

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  if (isAppShellRequest(event.request, url)) {
    event.respondWith(
      fetch(event.request)
        .then((response) => cacheIfOk(event.request, response))
        .catch(() => caches.match(event.request))
    );
    return;
  }

  event.respondWith(
    caches.match(event.request).then((cached) => {
      if (cached) return cached;
      return fetch(event.request).then((response) => cacheIfOk(event.request, response));
    })
  );
});
