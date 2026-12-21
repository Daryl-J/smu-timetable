/* 南医大课表 · Service Worker
 * 原生实现，不依赖 workbox。缓存名带构建版本：nkb-<APP_VER>。
 * 版本来自注册时的 query（sw.js?v=20261102204500），
 * 因为脚本 URL 每次构建都会变，浏览器会把它当成新 SW → 自动更新缓存。
 *
 * 策略（不能一刀切）：
 *   1) 页面导航（普通）      → stale-while-revalidate（缓存命中立刻出首屏，后台静默换新）
 *   2) 页面导航（带 v= 参数）→ network-first（更新链路专用：必须真的拿到新 HTML）
 *   3) version.json         → network-only，绝不缓存（否则版本检测会读到自己缓存的假版本）
 *   4) 同源静态资源          → cache-first（图 / 字体 / 脚本 / 样式）
 *   5) 其余（跨域、非 GET）  → 直接放行，不介入
 *
 * 为什么导航要 stale-while-revalidate：
 *   iOS 上 PWA 冷启动会回收 SW、HTTP 缓存也不可靠，network-first 意味着每次点图标
 *   都要等一次真实网络往返；弱网时就是几秒白屏。改成「先给缓存那一份」后，
 *   首屏不再依赖网络；新版本由后台 revalidate 写回缓存，下次打开即生效。
 *   为了让「立即更新」仍然可用，index.html 里的 _reloadWithVer() 会带 ?v=xxx 请求，
 *   那条路径走 network-first，绕过缓存。
 */
'use strict';

var VERSION = 'dev';
try {
  var qs = new URLSearchParams(self.location.search);
  VERSION = qs.get('v') || 'dev';
} catch (e) { /* 极老的浏览器没有 URLSearchParams，用 dev 也能跑 */ }

var CACHE = 'nkb-' + VERSION;

/* 首次安装就把当前页面存一份：这样「装完立刻断网」也有东西可看 */
var SHELL = ['./'];

self.addEventListener('install', function (event) {
  event.waitUntil(self.skipWaiting());
  /* 预缓存失败不能挡住安装，所以单独兜住错误 */
  event.waitUntil(
    caches.open(CACHE).then(function (cache) {
      return cache.addAll(SHELL);
    }).catch(function () {})
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (names) {
      return Promise.all(names.map(function (name) {
        if (name.indexOf(CACHE) !== 0) return caches.delete(name);
        return null;
      }));
    }).then(function () {
      return self.clients.claim();
    })
  );
});

/* 页面可以要求「把某个导航 URL 的缓存换成最新版」，用于 checkUpdate() 发现新版本后
   先把壳换掉（但不立刻 reload），这样用户下次打开就是新版本。
   消息格式：{type:'revalidate', url:'https://host/path'} */
self.addEventListener('message', function (event) {
  var data = event.data || {};
  if (data.type !== 'revalidate') return;
  var target = data.url || './';
  var job = caches.open(CACHE).then(function (cache) {
    return fetch(target, {cache: 'reload'}).then(function (res) {
      if (res && res.ok && res.type === 'basic') {
        return cache.put(navKey(target), res.clone()).catch(function () {});
      }
      return null;
    }).catch(function () { return null; });
  }).catch(function () {});
  if (event.waitUntil) event.waitUntil(job);
});

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (!req || req.method !== 'GET') return;   /* 非 GET 不介入 */

  var url;
  try { url = new URL(req.url); } catch (e) { return; }

  /* 1) 页面导航 */
  if (req.mode === 'navigate') {
    if (hasVerParam(url)) {
      /* 带 v= → 更新链路，必须走网络（否则 _reloadWithVer 会拿回旧缓存页，
         变成「永远更新不到新版本」） */
      event.respondWith(networkFirst(event, req));
    } else {
      /* 普通启动（点图标 / start_url）→ 缓存先给，后台换新 */
      event.respondWith(staleWhileRevalidate(event, req));
    }
    return;
  }

  /* 2) 版本文件与统计 API：只走网络，绝不进缓存 */
  if (/version\.json$/.test(url.pathname) || /^\/api\//.test(url.pathname)) return;

  /* 3) 同源静态资源：cache-first（sw.js 自己不缓存，不然换不了版本） */
  var sameOrigin = (url.origin === self.location.origin);
  var isStatic = /\.(?:png|jpg|jpeg|svg|ico|css|js|woff2)$/i.test(url.pathname);
  var isSelf = /\/sw\.js$/i.test(url.pathname);
  if (sameOrigin && isStatic && !isSelf) {
    event.respondWith(cacheFirst(req));
    return;
  }

  /* 4) 其余直接放行 */
});

/* ---------------- 策略实现 ---------------- */

/* 导航缓存的 key：只按 origin + pathname 存一份，丢掉查询串。
   理由：start_url 会带 ?sharecode=xxx，_reloadWithVer 会带 ?v=xxx，
   测试会带 ?offline=1 …… 若按完整 URL 存，一份页面会被存成十几份，
   cache.match 还可能在它们之间匹到旧的那份。归一化后每个路径只有一条。 */
function navKey(urlStr) {
  try {
    var u = new URL(urlStr, self.location.href);
    return u.origin + u.pathname;
  } catch (e) {
    return urlStr;
  }
}

/* 请求 URL 里是否带 v= 参数（?v= / &v= 都算）。用正则而不是 URLSearchParams，
   是为了对齐 index.html 里 _reloadWithVer 的拼法，也不依赖新 API。 */
function hasVerParam(url) {
  return /(?:^|[?&])v=/.test(url.search || '');
}

/* stale-while-revalidate：命中缓存立刻返回，同时后台抓一份写回缓存。
   没命中就走网络；网络失败再回退到 matchNavigation / offlinePage()。 */
function staleWhileRevalidate(event, req) {
  var key = navKey(req.url);
  return caches.open(CACHE).then(function (cache) {
    return cache.match(key).then(function (hit) {
      /* 后台刷新：无论命中与否都跑，命中时用 event.waitUntil 拖住生命周期，
         否则 respondWith 一 resolve，fetch 事件结束，后台写入会被丢掉。
         用 {cache:'reload'} 绕过 Safari HTTP 缓存，并在偶发丢包时重试一次。 */
      function fetchFresh() {
        return fetch(req.url, {cache: 'reload', credentials: 'same-origin'}).then(function (res) {
          if (res && res.ok && res.type === 'basic') {
            return cache.put(key, res.clone()).then(function () { return true; }).catch(function () { return false; });
          }
          return false;
        });
      }
      var refresh = fetchFresh().catch(function () {
        return fetchFresh().catch(function () { return false; });
      });

      if (hit) {
        event.waitUntil(refresh);
        return hit;
      }
      return refresh.then(function () {
        return cache.match(key).then(function (fresh) {
          if (fresh) return fresh;
          return matchNavigation(req).then(function (fallback) {
            return fallback || offlinePage();
          });
        });
      });
    });
  }).catch(function () {
    return matchNavigation(req).then(function (fallback) {
      return fallback || offlinePage();
    });
  });
}

/* network-first：只给「带 v= 的更新请求」用 */
function networkFirst(event, req) {
  var key = navKey(req.url);
  return fetch(req.url, {cache: 'reload', credentials: 'same-origin'}).then(function (res) {
    if (res && res.ok && res.type === 'basic') {
      var copy = res.clone();
      var saveJob = caches.open(CACHE).then(function (cache) {
        return cache.put(key, copy);
      }).catch(function () {});
      if (event && event.waitUntil) event.waitUntil(saveJob);
    }
    return res;
  }).catch(function () {
    return matchNavigation(req).then(function (hit) {
      if (hit) return hit;
      return offlinePage();
    });
  });
}

/* 离线找页面：先找这个 URL（忽略查询串），再退到任意一条「像页面」的缓存。
   注意：Cache API 不会保留 request.mode，取回来一律是 no-cors，
   所以只能按 URL 形状兜底判断（'/' 或以 .html 结尾）。 */
function matchNavigation(req) {
  var current = null;
  return caches.open(CACHE).then(function (cache) {
    current = cache;
    return cache.match(req, {ignoreSearch: true});
  }).then(function (hit) {
    if (hit) return hit;
    return findAnyNavigation(current);
  });
}

function navLike(req) {
  if (!req) return false;
  if (req.mode === 'navigate') return true;
  try {
    var u = new URL(req.url);
    return /\/$/.test(u.pathname) || /\.html?$/i.test(u.pathname);
  } catch (e) { return false; }
}

function findAnyNavigation(current) {
  return caches.keys().then(function (names) {
    /* 当前缓存优先，其余按顺序兜底 */
    var ordered = [];
    if (current && names.indexOf(CACHE) >= 0) ordered.push(CACHE);
    names.forEach(function (n) { if (n !== CACHE) ordered.push(n); });

    var i = 0;
    function next() {
      if (i >= ordered.length) return null;
      var name = ordered[i++];
      return scan(name);
    }
    function scan(name) {
      return caches.open(name).then(function (cache) {
        return cache.keys().then(function (reqs) {
          var j = 0;
          function step() {
            if (j >= reqs.length) return next();
            var r = reqs[j++];
            if (navLike(r)) {
              return cache.match(r).then(function (res) { return res || step(); });
            }
            return step();
          }
          return step();
        });
      }).catch(function () { return next(); });
    }
    return next();
  }).catch(function () { return null; });
}

function cacheFirst(req) {
  return caches.open(CACHE).then(function (cache) {
    return cache.match(req).then(function (hit) {
      if (hit) return hit;
      return fetch(req).then(function (res) {
        if (res && res.ok && res.type === 'basic') {
          var copy = res.clone();
          cache.put(req, copy).catch(function () {});
        }
        return res;
      });
    }).catch(function () {
      return new Response('', {status: 504, statusText: 'offline'});
    });
  }).catch(function () {
    return fetch(req);
  });
}

/* ---------------- 极简离线页 ---------------- */
var OFFLINE_HTML = '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">' +
  '<title>南医大课表 · 离线</title><style>' +
  'html,body{margin:0;height:100%;background:#f4f4f6;color:#111116;' +
  'font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Helvetica Neue",Arial,sans-serif}' +
  '.bx{min-height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;' +
  'padding:32px;text-align:center;gap:10px}' +
  '.ico{font-size:38px;line-height:1}' +
  'h1{margin:6px 0 0;font-size:19px;letter-spacing:-.3px}' +
  'p{margin:0;font-size:13.5px;line-height:1.75;color:#8b8b93;max-width:15em}' +
  'button{margin-top:18px;padding:12px 26px;border:0;border-radius:999px;background:#4f46e5;' +
  'color:#fff;font:inherit;font-size:15px;font-weight:650;cursor:pointer}' +
  'button:active{transform:scale(.97)}' +
  '@media (prefers-color-scheme:dark){html,body{background:#0b0b0d;color:#f5f5f7}' +
  'p{color:#8d8d98}button{background:#a5a1ff;color:#0b0b0d}}' +
  '</style></head><body><div class="bx">' +
  '<div class="ico">📶</div>' +
  '<h1>现在是离线状态</h1>' +
  '<p>这次没连上网络，课表也没能取回来。连上网之后点下面按钮再试一次。</p>' +
  '<button onclick="location.reload()">重试</button>' +
  '</div></body></html>';

function offlinePage() {
  return new Response(OFFLINE_HTML, {
    status: 200,
    headers: {'Content-Type': 'text/html; charset=utf-8'}
  });
}
