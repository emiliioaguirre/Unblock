// video relay for a personal server, runs the Worker's proxy without its quota

import http from 'node:http'
import https from 'node:https'
import dns from 'node:dns'
import net from 'node:net'
import zlib from 'node:zlib'
import { createHash, randomBytes, webcrypto } from 'node:crypto'
import { Readable, pipeline as pipe } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import worker from './worker.mjs'
import { createLiveShare } from './live-share.mjs'
import { adAtEnd, createMinutes } from './minutes.mjs'
import { createClients, knownAgent } from './clients.mjs'

const PORT = Number(process.env.RELAY_PORT) || 8788
const PUBLIC_ORIGIN = (process.env.PUBLIC_ORIGIN || '').trim().replace(/\/+$/, '')
// a malformed address would fail every request, so don't start
if (PUBLIC_ORIGIN) {
  let ok = false
  try {
    const u = new URL(PUBLIC_ORIGIN)
    ok = /^https?:$/.test(u.protocol) && Boolean(u.hostname)
  } catch {}
  if (!ok) {
    console.error(`PUBLIC_ORIGIN invalide (« ${PUBLIC_ORIGIN} ») : mettre RELAY_DOMAIN=… dans le fichier .env (docs/relay.md).`)
    process.exit(1)
  }
}
// only names from this list, so a made-up Host header changes nothing
const ALIAS_HOSTS = new Set(
  String(process.env.PUBLIC_ALIASES || '')
    .split(/[\s,]+/)
    .map((s) =>
      s
        .trim()
        .toLowerCase()
        .replace(/^https?:\/\//, '')
        .replace(/[/:].*$/, ''),
    )
    .filter((h) => /^[a-z0-9.-]+$/.test(h)),
)
function requestBase(req) {
  const host = String(req.headers.host || '')
    .toLowerCase()
    .replace(/:\d+$/, '')
  if (PUBLIC_ORIGIN && ALIAS_HOSTS.has(host)) return `${new URL(PUBLIC_ORIGIN).protocol}//${host}`
  return PUBLIC_ORIGIN || `http://${req.headers.host || `localhost:${PORT}`}`
}
const VERSION = /^[0-9a-f]{7,40}$/i.test(String(process.env.GIT_SHA || '').trim()) ? process.env.GIT_SHA.trim().toLowerCase() : ''
const BRANCH = String(process.env.GIT_BRANCH || '')
  .trim()
  .replace(/[^\w./-]/g, '')
  .slice(0, 100)
const ALLOWED = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((s) => s.trim().replace(/\/+$/, ''))
  .filter(Boolean)
  .map((p) => new RegExp(`^${p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[a-z0-9-]*')}$`, 'i'))

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Range',
  'Access-Control-Expose-Headers': 'Content-Length, Content-Range',
  'Access-Control-Max-Age': '86400',
}

// LG apps send file:// or null, other sites can get those too, so check for a TV
const TV_APP_ORIGIN = 'file://com.mxfia19.twitchunblock-webos'
const tvAppOk = (o, ua) => o === TV_APP_ORIGIN || ((o === 'null' || o === 'file://') && /\b(Web0S|Tizen)\b/i.test(ua || ''))

const originOk = (o, ua) => !o || !ALLOWED.length || ALLOWED.some((re) => re.test(o)) || tvAppOk(o, ua)

// the key stays in memory and is never logged
let proxyToken = null
const TOKEN_KEY = /^[A-Za-z0-9_-]{43}$/
const TOKEN_MODES = new Set(['count', 'enforce'])
const TOKEN_STATUSES = new Set(['ok', 'none', 'bad', 'expired'])
// keeps video off servers that may only carry text
const PLAYLISTS_ONLY = process.env.PLAYLISTS_ONLY === '1'
function isLivePlaylist(url) {
  if (url.searchParams.get('isVod') === 'true') return false
  try {
    const u = new URL(url.searchParams.get('url'))
    return u.hostname === 'usher.ttvnw.net' ? u.pathname.startsWith('/api/channel/hls/') : /(^|\.)playlist\.ttvnw\.net$/.test(u.hostname)
  } catch {
    return false
  }
}
const tokenEnv = () => (proxyToken ? { PROXY_TOKEN: proxyToken } : {})
const clients = createClients({ ourOrigin: (o, ua) => (ALLOWED.length ? ALLOWED.some((re) => re.test(o)) || tvAppOk(o, ua) : Boolean(o)) })

let talkAgents = []
const TALK_AGENT_RE = /^[\x20-\x7e]{3,60}$/
const TALK_AGENTS_MAX = 8
const TALK_STICKY_MS = 24 * 3600 * 1000
const TALK_STICKY_MAX = 5000
const talkSalt = randomBytes(16)
const talkSeen = new Map()
function talkFor({ ip = '', ua = '', origin = '', tu = '' }) {
  if (!talkAgents.length) return false
  const now = Date.now()
  const key = createHash('sha256').update(talkSalt).update(String(ip)).digest('base64url').slice(0, 16)
  const agent = String(ua || '').toLowerCase()
  if (agent && talkAgents.some((a) => agent.includes(a))) {
    if (!talkSeen.has(key) && talkSeen.size >= TALK_STICKY_MAX) {
      for (const [k, until] of talkSeen) if (until <= now) talkSeen.delete(k)
      if (talkSeen.size >= TALK_STICKY_MAX) talkSeen.delete(talkSeen.keys().next().value)
    }
    talkSeen.set(key, now + TALK_STICKY_MS)
    return true
  }
  const until = talkSeen.get(key)
  if (!until) return false
  if (until <= now) {
    talkSeen.delete(key)
    return false
  }
  return !origin && !tu && !knownAgent(ua)
}

// only `name` is read, a custom source could send this server to any host
const LIVE_SOURCE = (process.env.LIVE_SOURCE || '').trim().toLowerCase() === 'twitch'
const minutes = createMinutes()
const TWO_WAYS = LIVE_SOURCE && /^(1|true|on|yes|oui)$/i.test((process.env.LIVE_IPV6 || '').trim())
const IPV4 = { family: 4, timeout: 30_000 }
const IPV6 = { family: 6, timeout: 5_000 }
const ANY = { family: 0, timeout: 30_000 }
if (TWO_WAYS) dns.setDefaultResultOrder('ipv4first')
const liveShare = LIVE_SOURCE
  ? createLiveShare(TWO_WAYS ? [proxyFetch, (u, init) => proxyFetch(u, init, IPV6)] : proxyFetch, {
      onCount: (what) => minutes.opened(what === 'opened' ? 'open' : 'share'),
      onWayDown: () => console.warn("[relais] IPv6 en échec alors que l'IPv4 répond : directs par l'IPv4 pendant 5 min"),
      isAd: adAtEnd,
    })
  : null
const proxyEnv = () => ({
  ...(liveShare ? { PROXY_FETCH: liveShare.fetch, SHARE_LIVE: liveShare.share } : { PROXY_FETCH: proxyFetch }),
  ...tokenEnv(),
})

async function handleLiveSource(req, res, url) {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS)
    return res.end()
  }
  if (req.method !== 'GET') {
    res.writeHead(405, CORS)
    return res.end()
  }
  if (!originOk(req.headers.origin, req.headers['user-agent'])) {
    res.writeHead(403)
    return res.end('Origin not allowed')
  }
  const ask = new URL('/api/get-live', url.origin)
  ask.searchParams.set('name', url.searchParams.get('name') || '')
  ask.searchParams.set('source', 'twitch')
  ask.searchParams.set('only', '1')
  const r = await worker.fetch(new Request(ask), proxyEnv(), { waitUntil() {}, passThroughOnException() {} })
  let body = await r.text()
  let status = r.status
  if (r.ok) {
    let source = null
    try {
      source = JSON.parse(body).source
    } catch {}
    if (source !== 'twitch') {
      status = 404
      body = JSON.stringify({ error: 'Twitch unavailable from this server' })
    }
  }
  res.writeHead(status, { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  res.end(body)
}

async function handleMasterPlaylist(req, res, url) {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS)
    return res.end()
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, CORS)
    return res.end()
  }
  if (!originOk(req.headers.origin, req.headers['user-agent'])) {
    res.writeHead(403)
    return res.end('Origin not allowed')
  }
  let item = ''
  try {
    item = decodeURIComponent(url.pathname.slice('/playlist/'.length))
  } catch {}
  const name = /^([a-z0-9_]{1,25})\.m3u8(?:\?|$)/i.exec(item)?.[1]?.toLowerCase()
  if (!name) {
    res.writeHead(400, CORS)
    return res.end()
  }
  const env = proxyEnv()
  const ctx = { waitUntil() {}, passThroughOnException() {} }
  const ask = new URL('/api/get-live', url.origin)
  ask.searchParams.set('name', name)
  ask.searchParams.set('source', 'twitch')
  ask.searchParams.set('only', '1')
  const r = await worker.fetch(new Request(ask), env, ctx)
  const text = await r.text().catch(() => '')
  let live = null
  try {
    live = r.ok ? JSON.parse(text) : null
  } catch {}
  const auto = live?.source === 'twitch' && live.links?.Auto
  if (!auto) {
    res.writeHead(404, CORS)
    return res.end()
  }
  const m = await worker.fetch(new Request(new URL(auto, url.origin)), env, ctx)
  const body = await m.text().catch(() => '')
  if (!m.ok || !body.startsWith('#EXTM3U')) {
    res.writeHead(502, CORS)
    return res.end()
  }
  res.writeHead(200, { ...CORS, 'Content-Type': 'application/vnd.apple.mpegurl', 'Cache-Control': 'no-store' })
  res.end(req.method === 'HEAD' ? undefined : body)
}

async function handleVodLinks(req, res, url) {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS)
    return res.end()
  }
  if (req.method !== 'GET') {
    res.writeHead(405, CORS)
    return res.end()
  }
  if (!originOk(req.headers.origin, req.headers['user-agent'])) {
    res.writeHead(403)
    return res.end('Origin not allowed')
  }
  const ask = new URL('/api/get-m3u8', url.origin)
  ask.searchParams.set('id', url.searchParams.get('id') || '')
  ask.searchParams.set('proxy', 'true')
  const r = await worker.fetch(
    new Request(ask),
    { PROXY_FETCH: proxyFetch, ...tokenEnv() },
    { waitUntil() {}, passThroughOnException() {} },
  )
  const body = await r.text()
  res.writeHead(r.status, { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  res.end(body)
}

async function handleVodMaster(req, res, url) {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS)
    return res.end()
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, CORS)
    return res.end()
  }
  if (!originOk(req.headers.origin, req.headers['user-agent'])) {
    res.writeHead(403)
    return res.end('Origin not allowed')
  }
  const ask = new URL('/api/vod-master' + url.search, url.origin)
  const r = await worker.fetch(
    new Request(ask, { method: req.method }),
    { PROXY_FETCH: proxyFetch, ...tokenEnv() },
    { waitUntil() {}, passThroughOnException() {} },
  )
  const body = req.method === 'HEAD' ? '' : await r.text()
  const out = {
    ...CORS,
    'Content-Type': r.headers.get('content-type') || 'text/plain',
    'Cache-Control': r.headers.get('cache-control') || 'no-store',
  }
  res.writeHead(r.status, out)
  res.end(body)
}

async function handleToken(req, res, url) {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS)
    return res.end()
  }
  if (req.method !== 'GET') {
    res.writeHead(405, CORS)
    return res.end()
  }
  if (!originOk(req.headers.origin, req.headers['user-agent'])) {
    res.writeHead(403)
    return res.end('Origin not allowed')
  }
  const r = await worker.fetch(new Request(new URL('/api/token', url.origin)), tokenEnv(), { waitUntil() {}, passThroughOnException() {} })
  const body = await r.text()
  res.writeHead(r.status, { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  res.end(body)
}

const NTFY_WORKER = (process.env.NTFY_WORKER ?? 'https://unblock.emilioaguirre.dev').trim().replace(/\/+$/, '')
const NTFY_URL = 'https://ntfy.sh'
const NTFY_TOPIC = /^tu-[a-z0-9]{20,40}$/
const NTFY_MAX = 50
// the Worker sends again every minute, so a slow batch must end before that
const NTFY_BUDGET_MS = 35_000
const NTFY_BODY_MAX = 64 * 1024
const APP_LINK = /^twitchunblock(-test)?:\/\//
const SITE_INSTALL = /^https:\/\/[a-z0-9.-]{1,100}(:[0-9]{1,5})?\/\?install=notifications$/
const okLink = (u) => typeof u === 'string' && (APP_LINK.test(u) || SITE_INSTALL.test(u))
const TWITCH_IMAGE = /^https:\/\/static-cdn\.jtvnw\.net\/\S{1,300}$/

const STATS_WORKER = (process.env.STATS_WORKER ?? 'https://unblock.emilioaguirre.dev').trim().replace(/\/+$/, '')
const workerKeys = new Map()
const usedTokens = new Map()

async function trustedKey(base, refresh) {
  const known = workerKeys.get(base)
  if (known && (!refresh || Date.now() - known.at < 60_000)) return known.key
  const r = await fetch(`${base}/api/push/key`, { signal: AbortSignal.timeout(10_000) })
  const { key } = await r.json()
  const fresh = {
    key: await webcrypto.subtle.importKey('raw', Buffer.from(key, 'base64url'), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']),
    at: Date.now(),
  }
  workerKeys.set(base, fresh)
  return fresh.key
}

async function signedByWorker(base, auth, body) {
  const m = /^Bearer ([\w-]+)\.([\w-]+)\.([\w-]+)$/.exec(auth || '')
  if (!m) return false
  const [, header, claims, sig] = m
  let alg, c
  try {
    alg = JSON.parse(Buffer.from(header, 'base64url')).alg
    c = JSON.parse(Buffer.from(claims, 'base64url'))
  } catch {
    return false
  }
  const now = Math.floor(Date.now() / 1000)
  // an ECDSA signature has two valid forms with the same r, so remember r
  const signed = `${header}.${claims}`
  const id = `${signed}.${Buffer.from(sig, 'base64url').subarray(0, 32).toString('base64url')}`
  if (alg !== 'ES256' || !(c?.exp > now && c.exp <= now + 600) || usedTokens.has(id)) return false
  if (c.sha !== createHash('sha256').update(body).digest('base64url')) return false
  // kept before any wait, or two requests at once could use the same token
  for (const [s, exp] of usedTokens) if (exp <= now) usedTokens.delete(s)
  usedTokens.set(id, c.exp)
  const verify = async (key) =>
    webcrypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, Buffer.from(sig, 'base64url'), Buffer.from(signed))
  let ok = false
  try {
    ok = (await verify(await trustedKey(base, false))) || (await verify(await trustedKey(base, true)))
  } finally {
    if (!ok) usedTokens.delete(id)
  }
  return ok
}

async function publishNtfy(messages) {
  const results = []
  const deadline = Date.now() + NTFY_BUDGET_MS
  for (const m of messages) {
    if (results.at(-1)?.status === 429) {
      results.push(results.at(-1))
      continue
    }
    if (Date.now() > deadline) {
      results.push({ status: 503, code: 0, relay: 'budget' })
      continue
    }
    if (!NTFY_TOPIC.test(String(m?.topic ?? ''))) {
      results.push({ status: 400, code: 0 })
      continue
    }
    const msg = {
      topic: m.topic,
      title: String(m.title ?? '').slice(0, 200),
      message: String(m.message ?? '').slice(0, 1000),
      priority: Math.min(5, Math.max(1, Math.round(Number(m.priority)) || 3)),
    }
    if (okLink(m.click)) msg.click = m.click.slice(0, 300)
    if (Array.isArray(m.tags)) msg.tags = m.tags.slice(0, 5).map((t) => String(t).slice(0, 40))
    if (typeof m.attach === 'string' && TWITCH_IMAGE.test(m.attach)) msg.attach = m.attach
    if (typeof m.icon === 'string' && TWITCH_IMAGE.test(m.icon)) msg.icon = m.icon
    if (Array.isArray(m.actions)) {
      const actions = m.actions
        .slice(0, 3)
        .filter((a) => a?.action === 'view' && okLink(a.url))
        .map((a) => ({
          action: 'view',
          label: String(a.label ?? '').slice(0, 40) || 'Open',
          url: a.url.slice(0, 300),
          clear: a.clear === true,
        }))
      if (actions.length) msg.actions = actions
    }
    try {
      const r = await fetch(NTFY_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(msg),
        signal: AbortSignal.timeout(15_000),
      })
      const text = await r.text().catch(() => '')
      let code = 0
      if (r.status === 429)
        try {
          code = Number(JSON.parse(text).code) || 0
        } catch {}
      results.push({ status: r.status, code })
    } catch {
      results.push({ status: 0, code: 0 })
    }
  }
  return results
}

async function readBody(req, max) {
  if (Number(req.headers['content-length']) > max) return null
  const chunks = []
  let size = 0
  for await (const c of req) {
    size += c.length
    if (size > max) return null
    chunks.push(c)
  }
  return Buffer.concat(chunks)
}

async function handleNtfy(req, res) {
  if (!NTFY_WORKER) {
    res.writeHead(404)
    return res.end()
  }
  if (req.method !== 'POST') {
    res.writeHead(405)
    return res.end()
  }
  const body = await readBody(req, NTFY_BODY_MAX)
  if (!body) {
    res.writeHead(413)
    return res.end()
  }
  if (!(await signedByWorker(NTFY_WORKER, req.headers.authorization, body))) {
    console.warn('ntfy : lot refusé (signature)')
    res.writeHead(403)
    return res.end('Bad signature')
  }
  let messages
  try {
    messages = JSON.parse(body).messages
  } catch {}
  if (!Array.isArray(messages) || !messages.length || messages.length > NTFY_MAX) {
    res.writeHead(400)
    return res.end()
  }
  const results = await publishNtfy(messages)
  const sent = results.filter((r) => r.status >= 200 && r.status < 300).length
  const other = results.filter((r) => r.status < 200 || r.status >= 300).map((r) => r.code || r.status)
  console.log(`ntfy : ${sent}/${results.length} publié(s)${other.length ? `, refus ${[...new Set(other)].join(' ')}` : ''}`)
  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify({ results }))
}

const BOOT = Date.now()
async function handleMinutes(req, res) {
  if (!STATS_WORKER) {
    res.writeHead(404)
    return res.end()
  }
  if (req.method !== 'POST') {
    res.writeHead(405)
    return res.end()
  }
  const body = await readBody(req, 1024)
  if (!body) {
    res.writeHead(413)
    return res.end()
  }
  if (!(await signedByWorker(STATS_WORKER, req.headers.authorization, body))) {
    res.writeHead(403)
    return res.end('Bad signature')
  }
  let asked = {}
  try {
    asked = JSON.parse(body) || {}
  } catch {}
  const from = /^\d{4}-\d\d-\d\dT\d\d$/.test(String(asked.from || '')) ? String(asked.from) : ''
  const before = proxyToken?.mode || 'off'
  if (asked.tm === 'off') proxyToken = null
  else if (TOKEN_MODES.has(asked.tm) && TOKEN_KEY.test(String(asked.tk || ''))) proxyToken = { key: asked.tk, mode: asked.tm }
  if ((proxyToken?.mode || 'off') !== before) console.log(`[relais] jeton du proxy : ${proxyToken?.mode || 'off'}`)
  if (Array.isArray(asked.ta)) {
    const next = [
      ...new Set(asked.ta.filter((x) => typeof x === 'string' && TALK_AGENT_RE.test(x.trim())).map((x) => x.trim().toLowerCase())),
    ].slice(0, TALK_AGENTS_MAX)
    if (next.join('\n') !== talkAgents.join('\n')) console.log(`[relais] message aux programmes extérieurs : ${next.length} nom(s)`)
    talkAgents = next
  }
  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify({ boot: BOOT, version: VERSION || null, hours: minutes.since(from), clients: clients.since(from) }))
}

function countProxy(req, url, { status, bytes, text, wait, token = null }) {
  let up = null
  try {
    up = new URL(url.searchParams.get('url'))
  } catch {}
  const ad = text ? adAtEnd(text) : null
  const host = up?.hostname || ''
  const usher = host.startsWith('usher.')
  const live = ad !== null || (!text && host.endsWith('.hls.ttvnw.net'))
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '')
    .split(',')[0]
    .trim()
  const ua = String(req.headers['user-agent'] || ''),
    origin = String(req.headers.origin || '')
  const path = up?.pathname || ''
  const kind = !host
    ? 'other'
    : usher
      ? 'usher'
      : url.searchParams.get('isVod') === 'true'
        ? 'vod'
        : ad !== null || /\.m3u8$/i.test(path) || /(^|\.)playlist\.ttvnw\.net$/.test(host)
          ? 'live'
          : host.endsWith('.hls.ttvnw.net')
            ? 'seg'
            : 'other'
  const subject =
    kind === 'live'
      ? liveShare?.loginOf(up.href) || `p:${host}${path}`
      : kind === 'usher'
        ? `u:${path}`
        : kind === 'vod'
          ? `v:${path.split('/').filter(Boolean)[0] || ''}`
          : null
  const { outside } = clients.see({ ip, ua, origin, token, tu: url.searchParams.get('tu') || '', kind, subject, status })
  minutes.hit({
    ip,
    ua,
    origin,
    status,
    bytes,
    wait: ad === null ? null : wait,
    live,
    ad: ad === true,
    vod: !live && !usher && status < 400 && Boolean(host),
    chan: live && liveShare ? liveShare.loginOf(up.href) : null,
    token,
    outside,
  })
}

// checked while connecting, so no DNS change or redirect reaches an internal address
const INTERNAL = new net.BlockList()
for (const [a, p] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3],
]) {
  INTERNAL.addSubnet(a, p, 'ipv4')
  const [w, x, y, z] = a.split('.').map(Number)
  INTERNAL.addSubnet(`64:ff9b::${((w << 8) | x).toString(16)}:${((y << 8) | z).toString(16)}`, 96 + p, 'ipv6')
}
for (const [a, p] of [
  ['::', 96],
  ['64:ff9b:1::', 48],
  ['2001::', 32],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
]) {
  INTERNAL.addSubnet(a, p, 'ipv6')
}

function internalAddress(ip) {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)
  try {
    return mapped ? INTERNAL.check(mapped[1], 'ipv4') : INTERNAL.check(ip, net.isIPv6(ip) ? 'ipv6' : 'ipv4')
  } catch {
    return true
  }
}

function publicLookup(hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true }, (err, list) => {
    if (err) return callback(err)
    const bad = list.find((a) => internalAddress(a.address))
    if (bad || !list.length) {
      return callback(
        Object.assign(new Error(`${hostname} : adresse interne refusée (${bad?.address ?? 'aucune'})`), { code: 'EINTERNAL' }),
      )
    }
    if (options.all) callback(null, list)
    else callback(null, list[0].address, list[0].family)
  })
}

const upstreamAgent = new https.Agent({ keepAlive: true, timeout: 4_000, lookup: publicLookup })

function toResponse(res) {
  const headers = new Headers()
  for (let i = 0; i < res.rawHeaders.length; i += 2) {
    try {
      headers.append(res.rawHeaders[i], res.rawHeaders[i + 1])
    } catch {}
  }
  const enc = String(res.headers['content-encoding'] || '')
    .trim()
    .toLowerCase()
  const unzip =
    enc === 'gzip' || enc === 'x-gzip'
      ? zlib.createGunzip()
      : enc === 'deflate'
        ? zlib.createInflate()
        : enc === 'br'
          ? zlib.createBrotliDecompress()
          : null
  let body = res
  if (unzip) {
    body = pipe(res, unzip, () => {})
    headers.delete('content-encoding')
    headers.delete('content-length')
  }
  if ([204, 205, 304].includes(res.statusCode)) {
    res.resume()
    return new Response(null, { status: res.statusCode, headers })
  }
  return new Response(Readable.toWeb(body, { strategy: new ByteLengthQueuingStrategy({ highWaterMark: 64 * 1024 }) }), {
    status: res.statusCode,
    headers,
  })
}

function proxyFetch(input, init = {}, way = TWO_WAYS ? IPV4 : ANY) {
  const url = new URL(String(input))
  if (url.protocol !== 'https:') return Promise.reject(new TypeError('https seulement'))
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (net.isIP(host) && internalAddress(host))
    return Promise.reject(Object.assign(new Error(`${host} : adresse interne refusée`), { code: 'EINTERNAL' }))
  const headers = {}
  new Headers(init.headers).forEach((v, k) => {
    headers[k] = v
  })
  // not for byte ranges, a compressed part can't be read alone
  if (!headers.range) headers['accept-encoding'] ??= 'gzip, br'
  const attempt = (retry) =>
    new Promise((resolve, reject) => {
      let answered = false
      const req = https.request(
        url,
        { method: init.method || 'GET', headers, agent: upstreamAgent, family: way.family, timeout: way.timeout },
        (res) => {
          answered = true
          try {
            resolve(toResponse(res))
          } catch (e) {
            res.destroy()
            reject(e)
          }
        },
      )
      req.on('timeout', () => req.destroy(Object.assign(new Error(`amont muet depuis ${way.timeout / 1000} s`), { code: 'ETIMEDOUT' })))
      req.on('error', (e) => {
        if (!answered && retry && req.reusedSocket && (e.code === 'ECONNRESET' || e.code === 'EPIPE')) resolve(attempt(false))
        else reject(e)
      })
      req.end()
    })
  return attempt(true)
}

const SKIP = new Set(['connection', 'keep-alive', 'transfer-encoding', 'content-encoding', 'upgrade'])

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', requestBase(req))
    if (url.pathname === '/health') {
      res.writeHead(200, { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      return res.end(
        JSON.stringify({
          ok: true,
          relay: 'ok',
          version: VERSION || null,
          branch: BRANCH || null,
          uptime: Math.round(process.uptime()),
          ...(liveShare ? { live: liveShare.stats() } : {}),
        }),
      )
    }
    if (url.pathname === '/ntfy') return await handleNtfy(req, res)
    if (url.pathname === '/minutes') return await handleMinutes(req, res)
    if (url.pathname === '/api/get-live' && LIVE_SOURCE) return await handleLiveSource(req, res, url)
    if (url.pathname === '/ping' && LIVE_SOURCE) {
      res.writeHead(200, { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      return res.end('{"status":"online"}')
    }
    if (url.pathname.startsWith('/playlist/') && LIVE_SOURCE) return await handleMasterPlaylist(req, res, url)
    if (PLAYLISTS_ONLY && !(url.pathname === '/api/proxy' && isLivePlaylist(url))) {
      res.writeHead(403)
      return res.end('Live playlists only')
    }
    if (url.pathname === '/api/get-m3u8') return await handleVodLinks(req, res, url)
    if (url.pathname === '/api/vod-master') return await handleVodMaster(req, res, url)
    if (url.pathname === '/api/token') return await handleToken(req, res, url)
    if (url.pathname !== '/api/proxy') {
      res.writeHead(404, CORS)
      return res.end()
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, CORS)
      return res.end()
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, CORS)
      return res.end()
    }
    // no CORS header, so the site sees a network error and goes back to the Worker
    if (!originOk(req.headers.origin, req.headers['user-agent'])) {
      res.writeHead(403)
      return res.end('Origin not allowed')
    }

    const headers = new Headers()
    if (req.headers.range) headers.set('Range', req.headers.range)
    const talkIp = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '')
      .split(',')[0]
      .trim()
    if (talkFor({ ip: talkIp, ua: req.headers['user-agent'], origin: req.headers.origin, tu: url.searchParams.get('tu') || '' }))
      headers.set('x-tu-talk', '1')
    const asked = performance.now()
    const r = await worker.fetch(new Request(url, { headers }), proxyEnv(), { waitUntil() {}, passThroughOnException() {} })
    const wait = performance.now() - asked

    const token = TOKEN_STATUSES.has(r.headers.get('x-tu-token')) ? r.headers.get('x-tu-token') : null
    const shown = /(?:^|,)\s*x-tu-token\s*(?:,|$)/i.test(r.headers.get('access-control-expose-headers') || '')
    const playlist = /mpegurl/i.test(r.headers.get('content-type') || '')
    const stale = r.headers.has('content-encoding') || playlist
    const out = {}
    r.headers.forEach((v, k) => {
      if (SKIP.has(k) || (k === 'content-length' && stale) || (k === 'x-tu-token' && !shown)) return
      out[k] = v
    })
    res.writeHead(r.status, out)
    if (!r.body || req.method === 'HEAD') {
      await r.body?.cancel().catch(() => {})
      countProxy(req, url, { status: r.status, bytes: 0, wait, token })
      return res.end()
    }
    if (playlist) {
      const text = await r.text()
      countProxy(req, url, { status: r.status, bytes: Buffer.byteLength(text), text, wait, token })
      return res.end(text)
    }
    const before = res.socket?.bytesWritten || 0
    const socket = res.socket
    try {
      await pipeline(Readable.fromWeb(r.body), res)
    } finally {
      countProxy(req, url, { status: r.status, bytes: Math.max(0, (socket?.bytesWritten || 0) - before), wait, token })
    }
  } catch (e) {
    if (!res.headersSent) {
      console.warn(
        `${(req.url || '/').split('?')[0]} : 502, ${e?.cause?.code || e?.code || e?.name || 'erreur'} ${e?.cause?.message || e?.message || ''}`.trim(),
      )
      if ((req.url || '').startsWith('/api/proxy')) minutes.hit({ status: 502 })
      res.writeHead(502, CORS)
      res.end()
    } else res.destroy()
  }
})

server.keepAliveTimeout = 65_000
setInterval(minutes.tick, 5_000).unref()
server.listen(PORT, () => {
  console.log(
    `Relais vidéo sur le port ${PORT}${PUBLIC_ORIGIN ? ` — ${PUBLIC_ORIGIN}` : ''}` +
      (ALLOWED.length ? ` — ${ALLOWED.length} origine(s) autorisée(s)` : ' — toutes origines') +
      (NTFY_WORKER ? ` — ntfy pour ${NTFY_WORKER}` : '') +
      (TWO_WAYS ? ' — directs répartis entre IPv4 et IPv6' : '') +
      (VERSION ? ` — image ${VERSION.slice(0, 7)}${BRANCH ? ` (${BRANCH})` : ''}` : ''),
  )
})

process.on('unhandledRejection', (e) => {
  console.error(`[relais] promesse rejetée non attrapée : ${e?.stack || e}`)
})

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    server.close(() => process.exit(0))
  })
}
