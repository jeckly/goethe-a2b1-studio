/* ==========================================================================
   Goethe A2->B1 Study — Service Worker (sw.js)
   Cache version is refreshed by scripts/_bump.py after asset changes.
   ========================================================================== */
"use strict";
const CACHE_VERSION = "bbafba18";
const CORE_CACHE = `goethe-core-${CACHE_VERSION}`;
const RUNTIME_CACHE = `goethe-runtime-${CACHE_VERSION}`;

const PRECACHE = [
    "/",
    "/index.html",
    "/styles.css",
    "/app.js",
    "/quiz.js",
    "/listening.js",
    "/listening.css",
    "/manifest.json",
    "/favicon.svg",
    "/icons/icon-192.png",
    "/icons/icon-512.png",
    "/icons/maskable-512.png",
    "/data/days_index.json",
    "/data/bridge_library.json",
    "/quick/",
    "/quick/index.html",
    "/quick/quick.css",
    "/quick/quick.js",
    "/bridge/",
    "/bridge/index.html",
    "/bridge/bridge.css",
    "/bridge/bridge.js",
    "/data/error_clinic.json",
    "/data/build_info.json"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CORE_CACHE).then((cache) => cache.addAll(PRECACHE)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys
          .filter((k) => (k.startsWith("goethe-core-") || k.startsWith("goethe-runtime-")) && k !== CORE_CACHE && k !== RUNTIME_CACHE)
          .map((k) => caches.delete(k))
      );
    }).then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  if (!["PLAN_STATUS", "CACHE_PLAN"].includes(event.data?.type) || !event.ports[0]) return;
  const port = event.ports[0];
  event.waitUntil((async () => {
    const core = await caches.open(CORE_CACHE);
    const indexResponse = await core.match("/data/days_index.json");
    if (!indexResponse) throw new Error("Study index is unavailable.");
    const index = await indexResponse.json();
    const weeks = [...new Set(index.map((day) => day.week_num))].sort((a, b) => a - b);
    const runtime = await caches.open(RUNTIME_CACHE);
    let available = 0;
    const failed = [];
    for (const week of weeks) {
      const path = "/data/week_" + String(week).padStart(2, "0") + ".json";
      let response = await runtime.match(path);
      if (!response && event.data.type === "CACHE_PLAN") {
        try {
          response = await fetch(path, { cache: "no-cache" });
          if (!response.ok) throw new Error("Download failed");
          await runtime.put(path, response.clone());
        } catch (err) { response = null; failed.push(week); }
      }
      if (response) available++;
      port.postMessage({ available, total: weeks.length, done: false });
    }
    port.postMessage({ available, total: weeks.length, failed, done: true });
  })().catch((err) => port.postMessage({ error: err.message, done: true })));
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);

  if (url.pathname.startsWith("/data/week_")) {
    event.respondWith(
      fetch(request)
        .then(async (resp) => {
          if (resp.status >= 500) throw new Error("Study data temporarily unavailable");
          if (resp.ok) {
            const cache = await caches.open(RUNTIME_CACHE);
            await cache.put(request, resp.clone());
          }
          return resp;
        })
        .catch(() =>
          caches.match(request).then(
            (cached) => cached || new Response(JSON.stringify({ error: "offline" }), { status: 503, headers: { "Content-Type": "application/json" } })
          )
        )
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) {
        return cached;
      }
      return fetch(request).then((resp) => {
        if (request.method !== "GET" || !resp.ok || resp.status !== 200) {
          return resp;
        }
        const clone = resp.clone();
        caches.open(CORE_CACHE).then((cache) => cache.put(request, clone));
        return resp;
      });
    }).catch(() => {
      if (request.mode === "navigate") {
        const shell = url.pathname.startsWith("/quick/") ? "/quick/index.html"
          : url.pathname.startsWith("/bridge/") ? "/bridge/index.html" : "/index.html";
        return caches.match(shell);
      }
      return new Response("offline", { status: 503, statusText: "Service Unavailable" });
    })
  );
});
