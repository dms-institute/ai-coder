// AI Coder push notifications: chat done, needs your input, out of usage. Served at /aicoder-sw.js.
// No fetch handler, so it never changes how the app loads.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {}
  const title = data.title || "AI Coder";
  const url = new URL(data.url || "/", self.location.origin).href;
  event.waitUntil(
    (async () => {
      // Skip it when you are already looking at that chat.
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const watching = windows.some(
        (client) => client.focused && client.visibilityState === "visible" && new URL(client.url).pathname === new URL(url).pathname,
      );
      if (watching && !data.test) return;
      await self.registration.showNotification(title, {
        body: data.body || "",
        tag: data.tag || undefined,
        renotify: Boolean(data.tag),
        icon: "/icon-192x192.png",
        badge: "/favicon-32x32.png",
        data: { url },
        requireInteraction: data.kind === "input",
      });
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = event.notification.data?.url || "/";
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of windows) {
        if (new URL(client.url).origin === self.location.origin && "focus" in client) {
          await client.focus();
          if ("navigate" in client) return client.navigate(url);
          return;
        }
      }
      return self.clients.openWindow(url);
    })(),
  );
});
