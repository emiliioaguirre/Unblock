// Twitch counts how many lives an address opens per hour, so viewers share one opening

export const SHARE_MS = 60 * 60_000
export const IDLE_MS = 60_000
// well under the length of a segment (2 s)
export const HOT_MS = 500
export const STUCK_MS = 20_000
export const MAX_LIVES = 1000
// a second address that fails where the first one works rests for a while
export const WAY_FAILS = 3
export const WAY_DOWN_MS = 5 * 60_000

// null without a broadcast id: what we can't compare is never shared
export function liveSignature(text) {
  const id = /[:,]BROADCAST-ID="([^"]+)"/.exec(text)?.[1] || /DATA-ID="BROADCAST-ID",VALUE="([^"]+)"/.exec(text)?.[1]
  if (!id) return null
  const names = String(text)
    .split('\n')
    .filter((l) => l.startsWith('#EXT-X-STREAM-INF'))
    .map((l) => /[:,](?:VIDEO|STABLE-VARIANT-ID)="([^"]*)"/.exec(l)?.[1] || /RESOLUTION=(\d+x\d+)/.exec(l)?.[1] || '?')
  return names.length ? `${id} ${names.sort().join(',')}` : null
}

const playlistUrls = (text) =>
  String(text)
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('https://'))

const LIVE_PLAYLIST = /^https:\/\/[a-z0-9.-]+\.ttvnw\.net\/v1\/playlist\//i

const noWay = () => ({ opened: 0, reads: 0, ads: 0 })

export function createLiveShare(upstream, { now = Date.now, onCount = null, onWayDown = null, isAd = null } = {}) {
  const lives = new Map()
  const all = new Set()
  const owner = new Map()
  const ways = [upstream].flat().map((fetch) => ({ fetch, fails: 0, downUntil: 0, hour: noWay(), last: noWay() }))
  const first = ways[0]
  let hour = { at: 0, opened: 0, shared: 0 }
  let last = { opened: 0, shared: 0 }

  function roll() {
    const h = Math.floor(now() / 3_600_000)
    if (hour.at === h) return
    const next = hour.at === h - 1
    last = next ? { opened: hour.opened, shared: hour.shared } : { opened: 0, shared: 0 }
    hour = { at: h, opened: 0, shared: 0 }
    for (const w of ways) {
      w.last = next ? w.hour : noWay()
      w.hour = noWay()
    }
  }

  function count(what, way = first) {
    roll()
    hour[what]++
    if (what === 'opened') way.hour.opened++
    onCount?.(what)
  }

  function pickWay() {
    const up = ways.filter((w) => w === first || now() >= w.downUntil)
    if (up.length === 1) return first
    roll()
    const sum = (k) => up.reduce((n, w) => n + w.hour[k], 0) || 1
    const opened = sum('opened'),
      reads = sum('reads')
    const load = (w) => w.hour.opened / opened + w.hour.reads / reads
    return up.reduce((a, b) => (load(b) < load(a) ? b : a))
  }

  function retire(e) {
    if (lives.get(e.login) === e) lives.delete(e.login)
  }

  function drop(e) {
    retire(e)
    all.delete(e)
    for (const u of e.urls) if (owner.get(u) === e) owner.delete(u)
  }

  function sweep() {
    for (const e of all) {
      if (now() - e.read > IDLE_MS && (now() - e.at > SHARE_MS || lives.get(e.login) !== e)) drop(e)
    }
    if (all.size < MAX_LIVES) return
    const old = [...all].sort((a, b) => a.read - b.read)
    for (const e of old.slice(0, all.size - MAX_LIVES + 1)) drop(e)
  }

  async function readBy(way, url, init) {
    roll()
    way.hour.reads++
    const r = await way.fetch(url, init)
    const text = await r.text()
    if (isAd?.(text)) way.hour.ads++
    return { status: r.status, ok: r.ok, headers: [...r.headers], text }
  }

  // if the first address works, the second one is at fault, not the live
  async function load(e, url, init) {
    const way = e.way
    if (way === first || now() < way.downUntil) return readBy(first, url, init)
    const r = await readBy(way, url, init).catch(() => null)
    if (r?.ok) {
      way.fails = e.fails = 0
      return r
    }
    const again = await readBy(first, url, init)
    if (!again.ok) return again
    if (++e.fails >= WAY_FAILS && e.way === way) {
      e.way = first
      first.hour.opened++
    }
    if (++way.fails >= WAY_FAILS) {
      if (now() >= way.downUntil) onWayDown?.(ways.indexOf(way))
      way.fails = 0
      way.downUntil = now() + WAY_DOWN_MS
    }
    return again
  }

  function read(e, url, init) {
    e.read = now()
    const h = e.hot.get(url)
    if (h && (h.busy || now() - h.at < HOT_MS)) return h.got
    const mine = { at: now(), busy: true, got: null }
    mine.got = (async () => {
      try {
        const r = await load(e, url, init)
        const { text } = r
        if (r.status >= 400 && r.status < 500 && r.status !== 429) drop(e)
        else if (r.ok) {
          const seq = /#EXT-X-MEDIA-SEQUENCE:(\d+)/.exec(text)?.[1] ?? ''
          const s = e.seq.get(url)
          if (!s || s.seq !== seq) e.seq.set(url, { seq, at: now() })
          if (text.includes('#EXT-X-ENDLIST') || (s && s.seq === seq && now() - s.at > STUCK_MS)) drop(e)
        }
        return r
      } catch (err) {
        // told to everyone waiting, never kept
        if (e.hot.get(url) === mine) e.hot.delete(url)
        throw err
      } finally {
        mine.busy = false
      }
    })()
    e.hot.set(url, mine)
    return mine.got
  }

  async function alive(e) {
    if (!e.check && now() - e.read <= IDLE_MS) return true
    e.check ??= read(e, e.probe, { headers: e.headers, redirect: 'manual' })
      .then(
        (r) => r.status === 200,
        () => false,
      )
      .finally(() => {
        e.check = null
      })
    return (await e.check) && lives.get(e.login) === e
  }

  async function share(login, master) {
    const sign = liveSignature(master.text)
    const urls = playlistUrls(master.text)
    if (!sign || !urls.length) {
      count('opened')
      return master
    }
    const e = lives.get(login)
    if (e && e.sign === sign && now() - e.at <= SHARE_MS && (await alive(e))) {
      count('shared')
      return e.master
    }
    const cur = lives.get(login)
    if (cur && cur !== e && cur.sign === sign) {
      count('shared')
      return cur.master
    }
    if (cur) retire(cur)
    sweep()
    const fresh = {
      login,
      sign,
      master: { text: master.text, url: master.url },
      at: now(),
      read: now(),
      urls: [master.url, ...urls],
      probe: urls.at(-1),
      headers: master.headers || {},
      hot: new Map(),
      seq: new Map(),
      check: null,
      way: pickWay(),
      fails: 0,
    }
    lives.set(login, fresh)
    all.add(fresh)
    for (const u of fresh.urls) owner.set(u, fresh)
    count('opened', fresh.way)
    return fresh.master
  }

  // a live opened before a restart is shared again too
  function adopt(url) {
    if (ways.length < 2 || !LIVE_PLAYLIST.test(url)) return null
    sweep()
    const e = {
      login: null,
      sign: null,
      master: { text: '', url: null },
      at: now(),
      read: now(),
      urls: [url],
      hot: new Map(),
      seq: new Map(),
      check: null,
      way: pickWay(),
      fails: 0,
    }
    e.way.hour.opened++
    all.add(e)
    owner.set(url, e)
    return e
  }

  async function shareFetch(input, init = {}) {
    const url = String(input)
    const e = owner.get(url) ?? adopt(url)
    if (!e || (init.method && init.method !== 'GET') || new Headers(init.headers).has('range')) return first.fetch(input, init)
    if (url === e.master.url) {
      return new Response(e.master.text, {
        status: 200,
        headers: { 'Content-Type': 'application/vnd.apple.mpegurl', 'Cache-Control': 'no-cache, no-store' },
      })
    }
    const r = await read(e, url, init)
    return new Response([204, 205, 304].includes(r.status) ? null : r.text, { status: r.status, headers: r.headers })
  }

  const stats = () => {
    roll()
    const one = (w) => ({
      up: w === first || now() >= w.downUntil,
      lives: [...all].filter((e) => e.way === w && now() - e.read <= IDLE_MS).length,
      hour: { ...w.hour },
      last: { ...w.last },
    })
    return {
      lives: lives.size,
      hour: { opened: hour.opened, shared: hour.shared },
      last: { ...last },
      ...(ways.length > 1 ? { ways: ways.map(one) } : {}),
    }
  }
  const loginOf = (url) => owner.get(url)?.login ?? null
  return { share, fetch: shareFetch, stats, loginOf }
}
