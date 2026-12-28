// node tools/backup-workers-check.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'

const OWN = 'https://unblock.emilioaguirre.dev'
const BACKUP = 'https://backup.example.workers.dev'
const RELAY = 'https://bg.twitchunblock.tech'
const TOKEN = 'my8wu47j.rpSGLjmS.lHsEcwqYNKjOCUVlJF4wrg'
const usher = 'https://usher.ttvnw.net/api/channel/hls/megga.m3u8?token=public'

const storage = new Map()
globalThis.localStorage = {
  getItem: (k) => storage.get(k) ?? null,
  setItem: (k, v) => storage.set(k, String(v)),
  removeItem: (k) => storage.delete(k),
  key: (i) => [...storage.keys()][i] ?? null,
  get length() {
    return storage.size
  },
}
globalThis.window = {
  TU_CONFIG: { backupApiUrls: [BACKUP], relayUrl: 'https://relay.example.com' },
  addEventListener() {},
  removeEventListener() {},
  dispatchEvent: () => true,
}

const calls = []
let isOwnUp = true
globalThis.fetch = async (input) => {
  const url = new URL(String(input))
  calls.push(url)
  // over quota, Cloudflare's page has no cors header
  if (url.origin === RELAY || (url.origin === OWN && !isOwnUp)) throw new TypeError('Failed to fetch')
  const links = { Auto: `${url.origin}/api/proxy?url=${encodeURIComponent(usher)}&isVod=false` }
  return Response.json({ links, variants: {}, source: 'twitch', tu: TOKEN, tuExp: Date.now() + 3600_000 })
}
// the relay is probed every 30 s, which would keep this process open
const later = globalThis.setTimeout
globalThis.setTimeout = (...args) => {
  const timer = later(...args)
  timer.unref()
  return timer
}
const api = await import('../public/assets/js/api.js')
api.markWorkerDown(api.RELAY_BASE)
const workersAsked = () =>
  calls
    .splice(0)
    .filter((u) => u.origin !== RELAY && u.pathname === '/api/get-live')
    .map((u) => u.origin)
const originOf = (live) => new URL(live.links.Auto).origin

test('should leave the backup alone while our Worker answers', async () => {
  assert.equal(originOf(await api.getLive('megga')), OWN)
  assert.deepEqual(workersAsked(), [OWN])
})

test('should play from the backup once our Worker is over quota, then stop asking ours', async () => {
  isOwnUp = false
  assert.equal(originOf(await api.getLive('megga')), BACKUP)
  assert.deepEqual(workersAsked(), [OWN, BACKUP])
  assert.equal(originOf(await api.getLive('megga')), BACKUP)
  assert.deepEqual(workersAsked(), [BACKUP])
})

test('should move a playing stream to the backup without our token', () => {
  const ours = api.withProxyToken(`${OWN}/api/proxy?url=${encodeURIComponent(usher)}`)
  assert.equal(api.hasOtherWorker(OWN), true)
  const moved = new URL(api.linksAvoiding({ Auto: ours }, OWN).Auto)
  assert.equal(moved.origin, BACKUP)
  assert.equal(moved.searchParams.get('url'), usher)
})

test('should keep accounts, points and private sources on our Workers', async () => {
  assert.equal(api.accountBase(), OWN)
  assert.equal(api.linksAvoiding({ Auto: `${OWN}/api/proxy?url=x` }, OWN, { own: true }), null)
  assert.ok(!api.WORKER_BASES.includes(BACKUP))
  await assert.rejects(api.workerJson('/api/get-live?name=megga&custom=private', { own: true }))
  assert.deepEqual(workersAsked(), [OWN])
})

test('should keep an account stream off the backup when the relay falls', () => {
  const links = { Auto: `https://relay.example.com/api/proxy?url=${encodeURIComponent(usher)}` }
  api.markWorkerDown(OWN)
  assert.equal(originOf({ links: api.withoutRelay(links) }), BACKUP)
  assert.equal(originOf({ links: api.withoutRelay(links, { own: true }) }), OWN)
})
