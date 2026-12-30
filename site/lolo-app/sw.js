/* ==========================================================================
   لولو — service worker
   بيخزّن هيكل التطبيق والمنيو عشان يفتح من غير نت،
   وبيعدّي أي طلب للـAPI على النت مباشرة (مفيش كاش للأوردرات).
   ========================================================================== */
var VERSION = "lolo-pwa-v16";
var SHELL = [
  "./",
  "index.html",
  "styles.css",
  "fonts.css",
  "config.js",
  "/menu-data.js",
  "app.js",
  "manifest.webmanifest",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/icon-maskable-512.png",
  "icons/apple-touch-icon.png",
  "fonts/LoloDisplay-400-0.woff2",
  "fonts/LoloDisplay-400-1.woff2",
  "fonts/LoloText-400-2.woff2",
  "fonts/LoloText-700-3.woff2"
];

self.addEventListener("install", function (e) {
  e.waitUntil(
    caches.open(VERSION).then(function (c) {
      return c.addAll(SHELL);
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener("activate", function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        return k === VERSION ? null : caches.delete(k);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener("fetch", function (e) {
  var req = e.request;
  if (req.method !== "GET") return;
  var url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (url.pathname.indexOf("/api/") === 0) return; // الأوردرات دايمًا من النت

  // التنقل: جرّب النت الأول، ولو مفيش نت افتح النسخة المخزّنة
  if (req.mode === "navigate") {
    e.respondWith(
      fetch(req).then(function (res) {
        var copy = res.clone();
        caches.open(VERSION).then(function (c) { c.put("index.html", copy); });
        return res;
      }).catch(function () {
        return caches.match("index.html").then(function (r) { return r || caches.match("./"); });
      })
    );
    return;
  }

  // الملفات: من الكاش فورًا مع تحديث في الخلفية
  e.respondWith(
    caches.match(req).then(function (hit) {
      var net = fetch(req).then(function (res) {
        if (res && res.status === 200) {
          var copy = res.clone();
          caches.open(VERSION).then(function (c) { c.put(req, copy); });
        }
        return res;
      }).catch(function () { return hit; });
      return hit || net;
    })
  );
});


/* ---------- إشعارات الويب ---------- */
self.addEventListener("push", function (event) {
  var data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) { data = {}; }
  var title = data.title || "لولو";
  var opts = {
    body: data.body || "",
    icon: "icons/icon-192.png",
    badge: "icons/icon-192.png",
    tag: data.tag || "lolo",
    dir: "rtl",
    lang: "ar",
    data: { url: data.url || "/" },
    vibrate: [120, 60, 120]
  };
  event.waitUntil(self.registration.showNotification(title, opts));
});

self.addEventListener("notificationclick", function (event) {
  event.notification.close();
  var url = (event.notification.data && event.notification.data.url) || "/";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(function (list) {
      for (var i = 0; i < list.length; i++) {
        if (list[i].url.indexOf(self.registration.scope) === 0) {
          list[i].focus();
          if (list[i].navigate) list[i].navigate(url);
          return;
        }
      }
      return self.clients.openWindow(url);
    })
  );
});
