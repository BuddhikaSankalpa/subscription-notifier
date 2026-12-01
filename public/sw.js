/* Network-only app. The worker keeps no private data or offline response cache. */
self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});
self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

function localDestination(value) {
  try {
    const url = new URL(
      typeof value === "string" ? value : "/",
      self.location.origin,
    );
    if (url.origin === self.location.origin && /^https?:$/.test(url.protocol))
      return url.href;
  } catch {}
  return new URL("/", self.location.origin).href;
}

self.addEventListener("push", (event) => {
  let payload = {};
  try {
    const candidate = event.data?.json();
    if (candidate && typeof candidate === "object") payload = candidate;
  } catch {}
  const title =
    typeof payload.title === "string" && payload.title.trim()
      ? payload.title
      : "Subscription Alert";
  const body =
    typeof payload.body === "string" && payload.body.trim()
      ? payload.body
      : "Open the app to review your upcoming renewals.";
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: "/icon-192.png",
      tag: typeof payload.tag === "string" ? payload.tag : undefined,
      data: { url: localDestination(payload.url) },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const url = localDestination(event.notification.data?.url);
      const windows = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      const existing =
        windows.find((client) => client.url === url) ||
        windows.find(
          (client) => new URL(client.url).origin === self.location.origin,
        );
      if (existing) {
        if (existing.url !== url && existing.navigate) {
          try {
            await existing.navigate(url);
          } catch {}
        }
        return existing.focus();
      }
      return self.clients.openWindow(url);
    })(),
  );
});
