// only numbers: no channel, address or account
import { createHash, randomBytes } from 'node:crypto'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import os from 'node:os'

export const KEEP_HOURS = 26
export const FIELDS = [
  'v',
  'web',
  'ios',
  'tv',
  'android',
  'other',
  'live',
  'vod',
  'ad',
  'chans',
  'open',
  'share',
  'req',
  'kb',
  'p50',
  'p95',
  'e4',
  'e5',
  'cpu',
  'load',
  'ram',
  'lag',
  'tok',
  'tnone',
  'tbad',
  'texp',
  'ext',
]
const TOKEN_FIELD = { ok: 'tok', none: 'tnone', bad: 'tbad', expired: 'texp' }

const ANDROID_APP = /AppleWebKit\/537\.36 Safari\/537\.36$/
// native fullscreen in Safari sends no Origin, so it counts as an iPhone
export function deviceOf(origin, ua = '') {
  if (/^file:|^null$/.test(origin || '') || /\bWeb0S\b/.test(ua)) return 'tv'
  if (origin) return 'web'
  if (/Apple ?TV|tvOS/i.test(ua)) return 'tv'
  if (ANDROID_APP.test(ua) || /Android|ExoPlayer|Media3|okhttp|Dalvik/i.test(ua)) return 'android'
  if (/iPhone|iPad|iPod|AppleCoreMedia|CFNetwork|Darwin|^AirPlay\//i.test(ua)) return 'ios'
  return /Mozilla/.test(ua) ? 'web' : 'other'
}

// a live's own segments are titled "live": anything else at the end is an ad
export function adAtEnd(text) {
  if (!text.includes('#EXT-X-TWITCH-') || !text.includes('#EXTINF') || text.includes('#EXT-X-PLAYLIST-TYPE')) return null
  const title = text.slice(text.lastIndexOf('#EXTINF')).split('\n', 1)[0].split(',').slice(1).join(',').trim()
  return text.includes('stitched-ad') && title !== 'live'
}

const pct = (list, p) => (list.length ? list[Math.min(list.length - 1, Math.floor(list.length * p))] : null)
export const hourKey = (t) => new Date(t).toISOString().slice(0, 13)

function systemProbe() {
  let cpu = process.cpuUsage(),
    at = process.hrtime.bigint()
  const loop = monitorEventLoopDelay({ resolution: 20 })
  loop.enable()
  return () => {
    const now = process.hrtime.bigint(),
      used = process.cpuUsage(cpu)
    const out = {
      cpu: Math.round(((used.user + used.system) / (Number(now - at) / 1000)) * 1000) / 10,
      load: Math.round((os.loadavg()[0] / Math.max(1, os.cpus().length)) * 100),
      ram: Math.round(process.memoryUsage().rss / 1048576),
      lag: Math.round(loop.percentile(99) / 1e6),
    }
    cpu = process.cpuUsage()
    at = now
    loop.reset()
    return out
  }
}

export function createMinutes({ now = Date.now, system = systemProbe() } = {}) {
  const hours = new Map()
  let cur = null

  const open = (m) => ({
    m,
    salt: randomBytes(16),
    who: new Map(),
    chans: new Set(),
    waits: [],
    n: { open: 0, share: 0, req: 0, kb: 0, e4: 0, e5: 0, tok: 0, tnone: 0, tbad: 0, texp: 0, ext: 0 },
  })

  function close(c) {
    const t = c.m * 60_000,
      key = hourKey(t),
      i = new Date(t).getUTCMinutes()
    if (!hours.has(key)) {
      hours.set(key, Object.fromEntries(FIELDS.map((f) => [f, Array(60).fill(null)])))
      for (const k of hours.keys()) if (k < hourKey(t - (KEEP_HOURS - 1) * 3_600_000)) hours.delete(k)
    }
    const people = [...c.who.values()]
    const of = (f) => people.filter(f).length
    c.waits.sort((a, b) => a - b)
    const row = {
      v: people.length,
      live: of((p) => p.live),
      vod: of((p) => p.vod),
      ad: of((p) => p.ad),
      chans: c.chans.size,
      ...Object.fromEntries(['web', 'ios', 'tv', 'android', 'other'].map((d) => [d, of((p) => p.d === d)])),
      ...c.n,
      kb: Math.round(c.n.kb / 1024),
      p50: pct(c.waits, 0.5),
      p95: pct(c.waits, 0.95),
      ...system(),
    }
    const h = hours.get(key)
    for (const f of FIELDS) h[f][i] = Number.isFinite(row[f]) ? row[f] : null
  }

  function tick() {
    const m = Math.floor(now() / 60_000)
    if (cur && cur.m === m) return cur
    if (cur) close(cur)
    return (cur = open(m))
  }

  function hit({
    ip = '',
    ua = '',
    origin = '',
    live = false,
    vod = false,
    ad = false,
    chan = null,
    bytes = 0,
    wait = null,
    status = 200,
    token = null,
    outside = false,
  }) {
    const c = tick()
    c.n.req++
    c.n.kb += bytes
    if (status >= 500) c.n.e5++
    else if (status >= 400) c.n.e4++
    if (TOKEN_FIELD[token]) c.n[TOKEN_FIELD[token]]++
    if (outside) c.n.ext++
    if (!live && !vod) return
    const id = createHash('sha256').update(c.salt).update(`${ip}|${ua}`).digest('base64').slice(0, 16)
    let p = c.who.get(id)
    if (!p) c.who.set(id, (p = { d: deviceOf(origin, ua), live: false, vod: false, ad: false }))
    if (live) p.live = true
    if (vod) p.vod = true
    if (ad) p.ad = true
    if (chan) c.chans.add(createHash('sha256').update(c.salt).update(chan).digest('base64').slice(0, 12))
    if (live && wait != null && c.waits.length < 5000) c.waits.push(Math.round(wait))
  }

  const opened = (what) => {
    const c = tick()
    if (what in c.n) c.n[what]++
  }

  function since(from = '') {
    tick()
    return Object.fromEntries([...hours].filter(([k]) => k >= from))
  }
  return { hit, opened, since, tick }
}
