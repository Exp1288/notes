const CACHE_NAME = "my-notes-v24";

const FILES_TO_CACHE = [
    "./", "./index.html", "./style.css", "./script.js", "./canvas.js", "./projects.js", "./skills.js", "./links.js", "./nav.js",
    "./config.js", "./supabase.min.js", "./manifest.json"
];

self.addEventListener("install", function (event) {
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then(function (cache) { return cache.addAll(FILES_TO_CACHE); })
            .then(function () { return self.skipWaiting(); })
    );
});

self.addEventListener("activate", function (event) {
    event.waitUntil(
        caches.keys().then(function (keys) {
            return Promise.all(
                keys.filter(function (key) { return key !== CACHE_NAME; })
                    .map(function (key) { return caches.delete(key); })
            );
        }).then(function () { return self.clients.claim(); })
    );
});

self.addEventListener("fetch", function (event) {
    const req = event.request;
    const url = new URL(req.url);

    // Запросы к серверу синхронизации (в том числе Realtime) никогда не кэшируем
    if (req.method !== "GET" || url.origin !== location.origin) return;

    // Сначала свежая версия из сети, при отсутствии интернета берём из кэша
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
                // Запасная страница нужна только для переходов, а не для скриптов и стилей
                return req.mode === "navigate" ? caches.match("./index.html") : Response.error();
            });
        })
    );
});
