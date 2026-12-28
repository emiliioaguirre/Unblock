// clients are known by a daily fingerprint: no address is ever kept
import { createHash, randomBytes } from 'node:crypto'
import { deviceOf, hourKey, KEEP_HOURS } from './minutes.mjs'

export const DEVICES = ['web', 'ios', 'tv', 'android', 'other']
const SLOT = { ok: 'ok', none: 'none', bad: 'bad', expired: 'exp' }
export const LIST_MAX = 20
const UA_MAX = 120
const ORIGIN_MAX = 60
// one token on more networks than this is a shared link
export const SHARED_NETS = 4
// an expired token also comes from someone who watches a live for over 24 hours
export const BAD_MIN = 3
export const EXPIRED_MIN = 60
export const UNKNOWN_MIN = 120
// a player stuck on a finished live: worth showing, but not an outside client
export const LOOP_MIN = 120
const LOOP_SHARE = 0.9
const CLIENTS_MAX = 20_000
const SUBJECTS_MAX = 200
const TOKENS_MAX = 50_000

// native players and the apps send no Origin; the site always does
const KNOWN = [
  /\bAppleCoreMedia\//,
  /\bCFNetwork\/[\d.]+ Darwin\//,
  /^Mozilla\/5\.0 \(Windows NT 10\.0; Win64; x64\) AppleWebKit\/537\.36 Safari\/537\.36$/,
  /^okhttp\/[\d.]+$/,
  /\b(?:ExoPlayerLib|AndroidXMedia3)\//,
  /\bWeb0S\b/,
  /^AirPlay\/[\d.]+ /,
  /^VLC\/|\bLibVLC\//,
  /^Mozilla\/5\.0 \((?:iPhone|iPad|iPod|Macintosh)[^)]*\) AppleWebKit\/[\d.]+ \(KHTML, like Gecko\) Version\/[\d.]+(?: Mobile\/\w+)? Safari\/[\d.]+$/,
]
export const knownAgent = (ua) => KNOWN.some((re) => re.test(String(ua || '')))

export function netOf(ip = '') {
  const s = String(ip).trim().toLowerCase().replace(/%.*$/, '')
  const v4 = /(?:^|:)(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}$/.exec(s)
  if (v4) return `${v4[1]}.0/24`
  if (!s.includes(':')) return s
  const [head, tail] = s.split('::')
  const left = head ? head.split(':') : []
  const right = tail ? tail.split(':') : []
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right]
  return `${groups
    .slice(0, 3)
    .map((g) => g.padStart(4, '0'))
    .join(':')}::/48`
}

const clean = (v, max) =>
  String(v || '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, max)
const counts = () => ({ ok: 0, none: 0, bad: 0, exp: 0, off: 0 })

// a known app without a token is never outside: old versions send none
export function verdict(c) {
  const why = []
  if (c.n.bad >= BAD_MIN) why.push('bad')
  if (c.n.exp >= EXPIRED_MIN) why.push('expired')
  if (c.shared) why.push('shared')
  if (!c.known && !c.ours && c.req >= UNKNOWN_MIN) why.push('unknown')
  const ext = why.length > 0
  if (c.req >= LOOP_MIN && c.e4 >= c.req * LOOP_SHARE && c.subjects.size <= 2) why.push('loop')
  return { why, ext }
}

export function createClients({ now = Date.now, ourOrigin = (o) => Boolean(o) } = {}) {
  const hours = new Map()
  let cur = null
  let day = null

  const saltOf = (t) => {
    const d = new Date(t).toISOString().slice(0, 10)
    if (day?.d !== d) day = { d, salt: randomBytes(16) }
    return day.salt
  }
  const print = (salt, text, n) => createHash('sha256').update(salt).update(String(text)).digest('base64url').slice(0, n)

  const open = (key) => ({ key, clients: new Map(), tokens: new Map(), dev: Object.fromEntries(DEVICES.map((d) => [d, counts()])) })

  function report(h) {
    const list = []
    for (const c of h.clients.values()) {
      const { why, ext } = verdict(c)
      if (!why.length) continue
      list.push({
        id: c.id,
        ua: c.ua,
        origin: c.origin,
        dev: c.dev,
        why,
        ext,
        req: c.req,
        e4: c.e4,
        n: { ...c.n },
        kinds: [...c.kinds],
        chans: c.subjects.size,
        first: c.first,
        last: c.last,
      })
    }
    list.sort((a, b) => b.ext - a.ext || b.req - a.req)
    return { dev: structuredClone(h.dev), list: list.slice(0, LIST_MAX) }
  }

  function hour(t) {
    const key = hourKey(t)
    if (cur?.key === key) return cur
    if (cur) {
      hours.set(cur.key, report(cur))
      for (const k of hours.keys()) if (k < hourKey(t - (KEEP_HOURS - 1) * 3_600_000)) hours.delete(k)
    }
    return (cur = open(key))
  }

  function see({ ip = '', ua = '', origin = '', token = null, tu = '', kind = 'other', subject = null, status = 200 } = {}) {
    const t = now(),
      h = hour(t),
      salt = saltOf(t),
      minute = Math.floor(t / 60_000) * 60_000
    const slot = SLOT[token] || 'off'
    const dev = deviceOf(origin, ua)
    h.dev[dev][slot]++
    const id = print(salt, `${ip}|${ua}`, 8)
    let c = h.clients.get(id)
    if (!c) {
      if (h.clients.size >= CLIENTS_MAX) return { outside: false }
      c = {
        id,
        ua: clean(ua, UA_MAX),
        origin: clean(origin, ORIGIN_MAX),
        ours: Boolean(origin) && ourOrigin(origin, ua),
        known: knownAgent(ua),
        dev,
        n: counts(),
        req: 0,
        e4: 0,
        kinds: new Set(),
        subjects: new Set(),
        first: minute,
        last: minute,
        shared: false,
      }
      h.clients.set(id, c)
    }
    c.req++
    c.n[slot]++
    if (status >= 400 && status < 500) c.e4++
    c.kinds.add(kind)
    if (subject && c.subjects.size < SUBJECTS_MAX) c.subjects.add(print(salt, subject, 8))
    c.last = minute
    const given = String(tu || '')
    if (given && given.length <= 80) {
      const th = print(salt, given, 12)
      let e = h.tokens.get(th)
      if (!e && h.tokens.size < TOKENS_MAX) h.tokens.set(th, (e = { nets: new Set(), ids: new Set(), shared: false }))
      if (e) {
        if (e.nets.size <= SHARED_NETS) e.nets.add(print(salt, netOf(ip), 8))
        if (e.ids.size < 50) e.ids.add(id)
        if (!e.shared && e.nets.size > SHARED_NETS) {
          e.shared = true
          for (const x of e.ids) {
            const o = h.clients.get(x)
            if (o) o.shared = true
          }
        }
        if (e.shared) c.shared = true
      }
    }
    return { outside: verdict(c).ext }
  }

  function since(from = '') {
    const h = hour(now())
    const out = Object.fromEntries([...hours].filter(([k]) => k >= from))
    if (h.key >= from) out[h.key] = report(h)
    return out
  }
  return { see, since }
}
