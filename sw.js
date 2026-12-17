const cacheName = "watch-tower-shell-6";
const shell = [
  "./",
  "index.html",
  "extra.js?v=3",
  "supabase-config.js?v=1",
  "accounts.js?v=email2",
  "extra.css",
  "monitor.js?v=3",
  "monitor.css",
  "land.js",
  "manifest.webmanifest",
  "tower-192.png",
  "tower-512.png",
  "status.html",
];
const assets = new Set(
  shell.map((path) => new URL(path, self.registration.scope).href),
);
self.addEventListener("install", (event) =>
  event.waitUntil(caches.open(cacheName).then((cache) => cache.addAll(shell))),
);
self.addEventListener("activate", (event) =>
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys())
        if (key.startsWith("watch-tower-shell-") && key !== cacheName)
          await caches.delete(key);
      await self.clients.claim();
    })(),
  ),
);
self.addEventListener("fetch", (event) => {
  const req = event.request;
  // Never answer a monitoring probe from the offline cache.
  if (
    req.method !== "GET" ||
    req.cache === "no-store" ||
    req.destination === ""
  )
    return;
  const url = new URL(req.url);
  if (url.searchParams.has("code") || url.searchParams.has("error")) return;
  if (req.mode === "navigate") url.search = "";
  if (!assets.has(url.href)) return;
  event.respondWith(
    (async () => {
      const cache = await caches.open(cacheName);
      try {
        const response = await fetch(req);
        if (response.ok) await cache.put(url.href, response.clone());
        return response;
      } catch {
        return (await cache.match(url.href)) || Response.error();
      }
    })(),
  );
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const tabs = await self.clients.matchAll({ type: "window" });
      const tab = tabs.find((t) => t.url.startsWith(self.registration.scope));
      return tab
        ? tab.focus()
        : self.clients.openWindow(self.registration.scope);
    })(),
  );
});
