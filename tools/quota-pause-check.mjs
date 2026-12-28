import { test } from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')
const WORKER = 'https://test2.example.workers.dev'
const DAY = 86400000
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const warn = process.emitWarning
process.emitWarning = (w, ...rest) => (String(w).includes('SQLite') ? undefined : warn.call(process, w, ...rest))
const { DatabaseSync } = await import('node:sqlite')

const tmp = mkdtempSync(join(tmpdir(), 'tu-quota-'))
process.on('exit', () => {
  try {
    rmSync(tmp, { recursive: true, force: true })
  } catch {}
})
const workerFile = join(tmp, 'worker.mjs')
copyFileSync(join(ROOT, 'worker.js'), workerFile)
let imports = 0
const freshWorker = async () => (await import(`${pathToFileURL(workerFile).href}?n=${++imports}`)).default

function fakeD1() {
  const db = new DatabaseSync(':memory:')
  const plain = (args) => args.map((v) => (typeof v === 'boolean' ? Number(v) : v === undefined ? null : v))
  function exec(sql, args) {
    const st = db.prepare(sql)
    if (/\bRETURNING\b/i.test(sql) || /^\s*(SELECT|WITH|PRAGMA)\b/i.test(sql)) {
      const results = st.all(...args).map((r) => ({ ...r }))
      const changes = /^\s*(SELECT|WITH|PRAGMA)\b/i.test(sql) ? 0 : Number(db.prepare('SELECT changes() AS c').get().c)
      return { success: true, results, meta: { changes } }
    }
    const r = st.run(...args)
    return { success: true, results: [], meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }
  }
  const statement = (sql, args = []) => ({
    sql,
    args,
    bind: (...a) => statement(sql, plain(a)),
    first: async (col) => {
      const row = exec(sql, args).results[0] ?? null
      return col ? (row ? row[col] : null) : row
    },
    all: async () => exec(sql, args),
    run: async () => exec(sql, args),
  })
  return {
    prepare: (sql) => statement(sql),
    batch: async (list) => {
      db.exec('BEGIN')
      try {
        const out = list.map((s) => exec(s.sql, s.args))
        db.exec('COMMIT')
        return out
      } catch (e) {
        db.exec('ROLLBACK')
        throw e
      }
    },
  }
}

const ctx = { waitUntil() {}, passThroughOnException() {} }
const newEnv = () => ({ DB: fakeD1() })
function hit(worker, env, method, path, { body, headers = {} } = {}) {
  const init = { method, headers: { 'CF-Connecting-IP': '198.51.100.7', ...headers } }
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json'
    init.body = typeof body === 'string' ? body : JSON.stringify(body)
  }
  return worker.fetch(new Request(`${WORKER}${path}`, init), env, ctx)
}

test('Worker : contrôles CORS gardés par le navigateur, Retry-After lisible', async () => {
  const worker = await freshWorker()
  const r = await worker.fetch(new Request(`${WORKER}/api/ping`, { method: 'OPTIONS' }), newEnv(), ctx)
  assert.equal(r.headers.get('Access-Control-Max-Age'), '86400')
  assert.equal(r.headers.get('Access-Control-Allow-Origin'), '*')
  assert.match(r.headers.get('Access-Control-Expose-Headers'), /Retry-After/)
})

test('Worker : annonce et sondage en un GET simple (/api/notices), jeton du ping lu dans le corps', async () => {
  const worker = await freshWorker()
  const env = newEnv()
  const r = await hit(worker, env, 'GET', '/api/notices?p=web&device=00000000-0000-4000-8000-000000000000')
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('Access-Control-Allow-Origin'), '*')
  assert.equal(r.headers.get('Cache-Control'), 'no-store')
  assert.deepEqual(await r.json(), { announcement: null, poll: { poll: null, mine: null, results: null } })
  assert.equal((await hit(worker, env, 'POST', '/api/notices', { body: {} })).status, 405)
  const asked = []
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    asked.push([String(url), init?.headers?.Authorization])
    return json({ user_id: '42', login: 'essai', client_id: 'c' })
  }
  try {
    const p = await worker.fetch(
      new Request(`${WORKER}/api/ping`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=UTF-8', 'CF-Connecting-IP': '198.51.100.9' },
        body: JSON.stringify({ id: '11111111-1111-4111-8111-111111111111', platform: 'ios', version: '1', auth: 'jeton-essai' }),
      }),
      env,
      ctx,
    )
    assert.equal(p.status, 200)
    assert.ok(
      asked.some(([u, a]) => u.includes('/oauth2/validate') && a === 'OAuth jeton-essai'),
      'jeton du corps vérifié',
    )
  } finally {
    globalThis.fetch = realFetch
  }
})

test('Site : l’avis du Worker met les envois automatiques en pause jusqu’à minuit UTC', async () => {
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
  globalThis.window ??= {
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {
      return true
    },
  }
  globalThis.location ??= { reload() {}, origin: 'https://twitchunblock-web.pages.dev' }
  const realFetch = globalThis.fetch
  globalThis.fetch = async () => json({})
  try {
    const api = await import('../public/assets/js/api.js')
    assert.equal(api.quotaPaused(), false)
    api.noteQuotaHint(new Response('{}', { headers: { 'X-TU-Quota': 'playback', 'Retry-After': '3600' } }))
    assert.equal(api.quotaPaused(), false, 'seul « reserve » met en pause')
    api.noteQuotaHint(new Response('{}'))
    assert.equal(api.quotaPaused(), false)
    api.noteQuotaHint(new Response('{}', { headers: { 'X-TU-Quota': 'reserve', 'Retry-After': '7200' } }))
    assert.equal(api.quotaPaused(), true)
    const until = Number(storage.get('tu_quota_pause'))
    assert.ok(Math.abs(until - (Date.now() + 7200_000)) < 5000, 'gardée sur l’appareil')
    api.noteQuotaHint(new Response('{}', { headers: { 'X-TU-Quota': 'reserve', 'Retry-After': String(30 * 86400) } }))
    assert.ok(Number(storage.get('tu_quota_pause')) <= Date.now() + DAY + 5000)
    storage.set('tu_quota_pause', String(Date.now() - 1))
  } finally {
    globalThis.fetch = realFetch
  }
})

test('Site : comptage branché sur la pause ; son effacement jamais', () => {
  const usage = read('public/assets/js/usage.js')
  const ping = usage.slice(usage.indexOf('async function pingOnce'), usage.indexOf('export function pingNow'))
  assert.match(ping, /if \(quotaPaused\(\)\) return/)
  assert.match(ping, /noteQuotaHint\(res\)/)
  const forget = usage.slice(usage.indexOf('export async function forget'))
  assert.doesNotMatch(forget.slice(0, 400), /quotaPaused/)
})

test('TV LG : relais des minutes en réserve laissé jusqu’à minuit UTC ; un 429 ordinaire, 10 min', async () => {
  const { SpadeSender } = await import('../webos/src/points.js')
  let now = 1_000_000
  const answers = new Map()
  const calls = []
  const sender = new SpadeSender({
    fetch: async (url) => {
      calls.push(url)
      return answers.get(new URL(url).origin)()
    },
    bases: () => ['https://main.example', 'https://fallback.example'],
    log() {},
    workerUntil: { get: () => Infinity, set() {} },
    now: () => now,
  })
  answers.set('https://main.example', () => json({ error: 'réserve', code: 'quota_reserve', retryAfter: 3 * 3600 }, 429))
  answers.set('https://fallback.example', () => json({ error: 'Trop d’envois' }, 429))
  assert.equal(await sender.relay('https://spade.twitch.tv/track', 'e30='), null)
  assert.equal(sender.skip.get('https://main.example'), now + 3 * 3600_000)
  assert.equal(sender.skip.get('https://fallback.example'), now + 10 * 60_000)
  now += 11 * 60_000
  calls.length = 0
  answers.set('https://fallback.example', () => json({ ok: true, status: 204 }))
  assert.deepEqual(await sender.relay('https://spade.twitch.tv/track', 'e30='), { status: 204, relayed: true })
  assert.deepEqual(
    calls.map((u) => new URL(u).origin),
    ['https://fallback.example'],
    'le principal attend encore',
  )
})
