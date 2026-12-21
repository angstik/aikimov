// Service worker d'Aïkido : coquille en cache versionné, bibliothèques et modèles en cache durable.
// Une nouvelle version s'installe en attente ; elle ne s'active que lorsque l'utilisateur clique
// « Mettre à jour » (message SKIP_WAITING), pour ne jamais interrompre une analyse.
const VERSION = '1.7.1';
const SHELL_CACHE = `aikido-shell-${VERSION}`;
const RUNTIME_CACHE = 'aikido-runtime';
const SHELL = [
  './', './index.html', './manifest.webmanifest', './css/style.css',
  './icon.svg', './icon-180.png', './icon-192.png', './icon-512.png', './icon-maskable-512.png',
  './js/main.js', './js/shell.js', './js/version.js', './js/pose.js', './js/tracker.js', './js/reconstruct.js',
  './js/biomech.js', './js/filters.js', './js/skeleton.js', './js/overlay.js', './js/scene3d.js',
  './js/charts.js', './js/library.js', './js/solver.js', './js/youtube.js', './js/shots.js', './js/camera.js', './js/redetect.js', './js/skins.js', './js/grips.js', './js/catalog.js', './js/guide.js', './js/mp4meta.js', './splash.svg',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL_CACHE).then((c) => c.addAll(SHELL)));
});

self.addEventListener('message', (e) => {
  if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('aikido-shell-') && k !== SHELL_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // Le journal des changements vient toujours du réseau.
  if (url.origin === location.origin && url.pathname.endsWith('/version.json')) return;
  if (url.origin === location.origin) {
    // Coquille : cache de la version installée d'abord, réseau sinon.
    e.respondWith(caches.match(req, { ignoreSearch: true }).then((hit) => hit || fetch(req)));
    return;
  }
  // Bibliothèques (jsDelivr) et modèles MediaPipe : versions figées, cache d'abord.
  if (url.hostname === 'cdn.jsdelivr.net' || url.hostname === 'storage.googleapis.com') {
    e.respondWith(caches.open(RUNTIME_CACHE).then(async (c) => {
      const hit = await c.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) c.put(req, res.clone());
      return res;
    }));
  }
});
