const CACHE = 'tu-shell-v1'
// fixed name, changing it would break the automatic resubscription
const PUSH_CACHE = 'tu-push'
const keptKey = (u) => !u.search && (['/', '/stats', '/apps', '/__push-api'].includes(u.pathname) || /\.[a-z0-9]+$/i.test(u.pathname))

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => {
  e.waitUntil(
    (async () => {
      for (const k of await caches.keys()) if (k !== CACHE && k !== PUSH_CACHE) await caches.delete(k)
      try {
        const c = await caches.open(CACHE)
        for (const r of await c.keys()) if (!keptKey(new URL(r.url))) await c.delete(r)
      } catch {}
      await self.clients.claim()
    })(),
  )
})

self.addEventListener('fetch', (e) => {
  const req = e.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (url.origin !== self.location.origin) return
  if (url.pathname.startsWith('/api/')) return
  if (/^\/tv(\/|$)/.test(url.pathname)) return
  if (/^\/(privacy|terms)(\.html)?$/.test(url.pathname)) return
  if (/^\/dashboard(\.html)?$/.test(url.pathname)) return
  const page = url.pathname.startsWith('/stats') ? '/stats' : /^\/apps(\.html)?$/.test(url.pathname) ? '/apps' : '/'
  const key = req.mode === 'navigate' ? page : url.pathname
  const fromCache = async () => (await caches.match(key)) ?? (req.mode === 'navigate' ? await caches.match('/') : null)
  const fromNetwork = fetch(req).then((res) => {
    if (res.ok && res.type === 'basic' && !res.redirected) {
      const copy = res.clone()
      caches
        .open(CACHE)
        .then((c) => c.put(key, copy))
        .catch(() => {})
    }
    return res
  })
  e.respondWith(
    (async () => {
      // 3.5 s at most when there is a copy, weak networks can hang for much longer
      if (req.mode === 'navigate') {
        const first = await Promise.race([fromNetwork.catch(() => FAILED), new Promise((r) => setTimeout(() => r(SLOW), 3500))])
        if (first !== SLOW && first !== FAILED) return first
        const hit = await fromCache()
        if (hit) {
          if (first === SLOW) e.waitUntil(fromNetwork.catch(() => {}))
          return hit
        }
        if (first === FAILED) return Response.error()
        try {
          return await fromNetwork
        } catch {
          return Response.error()
        }
      }
      try {
        return await fromNetwork
      } catch {
        return (await fromCache()) ?? Response.error()
      }
    })(),
  )
})
const SLOW = Symbol('lent')
const FAILED = Symbol('échec')

self.addEventListener('push', (e) => {
  let data = {}
  try {
    data = e.data ? e.data.json() : {}
  } catch {}
  e.waitUntil(
    self.registration.showNotification(data.title || 'Unblock', {
      body: data.body || '',
      icon: data.icon || '/assets/icons/icon-192.png',
      badge: '/assets/icons/icon-192.png',
      tag: data.tag || undefined,
      data: { url: data.url || '/' },
    }),
  )
})

self.addEventListener('pushsubscriptionchange', (e) => {
  const old = e.oldSubscription
  const key = old?.options?.applicationServerKey
  if (!key) return
  e.waitUntil(
    (async () => {
      const sub =
        e.newSubscription ??
        (await self.registration.pushManager.getSubscription()) ??
        (await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }))
      if (!sub || !old.endpoint || sub.endpoint === old.endpoint) return
      const api =
        (await (await caches.open(PUSH_CACHE)).match('/__push-api').then((r) => r?.text())) ??
        (await (await caches.open(CACHE)).match('/__push-api').then((r) => r?.text()))
      if (!api) return
      await fetch(`${api}/api/push/subscribe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subscription: sub.toJSON(), replaces: old.endpoint }),
      })
    })().catch(() => {}),
  )
})

self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  const url = new URL(e.notification.data?.url || '/', self.location.origin)
  e.waitUntil(
    (async () => {
      const wins = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).filter((w) => {
        const u = new URL(w.url)
        return u.origin === self.location.origin && !u.pathname.startsWith('/stats') && !/^\/apps(\.html)?$/.test(u.pathname)
      })
      const win = wins.find((w) => w.focused) ?? wins[0]
      if (!win) {
        url.searchParams.set('notif', '1')
        return self.clients.openWindow(url.href)
      }
      await win.focus()
      win.postMessage({ type: 'open', url: url.href })
    })(),
  )
})
