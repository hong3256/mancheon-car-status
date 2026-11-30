/* 만천초등학교 직원 차량 현황 — 서비스 워커
   · index.html 은 network-first(열 때마다 새 판을 먼저 받고, 없으면 캐시로 연다).
   · 화면 파일(styles.css·app.js·아이콘)은 캐시 우선(stale-while-revalidate).
   · 교직원 명단은 캐시에 저장하지 않는다(불러올 때마다 Apps Script에서 받아온다).
*/
var CACHE = 'mancheon-car-v4';
var SHELL = new URL('./index.html', self.location.href).href;
var CORE = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-512.png',
  './apple-touch-icon.png',
  './favicon.png'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE).then(function (cache) {
      /* 브라우저 HTTP 캐시에 남은 옛 파일을 쓰지 않도록 cache:'reload' 로 새로 받아 둔다. */
      return Promise.all(CORE.map(function (url) {
        return fetch(new Request(url, { cache: 'reload' })).then(function (res) {
          if (res && (res.ok || res.type === 'opaque')) return cache.put(url, res);
        })['catch'](function () { });
      }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;   /* 구글 시트(Apps Script) 요청은 건드리지 않는다 */

  var isShell = url.pathname.slice(-1) === '/' || url.pathname.slice(-11) === '/index.html';
  if (isShell) {
    event.respondWith(
      fetch(req).then(function (res) {
        var copy = res.clone();
        caches.open(CACHE).then(function (c) { c.put(req, copy); });
        return res;
      })['catch'](function () {
        return caches.match(req).then(function (hit) { return hit || caches.match(SHELL); });
      })
    );
    return;
  }
  event.respondWith(
    caches.match(req).then(function (hit) {
      var net = fetch(req).then(function (res) {
        var copy = res.clone();
        caches.open(CACHE).then(function (c) { c.put(req, copy); });
        return res;
      })['catch'](function () { return hit; });
      return hit || net;
    })
  );
});
