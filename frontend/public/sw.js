// Notifications only. No request interception or caching.
self.addEventListener("push", event => {
  if (!event.data) return;
  const { matchId, seq, title, body } = event.data.json();
  if (typeof matchId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(matchId) ||
      !Number.isSafeInteger(seq) || seq < 1 || typeof title !== "string" || typeof body !== "string") return;
  event.waitUntil(self.registration.showNotification(title, {
    body, tag: `wicket-${matchId}-${seq}`, data: { matchId },
  }));
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  const matchId = event.notification.data?.matchId;
  if (typeof matchId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(matchId)) return;
  const url = new URL(`/matches/${matchId}`, self.location.origin).href;
  event.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(windows => {
    const match = windows.find(client => client.url === url);
    return match ? match.focus() : self.clients.openWindow(url);
  }));
});
