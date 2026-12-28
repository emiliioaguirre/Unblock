// the only reachable server: wrangler dev has local tools that must stay private

import http from 'node:http'
import net from 'node:net'
import { spawn } from 'node:child_process'
import { pipeline } from 'node:stream'

const PORT = Number(process.env.PORT) || 8787
const INNER_PORT = Number(process.env.INNER_PORT) || 8786
const TRUST_PROXY = /^(1|true|yes|on)$/i.test(String(process.env.TRUST_PROXY || '').trim())

const HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-connection',
  'transfer-encoding',
  'te',
  'trailer',
  'upgrade',
  'proxy-authorization',
  'proxy-authenticate',
  'expect',
])

// decoded several times, so no odd spelling of a path gets through
function plainPath(pathname) {
  let p = pathname
  for (let i = 0; i < 3; i++) {
    let d
    try {
      d = decodeURIComponent(p)
    } catch {
      break
    }
    if (d === p) break
    p = d
  }
  return p.replace(/[\\/]+/g, '/').toLowerCase()
}

function internalPath(pathname) {
  const p = plainPath(pathname)
  return p.startsWith('/cdn-cgi') || p.startsWith('/__')
}

const proxyPath = (pathname) => plainPath(pathname).replace(/\/+$/, '') === '/api/proxy'

// other sites get a 403, so nobody uses this instance as a free relay
const OFFICIAL_ORIGINS = ['https://unblock.emilioaguirre.dev']
const ORIGINS_SETTING = String(process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)
const ANY_ORIGIN = ORIGINS_SETTING.includes('*')
const OWN_ORIGIN = (() => {
  try {
    return new URL(process.env.PUBLIC_URL).origin
  } catch {
    return ''
  }
})()
const ALLOWED = [...(ORIGINS_SETTING.length ? ORIGINS_SETTING : OFFICIAL_ORIGINS), OWN_ORIGIN]
  .map((s) => s.replace(/\/+$/, ''))
  .filter(Boolean)
  .map((p) => new RegExp(`^${p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[a-z0-9-]*')}$`, 'i'))

function sameHost(req) {
  try {
    return new URL(req.headers.origin).host === String(req.headers.host || '').toLowerCase()
  } catch {
    return false
  }
}

function originOk(req) {
  const origin = req.headers.origin
  if (!origin || ANY_ORIGIN) return true
  if (sameHost(req)) return true
  return ALLOWED.some((re) => re.test(origin))
}

// an address sent by the client is never trusted: it would dodge the limits
function clientIp(req) {
  let ip = req.socket.remoteAddress || ''
  if (TRUST_PROXY) {
    const hops = String(req.headers['x-forwarded-for'] || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    const last = (hops.at(-1) || '').replace(/^\[(.*)\]$/, '$1')
    if (net.isIP(last)) ip = last
  }
  return ip.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, '')
}

// MF-* headers would let a client rewrite the address wrangler sees
function forwardHeaders(req) {
  const named = String(req.headers.connection || '')
    .toLowerCase()
    .split(',')
    .map((s) => s.trim())
  const out = {}
  for (const [k, v] of Object.entries(req.headers)) {
    if (HOP.has(k) || named.includes(k) || k.startsWith('mf-') || k === 'cf-connecting-ip' || k === 'x-tu-same-origin') continue
    out[k] = v
  }
  const ip = clientIp(req)
  if (ip) out['cf-connecting-ip'] = ip
  if (sameHost(req)) out['x-tu-same-origin'] = '1'
  return out
}

const LOCAL_NET = new net.BlockList()
for (const [a, p] of [
  ['10.0.0.0', 8],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['100.64.0.0', 10],
  ['169.254.0.0', 16],
]) {
  LOCAL_NET.addSubnet(a, p, 'ipv4')
}
LOCAL_NET.addSubnet('fc00::', 7, 'ipv6')
LOCAL_NET.addSubnet('fe80::', 10, 'ipv6')
const LOOPBACK = new net.BlockList()
LOOPBACK.addSubnet('127.0.0.0', 8, 'ipv4')
LOOPBACK.addAddress('::1', 'ipv6')
const blankTraffic = () => ({ n: 0, video: 0, refused: 0, local: { ips: new Set(), bytes: 0 }, internet: { ips: new Set(), bytes: 0 } })
let traffic = blankTraffic()

function noteTraffic(req, res, video) {
  const ip = clientIp(req)
  const family = net.isIP(ip) === 6 ? 'ipv6' : net.isIP(ip) === 4 ? 'ipv4' : null
  if (!family || LOOPBACK.check(ip, family)) return
  const side = LOCAL_NET.check(ip, family) ? 'local' : 'internet'
  const socket = req.socket
  const start = socket.bytesWritten
  res.once('close', () => {
    const t = traffic
    t.n++
    if (video) t.video++
    t[side].bytes += Math.max(0, socket.bytesWritten - start)
    if (t[side].ips.size < 10_000) t[side].ips.add(ip)
  })
}

setInterval(() => {
  const t = traffic
  traffic = blankTraffic()
  if (!t.n) return
  const mb = (b) => `${(b / 1048576).toFixed(b < 10 * 1048576 ? 1 : 0).replace('.', ',')} Mo`
  const side = (name, s) => `${name} ${s.ips.size} adresse(s), ${mb(s.bytes)}`
  console.log(
    `[trafic] dernière heure : ${t.n} requête(s) dont ${t.video} vidéo (/api/proxy), ${mb(t.local.bytes + t.internet.bytes)} envoyés` +
      ` — ${side('réseau local', t.local)} ; ${side('Internet', t.internet)}` +
      (t.refused ? ` ; ${t.refused} refusée(s) : origine non admise (ALLOWED_ORIGINS)` : ''),
  )
}, 3600_000).unref()

const server = http.createServer((req, res) => {
  // //cdn-cgi/… is a path here, not a host
  const target = req.url || '/'
  let url
  try {
    url = new URL(target.startsWith('/') ? `http://front.invalid${target}` : target)
  } catch {
    res.writeHead(400)
    return res.end()
  }
  const video = proxyPath(url.pathname)
  noteTraffic(req, res, video)
  if (internalPath(url.pathname)) {
    res.writeHead(404, { 'Content-Type': 'text/plain' })
    return res.end('Not Found')
  }
  if (video && !originOk(req)) {
    traffic.refused++
    res.writeHead(403, { 'Content-Type': 'text/plain' })
    return res.end('Origin not allowed')
  }
  const up = http.request(
    {
      host: '127.0.0.1',
      port: INNER_PORT,
      method: req.method,
      path: url.pathname + url.search,
      headers: forwardHeaders(req),
      // one connection each: workerd may close an idle one at the same moment
      agent: false,
    },
    (upRes) => {
      const headers = []
      for (let i = 0; i < upRes.rawHeaders.length; i += 2) {
        if (!HOP.has(upRes.rawHeaders[i].toLowerCase())) headers.push(upRes.rawHeaders[i], upRes.rawHeaders[i + 1])
      }
      res.writeHead(upRes.statusCode, upRes.statusMessage || undefined, headers)
      pipeline(upRes, res, () => {})
    },
  )
  up.on('error', (e) => {
    if (res.headersSent) return res.destroy()
    if (e.code === 'ECONNREFUSED') {
      res.writeHead(503, { 'Retry-After': '2', 'Content-Type': 'text/plain' })
      return res.end('Starting, try again in a few seconds')
    }
    console.warn(`${url.pathname} : 502, ${e.code || e.message}`)
    res.writeHead(502, { 'Content-Type': 'text/plain' })
    res.end()
  })
  pipeline(req, up, () => {})
})
server.keepAliveTimeout = 65_000

// no cron triggers outside Cloudflare: /api/cron runs every minute instead
const CRON_SECRET = String(process.env.CRON_SECRET || '')

function cronRun() {
  return new Promise((done) => {
    const r = http.request(
      {
        host: '127.0.0.1',
        port: INNER_PORT,
        method: 'POST',
        path: '/api/cron',
        agent: false,
        timeout: 300_000,
        headers: { Authorization: `Bearer ${CRON_SECRET}`, 'Content-Length': 0 },
      },
      (up) => {
        up.on('end', done).on('close', done).on('error', done)
        up.resume()
      },
    )
    r.on('timeout', () => r.destroy())
    r.on('error', done)
    r.end()
  })
}

function cronLoop(first = false) {
  let wait = 60_000 - (Date.now() % 60_000) + 1_000
  if (first && wait < 30_000) wait += 60_000
  setTimeout(() => cronRun().then(() => cronLoop()), wait)
}
// without the secret, the Worker has no such route
if (CRON_SECRET.length >= 16) cronLoop(true)

const [cmd, ...args] = process.argv.slice(2)
if (!cmd) {
  console.error('Usage : node front.mjs <commande> [arguments…]')
  process.exit(2)
}
const child = spawn(cmd, args, { stdio: 'inherit' })
child.on('error', (e) => {
  console.error(`${cmd} : ${e.message}`)
  process.exit(1)
})
child.on('exit', (code, signal) => {
  server.close()
  process.exit(code ?? (signal ? 1 : 0))
})
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, () => child.kill(sig))

server.on('error', (e) => {
  console.error(`Port ${PORT} : ${e.message}`)
  child.kill('SIGTERM')
  process.exitCode = 1
})
server.listen(PORT, '0.0.0.0')
