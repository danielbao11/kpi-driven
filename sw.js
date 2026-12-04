// Lets the home-screen app open instantly and work offline. Every request
// tries the network first and revalidates with the server rather than
// trusting the browser's HTTP cache, so the site's modules always come from
// the same deploy; the cache is only an offline fallback. Event data also has its own
// offline copy in IndexedDB (see js/database.js).
const CACHE = "berkeley-bulletin-v3-chat";
const SHELL = [
  "./",
  "./index.html",
  "./style.css",
  "./manifest.webmanifest",
  "./js/app.js",
  "./js/chat-ui.js",
  "./js/chat-client.js",
  "./js/chat-config.js",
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
    fetch(request, request.mode === "navigate" ? undefined : { cache: "no-cache" })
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
