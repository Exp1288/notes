const CACHE_NAME = "my-notes-v5";
const FILES_TO_CACHE = [
    "./", "./index.html", "./style.css", "./script.js",
    "./config.js", "./supabase.min.js", "./manifest.json"
];

self.addEventListener("install", function (event) {
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then(function (cache) { return cache.addAll(FILES_TO_CACHE); })
            .then(function () { return self.skipWaiting(); })
    );
});

// activate без изменений

self.addEventListener("fetch", function (event) {
    const req = event.request;
    const url = new URL(req.url);
    if (req.method !== "GET" || url.origin !== location.origin) return;

    event.respondWith(
        fetch(req).then(function (response) {
            if (response.ok) {
                const copy = response.clone();
                caches.open(CACHE_NAME).then(function (cache) { cache.put(req, copy); });
            }
            return response;
        }).catch(function () {
            return caches.match(req).then(function (cached) {
                if (cached) return cached;
                return req.mode === "navigate" ? caches.match("./index.html") : Response.error();
            });
        })
    );
});