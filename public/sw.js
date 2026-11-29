// Service worker: makes the app installable (so Windows can open .dcm files with it), lets it start
// at once and work offline. Scans are never cached – they are opened from local files, not fetched.
//
// - The build's own files (assets/name-HASH.js …) never change under their name: served from the
//   cache when there, else fetched and kept.
// - The page itself (HTML, build.json, the manifest) is fetched first, so a new version shows at
//   once; the kept copy when offline.
// - Other files (icons, the tooth library, the AI runtime under ort/) are served from the cache when
//   there and refreshed in the background.
// - BUILD is written in at build time, so every deploy is a new service worker: when it takes over,
//   the files of earlier builds are deleted (those not in this build's build.json).
// - The AI model keeps its own cache (downloaded on request): it is not stored here a second time.
//
// It also marks the pages cross-origin isolated (COOP / COEP headers – GitHub Pages cannot send
// them), which lets the automatic segmentation use every CPU core when there is no usable GPU, and
// the panoramic share the volume with its workers. The app only loads files from its own origin, so
// nothing is blocked by this.
const BUILD = '__QDP_BUILD__';
const CACHE = 'qdp-v1';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(Promise.all([self.clients.claim(), prune()])));

/** Drop what earlier builds (and earlier versions of the app) kept here. */
async function prune() {
  try {
    const c = await caches.open(CACHE);
    const keys = await c.keys();
    // implant library files are no longer on the website (people import a library file), and the
    // earlier tooth library was replaced
    await Promise.all(keys.filter((r) => /\/implants\/|teeth-generic/.test(new URL(r.url).pathname)).map((r) => c.delete(r)));
    const res = await fetch(new URL('build.json', self.registration.scope), { cache: 'no-store' });
    if (!res.ok) return;
    const build = await res.json();
    if (build.version !== BUILD) return; // (deployed again meanwhile: the next worker prunes)
    const current = new Set(build.files.map((f) => new URL(f.path, self.registration.scope).pathname));
    await Promise.all(keys.filter((r) => isBuildAsset(new URL(r.url)) && !current.has(new URL(r.url).pathname)).map((r) => c.delete(r)));
  } catch {
    // offline: pruned next time
  }
}

/** A file of a build: its name carries its content's hash. */
function isBuildAsset(url) {
  return /\/assets\/[^/]+-[\w-]{8}\.\w+$/.test(url.pathname);
}

/** The page itself and what says which version it is: always asked for first. */
function isPage(req, url) {
  return req.mode === 'navigate' || /(\/|\.html|build\.json|manifest\.webmanifest)$/.test(url.pathname);
}

function isolated(res) {
  if (!res || res.status === 0 || res.type === 'opaque' || res.type === 'opaqueredirect') return res;
  const h = new Headers(res.headers);
  h.set('Cross-Origin-Opener-Policy', 'same-origin');
  h.set('Cross-Origin-Embedder-Policy', 'require-corp');
  h.set('Cross-Origin-Resource-Policy', 'same-origin');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}

/** The kept copy (module scripts send an Origin header; the copy may have been kept without one). */
const kept = (req) => caches.match(req, { ignoreVary: true, cacheName: CACHE });

/** Fetch and keep a copy. */
async function fetchKeep(req) {
  const res = await fetch(req);
  if (res.ok) {
    const copy = res.clone();
    caches.open(CACHE).then((c) => c.put(req, copy));
  }
  return res;
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  // the AI model keeps its own cache (downloaded on request): do not store it twice
  if (url.pathname.includes('/models/')) {
    e.respondWith(fetch(req).then(isolated));
    return;
  }
  if (isPage(req, url)) {
    e.respondWith(
      fetchKeep(req)
        .catch(() => kept(req).then((r) => r || (req.mode === 'navigate' ? kept(new Request(new URL('./', self.registration.scope))) : undefined)))
        .then(isolated),
    );
    return;
  }
  if (isBuildAsset(url)) {
    e.respondWith(kept(req).then((r) => r || fetchKeep(req)).then(isolated));
    return;
  }
  // the rest: the kept copy at once, refreshed in the background
  e.respondWith(
    kept(req).then((r) => {
      const fresh = fetchKeep(req);
      if (r) {
        e.waitUntil(fresh.catch(() => {}));
        return isolated(r);
      }
      return fresh.then(isolated);
    }),
  );
});
