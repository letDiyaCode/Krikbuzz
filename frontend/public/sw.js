// Bump the shell version whenever the offline document or icons change.
const shell = "krikbuzz-shell-v3";
const assets = ["/offline.html", "/icon-180.png", "/icon-192.png", "/icon-512.png", "/manifest.webmanifest"];
self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(shell);
    await cache.addAll(assets.map(path => new Request(path, { cache: "reload", credentials: "omit" })));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith("krikbuzz-shell-") && key !== shell) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET" || request.headers.has("Authorization")) return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (assets.includes(url.pathname) && !url.search) {
    event.respondWith(caches.open(shell).then(async cache => (await cache.match(url.pathname)) || fetch(request)));
    return;
  }
  // Never intercept API calls, RSC data or private requests. No navigation responses are stored.
  if (request.mode !== "navigate" || !/^\/(?:live|leaderboard|matches\/(?:sportscore\/)?[A-Za-z0-9_-]+)?\/?$/.test(url.pathname)) return;
  event.respondWith(fetch(request).catch(async () => {
    const cache = await caches.open(shell);
    return await cache.match("/offline.html") || Response.error();
  }));
});

self.addEventListener("push", event => {
  if (!event.data) return;
  const { matchId, seq, title, body } = event.data.json();
  if (matchId === "demo" || typeof matchId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(matchId) ||
      !Number.isSafeInteger(seq) || seq < 1 || typeof title !== "string" || typeof body !== "string") return;
  event.waitUntil(self.registration.showNotification(title, {
    body, tag: `wicket-${matchId}-${seq}`, data: { matchId },
  }));
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  const matchId = event.notification.data?.matchId;
  if (matchId === "demo" || typeof matchId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(matchId)) return;
  const url = new URL(`/matches/${matchId}`, self.location.origin).href;
  event.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(windows => {
    const match = windows.find(client => client.url === url);
    return match ? match.focus() : self.clients.openWindow(url);
  }));
});
