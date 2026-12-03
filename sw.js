// Lets the home-screen app open instantly and work offline. Every request
// tries the network first, so a new deploy shows up as soon as there is a
// connection; the cache is only a fallback. Event data also has its own
// offline copy in IndexedDB (see js/database.js).
const CACHE = "berkeley-bulletin-v1";
const SHELL = [
  "./",
  "./index.html",
  "./style.css",
  "./manifest.webmanifest",
  "./js/app.js",
  "./js/engine.js",
  "./js/database.js",
  "./js/mail.js",
  "./js/calendar-file.js",
  "./js/icons.js",
  "./assets/mark.svg",
  "./assets/normal.woff2",
  "./assets/sans.woff2",
  "./assets/memorial-glade.webp",
  "./assets/icon-192.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET" || new URL(request.url).origin !== location.origin)
    return;
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(() =>
        caches
          .match(request, { ignoreSearch: true })
          .then((hit) => hit || (request.mode === "navigate" ? caches.match("./index.html") : undefined))
          .then((hit) => hit || Response.error()),
      ),
  );
});
