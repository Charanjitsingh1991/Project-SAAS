/**
 * Service worker source, served from /sw.js (see app/sw.js/route.ts).
 *
 * Caching policy — only public, non-personal responses are ever stored:
 *  - /_next/static/** and the PWA icons: cache-first (content-hashed, immutable).
 *  - Navigations: network-first, never stored; offline falls back to the cached /offline page.
 *  - Everything else (API, server actions/POST, RSC payloads, authenticated HTML): untouched.
 */
export function serviceWorkerSource(version: string) {
  return `// saasmodels.tech service worker ${version}
const VERSION = ${JSON.stringify(version)};
const STATIC_CACHE = "static-" + VERSION;
const SHELL_CACHE = "shell-" + VERSION;
const OFFLINE_URL = "/offline";
const PRECACHE_ICONS = ["/pwa-icons/192.png", "/pwa-icons/512.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const shell = await caches.open(SHELL_CACHE);
      const res = await fetch(OFFLINE_URL, { cache: "reload" });
      if (!res.ok) throw new Error("offline page unavailable");
      const html = await res.clone().text();
      await shell.put(OFFLINE_URL, res);
      await shell.addAll(PRECACHE_ICONS).catch(() => {});
      // The offline page must render without the network, so keep the assets it references.
      const assets = new Set(html.match(/\\/_next\\/static\\/[^"'\\\\\\s)]+/g) || []);
      const statics = await caches.open(STATIC_CACHE);
      await Promise.all([...assets].map((url) => statics.add(url).catch(() => {})));
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keep = new Set([STATIC_CACHE, SHELL_CACHE]);
      const names = await caches.keys();
      await Promise.all(names.filter((n) => !keep.has(n)).map((n) => caches.delete(n)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") self.skipWaiting();
});

function isCacheableAsset(url) {
  return url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/pwa-icons/");
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname === "/sw.js") return;

  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req).catch(async () => {
        const cached = await caches.match(OFFLINE_URL, { cacheName: SHELL_CACHE });
        return cached || new Response("You're offline.", { status: 503, headers: { "Content-Type": "text/plain" } });
      }),
    );
    return;
  }

  if (isCacheableAsset(url)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(STATIC_CACHE);
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok && res.type === "basic") cache.put(req, res.clone());
        return res;
      })(),
    );
  }
});
`;
}
