// Service worker stub. Caching/offline strategy is added in a later feature.
// Registering it now makes the app installable as a PWA on Android and iPhone.
self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", () => {
  // Pass-through for now; no offline caching yet.
});
