// node tools/sync-reset-check.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')
const WORKER = 'https://test2.example.workers.dev'
const USER = '424242'
const TOKEN = 'tok-sync-0123456789'

const warn = process.emitWarning
process.emitWarning = (w, ...rest) => (String(w).includes('SQLite') ? undefined : warn.call(process, w, ...rest))
const { DatabaseSync } = await import('node:sqlite')

const realFetch = globalThis.fetch
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === 'string' ? input : input.url
  if (url === 'https://id.twitch.tv/oauth2/validate') {
    const auth = new Headers(init.headers || (typeof input === 'string' ? undefined : input.headers)).get('Authorization') || ''
    if (auth === `OAuth ${TOKEN}`) return new Response(JSON.stringify({ user_id: USER, login: 'tester', client_id: 'x' }), { status: 200 })
    return new Response('{}', { status: 401 })
  }
  return realFetch(input, init)
}

const tmp = mkdtempSync(join(tmpdir(), 'tu-sync-'))
process.on('exit', () => {
  try {
    rmSync(tmp, { recursive: true, force: true })
  } catch {}
})
const workerFile = join(tmp, 'worker.mjs')
copyFileSync(join(ROOT, 'worker.js'), workerFile)
const worker = (await import(pathToFileURL(workerFile).href)).default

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
const sharedEnv = { DB: fakeD1() }
async function freshEnv() {
  try {
    await sharedEnv.DB.prepare('DELETE FROM kv').run()
  } catch {}
  return sharedEnv
}
const auth = { Authorization: `Bearer ${TOKEN}`, 'CF-Connecting-IP': '198.51.100.9' }
async function pull(env) {
  const r = await worker.fetch(new Request(`${WORKER}/api/sync/get?userId=${USER}`, { headers: auth }), env, ctx)
  assert.equal(r.status, 200)
  return r.json()
}
async function post(env, data) {
  const r = await worker.fetch(
    new Request(`${WORKER}/api/sync/post`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: USER, data: { history: [], ...data } }),
    }),
    env,
    ctx,
  )
  assert.equal(r.status, 200)
  return r.json()
}

test('Worker : sans effacement, la position la plus avancée gagne (comme avant)', async () => {
  const env = await freshEnv()
  await post(env, { progress: { 100: 7800 } })
  await post(env, { progress: { 100: 900 } })
  const got = await pull(env)
  assert.equal(got.progress['100'], 7800)
  assert.deepEqual(got.gens, {})
})

test('Worker : un effacement oublie la position et monte la génération', async () => {
  const env = await freshEnv()
  await post(env, { progress: { 100: 7800, 200: 50 } })
  const res = await post(env, { progress: {}, gens: {}, reset: ['100'] })
  assert.equal(res.gens['100'], 1)
  const got = await pull(env)
  assert.equal(got.progress['100'], undefined)
  assert.equal(got.progress['200'], 50)
  assert.deepEqual(got.gens, { 100: 1 })
})

test('Worker : une position d’avant l’effacement ne revient plus', async () => {
  const env = await freshEnv()
  await post(env, { progress: { 100: 7800 } })
  await post(env, { progress: {}, gens: {}, reset: ['100'] })
  await post(env, { progress: { 100: 7800 }, gens: {} })
  assert.equal((await pull(env)).progress['100'], undefined)
  await post(env, { progress: { 100: 7800 } })
  assert.equal((await pull(env)).progress['100'], undefined)
  await post(env, { progress: { 100: 900 }, gens: { 100: 1 } })
  assert.equal((await pull(env)).progress['100'], 900)
  await post(env, { progress: { 100: 600 }, gens: { 100: 1 } })
  await post(env, { progress: { 100: 1500 }, gens: { 100: 1 } })
  assert.equal((await pull(env)).progress['100'], 1500)
  await post(env, { progress: { 100: 8000 } })
  assert.equal((await pull(env)).progress['100'], 8000)
})

test('Worker : la VOD effacée par l’envoi même repart de la position envoyée', async () => {
  const env = await freshEnv()
  await post(env, { progress: { 100: 7800 } })
  const res = await post(env, { progress: { 100: 40 }, gens: {}, reset: ['100'] })
  assert.equal(res.gens['100'], 1)
  assert.equal((await pull(env)).progress['100'], 40)
  const again = await post(env, { progress: {}, gens: { 100: 1 }, reset: ['100'] })
  assert.equal(again.gens['100'], 2)
})

test('Worker : identifiants refusés, effacements bornés, rien de neuf sans écriture', async () => {
  const env = await freshEnv()
  await post(env, { progress: { 100: 7800 } })
  const res = await post(env, { progress: {}, gens: {}, reset: ['abc', '1e5', '100', '100'] })
  assert.deepEqual(res.gens, { 100: 1 })
  const many = Array.from({ length: 80 }, (_, i) => String(1000 + i))
  const res2 = await post(env, { progress: {}, gens: {}, reset: many })
  assert.equal(Object.keys(res2.gens).length, 51)
  const same = await post(env, { progress: {}, gens: res2.gens })
  assert.equal(same.unchanged, true)
  assert.equal(same.gens['100'], 1)
})

async function prefs(env, sections) {
  const init = sections && { method: 'POST', body: JSON.stringify({ userId: USER, sections }) }
  const headers = { ...auth, 'Content-Type': 'application/json' }
  const r = await worker.fetch(new Request(`${WORKER}/api/sync/prefs?userId=${USER}`, { headers, ...init }), env, ctx)
  assert.equal(r.status, 200)
  return r.json()
}

test('Worker: keeps the Kick channels, without what is not one', async () => {
  const env = await freshEnv()
  const channel = { id: 7, slug: 'some-one', name: 'Some One', avatar: 'https://files.kick.com/a.webp' }
  const follows = [channel, { ...channel, name: 'Twice' }, { id: '8', slug: 'text-id' }, { id: 9, slug: '../x' }, { id: 10, slug: 'B', avatar: 'javascript:x', extra: 1 }]
  const data = { follows, pinned: ['kick/some-one', 'some-one', 'youtube/@x'], other: 1 }
  assert.deepEqual((await prefs(env, { kick: { at: 5, data } })).accepted, ['kick'])
  const { sections } = await prefs(env)
  assert.deepEqual(sections.kick.data, { follows: [channel, { id: 10, slug: 'b', name: 'b', avatar: '' }], pinned: ['kick/some-one'] })
})

test('Worker: a full list of Kick channels fits, and other sections stay', async () => {
  const env = await freshEnv()
  await prefs(env, { pinned: { at: 5, data: ['someone'] } })
  const follows = Array.from({ length: 120 }, (_, i) => ({ id: i, slug: `c${i}`, name: 'n'.repeat(100), avatar: `https://files.kick.com/${'a'.repeat(470)}` }))
  await prefs(env, { kick: { at: 5, data: { follows, pinned: [] } } })
  const { sections } = await prefs(env)
  assert.equal(sections.kick.data.follows.length, 100)
  assert.deepEqual(sections.pinned.data, ['someone'])
})

test('Site : × efface la position', () => {
  assert.match(read('public/assets/js/store.js'), /forgetProgress\(vodId\) \{/)
  assert.match(read('public/assets/js/api.js'), /return await res\.json\(\)\.catch\(\(\) => \(\{\}\)\)/)
})

test('iPhone et Android : gens et reset envoyés, générations relues', () => {
  const ios = join(ROOT, '..', 'twitchunblock', 'Sources', 'AppStore.swift')
  const android = join(
    ROOT,
    '..',
    'twitchunblock-android',
    'app',
    'src',
    'main',
    'java',
    'com',
    'mxfia19',
    'twitchunblock',
    'core',
    'CloudSync.kt',
  )
  if (existsSync(ios)) {
    const s = readFileSync(ios, 'utf8')
    if (s.includes('pendingProgressResets')) {
      assert.match(s, /"gens": gens\]/)
      assert.match(s, /data\["reset"\] = reset/)
      assert.match(s, /for \(id, g\) in remote\.gens where g > \(gens\[id\] \?\? 0\)/)
    }
  }
  if (existsSync(android)) {
    const k = readFileSync(android, 'utf8')
    if (k.includes('queueReset')) {
      assert.match(k, /put\("gens", gensJson\)/)
      assert.match(k, /data\.put\("reset", JSONArray\(resets\)\)/)
      assert.match(k, /json\.obj\("gens"\)/)
    }
  }
})
