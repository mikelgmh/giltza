/**
 * Giltza service worker (PWA MVP): network passthrough only.
 *
 * This worker NEVER caches anything — least of all `/api/giltza/*` access
 * states: opening a door must always depend on a live network round trip,
 * and a cached state could resurrect a revoked/expired guest view. API
 * requests are not even intercepted. Everything else is fetched straight
 * from the network as well (still no Cache Storage), so the worker exists
 * to satisfy installability, not to serve content offline.
 */

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      // Defensive: drop any caches a previous experiment may have left.
      if (typeof caches !== "undefined") {
        const keys = await caches.keys();
        await Promise.all(keys.map((key) => caches.delete(key)));
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  // Never intercept (and therefore never cache) the guest/admin API.
  if (url.pathname.includes("/api/giltza/")) return;
  event.respondWith(fetch(event.request));
});
