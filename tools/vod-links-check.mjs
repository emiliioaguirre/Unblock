// node tools/vod-links-check.mjs
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'

const ROOT = new URL('../', import.meta.url)
const read = (path) => readFileSync(new URL(path, ROOT), 'utf8')

const RELAY = 'https://relais.mxfia19.duckdns.org'
const SOFIA = 'https://bg.twitchunblock.tech'
const WORKER = 'https://unblock.emilioaguirre.dev'
const FALLBACK = 'https://backup.example.workers.dev'
const VOD_PLAYLIST = 'https://d1m7jfoe9zdc1j.cloudfront.net/abc_chaine_123_456/1080p60/index-dvr.m3u8'
const proxied = (base) => `${base}/api/proxy?url=${encodeURIComponent(VOD_PLAYLIST)}&isVod=true`
const originsOf = (links) => [...new Set(Object.values(links).map((u) => new URL(u).origin))]

const storage = new Map()
globalThis.localStorage = {
  getItem: (k) => (storage.has(k) ? storage.get(k) : null),
  setItem: (k, v) => {
    storage.set(k, String(v))
  },
  removeItem: (k) => {
    storage.delete(k)
  },
  key: (i) => [...storage.keys()][i] ?? null,
  get length() {
    return storage.size
  },
}
globalThis.window = {
  TU_CONFIG: { fallbackApiUrls: [FALLBACK], relayUrl: RELAY },
  addEventListener() {},
  removeEventListener() {},
  dispatchEvent() {
    return true
  },
}
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

// Cloudflare's 1027 page has no CORS header: a browser only sees a network failure
let behave = {}
let calls = []
const workersDown = (how = 'network') => {
  behave[WORKER] = how
  behave[FALLBACK] = how
}
const asked = (base) => calls.includes(`${base}/api/get-m3u8`)
globalThis.fetch = async (input) => {
  const url = new URL(String(input))
  calls.push(`${url.origin}${url.pathname}`)
  if (url.pathname === '/health' || url.pathname === '/') return json({ relay: 'ok' })
  const how = behave[url.origin] ?? 'ok'
  if (how === 'network') throw new TypeError('Failed to fetch')
  if (how === '429') return new Response('error code: 1027', { status: 429 })
  if (how === '404') return json({ error: 'VOD introuvable' }, 404)
  if (how === 'bare404') return new Response(null, { status: 404 })
  if (how === '500') return new Response('oups', { status: 500 })
  if (url.pathname === '/api/get-m3u8') return json({ links: { '1080p60': proxied(url.origin), Auto: proxied(url.origin) }, variants: {} })
  return json({ error: 'inattendu' }, 500)
}
const api = await import('../public/assets/js/api.js')

beforeEach(() => {
  behave = {}
  calls = []
})

// the order matters: api.js keeps the state of the relays

test('Workers joignables : liens par le relais principal, route du relais jamais demandée', async () => {
  const data = await api.getVodLinks('123')
  assert.deepEqual(originsOf(data.links), [RELAY])
  assert.ok(asked(FALLBACK), 'le secours d’abord')
  assert.ok(!asked(RELAY) && !asked(SOFIA))
})

test('les deux Workers à court (échec réseau) : liens demandés au relais principal', async () => {
  workersDown()
  const data = await api.getVodLinks('123')
  assert.deepEqual(originsOf(data.links), [RELAY])
  assert.ok(asked(WORKER) && asked(FALLBACK), 'les Workers essayés avant')
  assert.ok(asked(RELAY))
  assert.ok(!asked(SOFIA), 'Sofia pas dérangé')
  assert.ok(calls.indexOf(`${RELAY}/api/get-m3u8`) > calls.indexOf(`${WORKER}/api/get-m3u8`))
})

test('réponse 429 des Workers (quota) : pareil', async () => {
  workersDown('429')
  const data = await api.getVodLinks('123')
  assert.deepEqual(originsOf(data.links), [RELAY])
})

test('VOD introuvable chez un Worker (404) : erreur 404, aucun relais', async () => {
  behave[FALLBACK] = '404'
  await assert.rejects(api.getVodLinks('123'), (e) => e.status === 404)
  assert.ok(!asked(RELAY) && !asked(SOFIA))
})

test('relais principal en panne (500) : celui de Sofia', async () => {
  workersDown()
  behave[RELAY] = '500'
  const data = await api.getVodLinks('123')
  assert.deepEqual(originsOf(data.links), [SOFIA])
})

test('relais principal injoignable : celui de Sofia', async () => {
  workersDown()
  behave[RELAY] = 'network'
  const data = await api.getVodLinks('123')
  assert.deepEqual(originsOf(data.links), [SOFIA])
})

test('avoid = relais principal (il vient de lâcher) : Sofia sans le redemander', async () => {
  workersDown()
  const data = await api.getVodLinks('123', { avoid: RELAY })
  assert.deepEqual(originsOf(data.links), [SOFIA])
  assert.ok(!asked(RELAY))
})

test('VOD introuvable chez le relais (404) : erreur 404, Sofia pas demandé', async () => {
  workersDown()
  behave[RELAY] = '404'
  await assert.rejects(api.getVodLinks('123'), (e) => e.status === 404)
  assert.ok(!asked(SOFIA))
})

test('relais pas encore à jour (404 nu, route inconnue) : pas « VOD introuvable », Sofia ensuite', async () => {
  workersDown()
  behave[RELAY] = 'bare404'
  const data = await api.getVodLinks('123')
  assert.deepEqual(originsOf(data.links), [SOFIA])
})

test('aucun relais à jour : l’erreur de réseau, pas « VOD introuvable »', async () => {
  workersDown()
  behave[RELAY] = 'bare404'
  behave[SOFIA] = 'bare404'
  await assert.rejects(api.getVodLinks('123'), (e) => !e.status)
})

test('tout en panne : l’erreur « Worker injoignable », sans statut (problème de réseau)', async () => {
  workersDown()
  behave[RELAY] = '500'
  behave[SOFIA] = 'network'
  await assert.rejects(api.getVodLinks('123'), (e) => !e.status && /Worker injoignable/.test(e.message))
})

test('relais lent : plus de bascule, le relais principal reste le premier (19/11)', async () => {
  localStorage.setItem('tu_relay_slow', String(Date.now() + 30 * 60_000))
  assert.equal(api.markRelaySlow, undefined)
  workersDown()
  const data = await api.getVodLinks('123')
  assert.deepEqual(originsOf(data.links), [RELAY])
  assert.ok(!asked(SOFIA), 'Sofia n’est pas demandé quand le relais principal répond')
})

test('relay.mjs : /api/get-m3u8 branché, seul `id` lu, toujours par le proxy, origine vérifiée', () => {
  const src = read('docker/relay.mjs')
  assert.match(src, /if \(url\.pathname === '\/api\/get-m3u8'\) return await handleVodLinks\(req, res, url\)/)
  const fn = /async function handleVodLinks\(req, res, url\) \{[\s\S]*?\r?\n\}\r?\n/.exec(src)?.[0]
  assert.ok(fn, 'handleVodLinks')
  assert.match(fn, /if \(!originOk\(req\.headers\.origin, req\.headers\['user-agent'\]\)\) \{\s+res\.writeHead\(403\)/)
  assert.deepEqual(
    [...fn.matchAll(/url\.searchParams\.get\('([^']+)'\)/g)].map((m) => m[1]),
    ['id'],
  )
  assert.match(fn, /ask\.searchParams\.set\('proxy', 'true'\)/)
  assert.match(fn, /worker\.fetch\(\s*new Request\(ask\)/)
})

test('site et app TV : les liens des VODs ne se demandent que par getVodLinks', () => {
  const files = [
    ...readdirSync(new URL('public/assets/js/', ROOT))
      .filter((f) => f.endsWith('.js'))
      .map((f) => `public/assets/js/${f}`),
    ...readdirSync(new URL('webos/src/', ROOT), { recursive: true })
      .filter((f) => String(f).endsWith('.js'))
      .map((f) => `webos/src/${String(f).replace(/\\/g, '/')}`),
  ]
  const users = files.filter((f) => read(f).includes('/api/get-m3u8'))
  assert.deepEqual(users, ['public/assets/js/api.js'])
  for (const f of ['public/assets/js/multi.js', 'webos/src/watch.js']) {
    assert.match(read(f), /api\.getVodLinks\(/, f)
  }
})

test('SITE_VERSION 2026.11.18c ou après, nouveautés en tête', async () => {
  const version = /export const SITE_VERSION = '([^']+)'/.exec(read('public/assets/js/usage.js'))?.[1]
  assert.ok(version >= '2026.11.18c', `SITE_VERSION ${version}`)
  const { CHANGELOG } = await import('../public/assets/js/changelog.js')
  assert.equal(CHANGELOG[0].version, version)
  const entry = CHANGELOG.filter((e) => e.version === '2026.11.18c')
  assert.equal(entry.length, 1)
  for (const l of ['fr', 'en', 'es', 'ru']) assert.ok(entry[0].items[l]?.[0]?.length > 50, l)
})
