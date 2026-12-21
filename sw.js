/* SPARRC service worker: installable app + offline 3D anatomy.
   - body.json / body.wasm / deep-anatomy.glb are cached once (cache-first) and survive app updates.
   - index.html is network-first so updates arrive, with the cached copy as the offline fallback.
   - Supabase and every other cross-origin API call is never touched (the app's own offline queue handles those). */
const SHELL = 'sparrc-shell-v95';
const ASSETS = 'sparrc-3d-v1';   // same cache the page uses (index.html)
const RUNTIME = 'sparrc-runtime-v1';
const HEAVY = ['body.json', 'body.wasm', 'deep-anatomy.glb'];
const SHELL_FILES = ['./', './index.html', './manifest.webmanifest', './icon-192.png', './icon-512.png'];
const MIN_BYTES = { 'body.json': 1000, 'body.wasm': 100000, 'deep-anatomy.glb': 100000 };   // never cache an empty/placeholder file

const leaf = u => new URL(u, self.location).pathname.split('/').pop();
async function putHeavy(cache, req, res) {
  const name = leaf(req.url || req);
  if (!res || !res.ok) return false;
  const buf = await res.clone().arrayBuffer();
  if (buf.byteLength < (MIN_BYTES[name] || 1)) return false;
  await cache.put(req, res);
  return true;
}
async function warm() {
  const cache = await caches.open(ASSETS);
  for (const f of HEAVY) {
    try {
      const req = new Request('./' + f);
      if (await cache.match(req)) continue;
      await putHeavy(cache, req, await fetch(req));
    } catch (e) { /* offline or missing: try again next time */ }
  }
}

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const c = await caches.open(SHELL);
    await Promise.allSettled(SHELL_FILES.map(f => c.add(f)));
    self.skipWaiting();
  })());
});
self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('sparrc-shell-') && k !== SHELL) await caches.delete(k);
    await self.clients.claim();
  })());
});
self.addEventListener('message', e => { if (e.data === 'warm') e.waitUntil(warm()); });

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const same = url.origin === self.location.origin;
  const cdn = /(^|\.)cdn\.jsdelivr\.net$|(^|\.)fonts\.(googleapis|gstatic)\.com$/.test(url.hostname);
  if (!same && !cdn) return;                                   // Supabase etc.: straight to the network

  if (same && HEAVY.includes(leaf(url.pathname))) {            // 3D model files: cache-first
    e.respondWith((async () => {
      const cache = await caches.open(ASSETS);
      const hit = await cache.match(req, { ignoreSearch: true });
      if (hit) return hit;
      const res = await fetch(req);
      try { await putHeavy(cache, req, res.clone()); } catch (err) {}
      return res;
    })());
    return;
  }
  if (req.mode === 'navigate' || (same && (url.pathname.endsWith('/') || url.pathname.endsWith('index.html')))) {   // app page: network-first
    e.respondWith((async () => {
      const cache = await caches.open(SHELL);
      try {
        const res = await fetch(req);
        if (res && res.ok) cache.put('./index.html', res.clone());
        return res;
      } catch (err) {
        return (await cache.match('./index.html')) || (await cache.match('./')) || Response.error();
      }
    })());
    return;
  }
  e.respondWith((async () => {                                  // everything else (3D libraries, fonts, icons): stale-while-revalidate
    const cache = await caches.open(RUNTIME);
    const hit = await cache.match(req);
    const net = fetch(req).then(res => { if (res && (res.ok || res.type === 'opaque')) cache.put(req, res.clone()); return res; }).catch(() => hit);
    return hit || net;
  })());
});
