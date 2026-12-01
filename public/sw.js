const CACHE_NAME = "classloop-mobile-shell-v7";
const SHELL_ASSETS = [
  "/",
  "/manifest.webmanifest",
  "/classloop-app-icon.svg",
  "/classloop-app-icon-192.png",
  "/classloop-app-icon-512.png",
  "/classroom-background.svg",
  "/screenshots/classloop-import-review.svg",
  "/screenshots/classloop-student-dashboard.svg",
  "/screenshots/classloop-analytics.svg"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const requestUrl = new URL(event.request.url);

  if (requestUrl.origin !== self.location.origin || requestUrl.pathname.startsWith("/api/")) {
    return;
  }

  if (event.request.mode === "navigate") {
    event.respondWith(
      fetch(event.request)
        .then((response) => {
          // Keep the offline shell in step with the last online visit, whose hashed bundles that visit cached.
          if (requestUrl.pathname === "/" && response.ok && !response.redirected) {
            const shellCopy = response.clone();
            event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put("/", shellCopy)));
          }
          return response;
        })
        .catch(() => caches.match("/"))
    );
    return;
  }

  // Small mutable files stay network-first; hashed /assets/ and images below stay cache-first.
  if (
    requestUrl.pathname === "/classloop-downloads.json" ||
    requestUrl.pathname === "/classloop-template-links.json" ||
    requestUrl.pathname === "/manifest.webmanifest"
  ) {
    event.respondWith(
      fetch(event.request)
        .then((response) => {
          if (event.request.method === "GET" && response.ok) {
            const responseClone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, responseClone));
          }
          return response;
        })
        .catch(() => caches.match(event.request))
    );
    return;
  }

  event.respondWith(
    caches.match(event.request).then((cached) => cached || fetch(event.request).then((response) => {
      if (event.request.method === "GET" && response.ok) {
        const responseClone = response.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(event.request, responseClone));
      }
      return response;
    }))
  );
});
