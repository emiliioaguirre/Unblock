const TOKEN_RE = /^[A-Za-z0-9._-]{1,80}$/
// counted from its arrival too, the device clock may be late
export const TOKEN_TTL_MS = 24 * 3600_000
export const RENEW_MS = 3600_000
export const ASK_TIMEOUT_MS = 4000
const ASK_AGAIN_MS = 10 * 60_000
const ASK_OFF_MS = 3600_000
const KNOWN_MAX = 12

const isProxyPath = (u) => /\/api\/proxy$/.test(u.pathname)

export function tokenOf(url) {
  try {
    return new URL(url).searchParams.get('tu')
  } catch {
    return null
  }
}

// a redirect fails the request instead of taking the token to another server
export function tokenInit(url, init = {}) {
  return tokenOf(url) ? { ...init, redirect: 'error' } : init
}

export function withTokenParam(url, tu) {
  const hash = url.indexOf('#')
  const head = hash < 0 ? url : url.slice(0, hash)
  const tail = hash < 0 ? '' : url.slice(hash)
  const q = head.indexOf('?')
  const path = q < 0 ? head : head.slice(0, q)
  const params =
    q < 0
      ? []
      : head
          .slice(q + 1)
          .split('&')
          .filter((p) => p && !/^tu(=|$)/.test(p))
  if (tu) params.push(`tu=${encodeURIComponent(tu)}`)
  return (params.length ? `${path}?${params.join('&')}` : path) + tail
}

export function createProxyTokens({
  groupOf,
  fetchImpl = (...a) => fetch(...a),
  now = () => Date.now(),
  storage = null,
  storageKey = 'tu_proxy_token',
} = {}) {
  const best = new Map()
  const known = new Map()
  const asking = new Map()
  const quiet = new Map()

  function keep(group, tu, exp) {
    known.delete(tu)
    known.set(tu, { group, exp })
    while (known.size > KNOWN_MAX) known.delete(known.keys().next().value)
    const cur = best.get(group)
    if (cur && cur.tu !== tu && cur.exp >= exp) return false
    best.set(group, { tu, exp })
    return true
  }

  function save() {
    try {
      storage?.setItem(storageKey, JSON.stringify(Object.fromEntries(best)))
    } catch {}
  }

  try {
    const saved = JSON.parse(storage?.getItem(storageKey) || 'null')
    for (const [group, t] of Object.entries(saved && typeof saved === 'object' ? saved : {})) {
      const exp = Number(t?.exp)
      if (typeof t?.tu === 'string' && TOKEN_RE.test(t.tu) && exp > now() && exp <= now() + TOKEN_TTL_MS) keep(group, t.tu, exp)
    }
  } catch {}

  const fresh = (group) => {
    const cur = best.get(group)
    return cur && cur.exp > now() ? cur : null
  }

  function sameGroup(at, from) {
    if (!from) return true
    try {
      const { origin } = new URL(from)
      return origin === new URL(at.base).origin || groupOf(origin)?.group === at.group
    } catch {
      return false
    }
  }

  function note(base, data, from = '') {
    const at = groupOf(base)
    if (at && !sameGroup(at, from)) return false
    const tu = data?.tu
    const exp = Number(data?.tuExp)
    const t = now()
    if (!at || typeof tu !== 'string' || !TOKEN_RE.test(tu) || !Number.isFinite(exp) || exp <= t) return false
    if (keep(at.group, tu, Math.min(exp, t + TOKEN_TTL_MS))) save()
    return true
  }

  function ask(base) {
    const at = groupOf(base)
    if (!at) return Promise.resolve(false)
    if (asking.has(at.group)) return asking.get(at.group)
    if ((quiet.get(at.base) || 0) > now()) return Promise.resolve(false)
    quiet.set(at.base, now() + ASK_AGAIN_MS)
    // AbortSignal.timeout is missing on 2023 LG TVs
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), ASK_TIMEOUT_MS)
    const p = (async () => {
      try {
        const res = await fetchImpl(`${at.base}/api/token`, { cache: 'no-store', redirect: 'error', signal: ctrl.signal })
        if (res.status === 404) quiet.set(at.base, now() + ASK_OFF_MS)
        if (!res.ok) return false
        return note(at.base, await res.json())
      } catch {
        return false
      } finally {
        clearTimeout(timer)
        asking.delete(at.group)
      }
    })()
    asking.set(at.group, p)
    return p
  }

  function add(url) {
    if (typeof url !== 'string' || !url.includes('/api/proxy')) return url
    let u
    try {
      u = new URL(url)
    } catch {
      return url
    }
    if (!isProxyPath(u)) return url
    const at = groupOf(url)
    if (!at) return url
    const t = now()
    const cur = fresh(at.group)
    const has = u.searchParams.get('tu')
    const info = has ? known.get(has) : null
    if (has && !info) return url
    if (cur && cur.exp - t < RENEW_MS) ask(at.base)
    if (has && info.group === at.group && info.exp > t) return url
    if (!cur) {
      ask(at.base)
      // a token never goes to a server that didn't issue it
      return has && info.group !== at.group ? withTokenParam(url, null) : url
    }
    return has === cur.tu ? url : withTokenParam(url, cur.tu)
  }

  const link = (base, target, isVod = false) => add(`${base}/api/proxy?url=${encodeURIComponent(target)}&isVod=${isVod}`)

  async function ready(base) {
    const at = groupOf(base)
    if (!at) return null
    const cur = fresh(at.group)
    if (cur) {
      if (cur.exp - now() < RENEW_MS) ask(at.base)
      return cur.tu
    }
    await ask(at.base)
    return fresh(at.group)?.tu ?? null
  }

  function refused(url) {
    const at = groupOf(url)
    if (!at) return
    const has = tokenOf(url)
    if (has) {
      known.set(has, { group: at.group, exp: 0 })
      if (best.get(at.group)?.tu === has) {
        best.delete(at.group)
        save()
      }
    }
    ask(at.base)
  }

  const current = (base) => {
    const at = groupOf(base)
    return at ? (fresh(at.group)?.tu ?? null) : null
  }

  return { note, ask, add, link, ready, refused, current }
}
