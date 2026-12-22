const cachePrefix = "torrentsearch-shell-";
const shellCache = cachePrefix + "__SHELL_REVISION__";
const shellFiles = [
  "/",
  "/style.css",
  "/app.js",
  "/appearance.js",
  "/pwa.js",
  "/vendor/material-color.js",
  "/vendor/material-components.js",
  "/manifest.webmanifest",
  "/icons/android.svg",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/maskable-512.png",
];

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(shellCache);
    await cache.addAll(shellFiles.map(url => new Request(url, { cache: "reload" })));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names
      .filter(name => name.startsWith(cachePrefix) && name !== shellCache)
      .map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;

  // Search, provider availability, and magnet responses stay on the network.
  if (!shellFiles.includes(url.pathname) && !(request.mode === "navigate" && url.pathname === "/index.html")) return;

  event.respondWith((async () => {
    const cache = await caches.open(shellCache);
    return await cache.match(request.mode === "navigate" ? "/" : url.pathname) ?? fetch(request);
  })());
});
