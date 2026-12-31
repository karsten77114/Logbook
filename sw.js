// Service Worker — Pilot Logbook
const CACHE = 'logbook-v122'
const PRECACHE = [
  './',
  './index.html',
  './css/main.css',
  './js/app.js',
  './js/auth.js',
  './js/db.js',
  './js/config.js',
  './js/state.js',
  './js/pages/login.js',
  './js/pages/list.js',
  './js/pages/add.js',
  './js/pages/detail.js',
  './js/pages/dashboard.js',
  './js/pages/settings.js',
  './js/pages/roster.js',
  './js/pages/crew-detail.js',
  './js/pages/airplane-detail.js',
  './js/pages/experience.js',
  './js/ui/nav-icons.js',
  './js/ui/ftl-card.js',
  './js/utils/time.js',
  './js/utils/ftl.js',
  './js/utils/pending.js',
  './js/utils/experience.js',
  './js/utils/crew.js',
  './js/utils/nighttime.js',
  './js/utils/runway.js',
  './js/data/fleet.js',
  './js/data/airports.js',
  './js/data/airlines.js',
  './js/data/countries.js',
  './js/data/runways.js',
  './tools/import.html',
]

// Dev mode：localhost 完全不快取
const IS_DEV = self.location.hostname === 'localhost'
            || self.location.hostname === '127.0.0.1'

self.addEventListener('install', e => {
  console.log(`[SW] Installing ${CACHE}${IS_DEV ? ' (DEV — no cache)' : ''}...`)
  if (IS_DEV) { self.skipWaiting(); return }
  e.waitUntil(
    // GitHub Pages 讓瀏覽器保留檔案 10 分鐘；不略過的話，新版快取會存進舊檔
    caches.open(CACHE)
      .then(c => c.addAll(PRECACHE.map(u => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  )
})

self.addEventListener('activate', e => {
  console.log(`[SW] Activating ${CACHE}...`)
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
      .then(() => {
        // 新 SW 接管後，通知所有已開啟頁面重新整理以載入新版
        return self.clients.matchAll({ type: 'window' }).then(clients => {
          clients.forEach(c => c.postMessage({ type: 'SW_UPDATED', version: CACHE }))
        })
      })
  )
})

// 回報目前運行中的 SW 版本（Settings 頁顯示用）
self.addEventListener('message', e => {
  if (e.data && e.data.type === 'GET_VERSION') {
    e.ports[0]?.postMessage({ version: CACHE })
  }
})

self.addEventListener('fetch', e => {
  // Dev mode：全走 network，不經快取
  if (IS_DEV) {
    e.respondWith(fetch(e.request))
    return
  }

  const url = new URL(e.request.url)

  // Only cache this app's own static files. Dynamic/cross-origin APIs such as
  // flight track lookups must always hit the network because availability
  // changes after a flight lands.
  if (url.origin !== self.location.origin) {
    return
  }

  // Firebase / Google 請求：完全不攔截
  if (url.hostname.includes('firebase') || url.hostname.includes('google') ||
      url.hostname.includes('gstatic')) {
    return
  }

  const isAppCode = e.request.mode === 'navigate' ||
                    e.request.destination === 'document' ||
                    e.request.destination === 'script' ||
                    e.request.destination === 'style' ||
                    url.pathname.endsWith('.html') ||
                    url.pathname.endsWith('.js') ||
                    url.pathname.endsWith('.css')

  // App shell/code must be network-first. Stale-first can keep iOS PWA on an
  // old JS bundle even after a new service worker has activated.
  if (isAppCode) {
    e.respondWith(
      caches.open(CACHE).then(cache =>
        // no-cache：每次都向伺服器確認，沒變只回 304；避免剛上線時新舊模組混用
        fetch(e.request, { cache: 'no-cache' }).then(res => {
          if (res.ok && e.request.method === 'GET') cache.put(e.request, res.clone())
          return res
        }).catch(() => cache.match(e.request))
      )
    )
    return
  }

  // Other same-origin assets keep stale-while-revalidate for fast offline loads.
  e.respondWith(
    caches.open(CACHE).then(cache =>
      cache.match(e.request).then(cached => {
        const networkFetch = fetch(e.request).then(res => {
          if (res.ok && e.request.method === 'GET') {
            cache.put(e.request, res.clone())
          }
          return res
        }).catch(() => cached)
        return cached || networkFetch
      })
    )
  )
})
