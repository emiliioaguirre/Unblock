// node tools/youtube-check.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
const { DatabaseSync } = await import('node:sqlite')

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const tmp = mkdtempSync(join(tmpdir(), 'tu-youtube-'))
process.on('exit', () => rmSync(tmp, { recursive: true, force: true }))
copyFileSync(join(ROOT, 'worker.js'), join(tmp, 'worker.mjs'))
let imports = 0
const freshWorker = async () => (await import(`${pathToFileURL(join(tmp, 'worker.mjs'))}?n=${++imports}`)).default
console.warn = () => {}

function fakeD1() {
  const db = new DatabaseSync(':memory:')
  const exec = (sql, args) => ({ results: db.prepare(sql).all(...args) })
  const statement = (sql, args = []) => ({
    sql,
    args,
    bind: (...a) => statement(sql, a),
    first: async (col) => {
      const row = exec(sql, args).results[0] ?? null
      return col ? (row?.[col] ?? null) : row
    },
    all: async () => exec(sql, args),
    run: async () => exec(sql, args),
  })
  return { prepare: (sql) => statement(sql), batch: async (list) => list.map((s) => exec(s.sql, s.args)) }
}

const A = `UC${'a'.repeat(22)}`
const B = `UC${'b'.repeat(22)}`
const id = (name) => name.padEnd(11, '_')
const video = (name, channelId, state, viewers) => ({
  id: id(name),
  snippet: { title: name, channelId, liveBroadcastContent: state, categoryId: '20', defaultAudioLanguage: 'es-MX', thumbnails: {} },
  liveStreamingDetails: {
    actualStartTime: '2027-01-01T00:00:00Z',
    ...(state === 'none' ? { actualEndTime: '2027-01-01T02:00:00Z' } : { concurrentViewers: String(viewers) }),
  },
  status: { embeddable: true },
})

let calls, videos, names, fails
let tokenAnswer = () => Response.json({ access_token: 'acces-prive' })
function start() {
  calls = []
  fails = null
  names = { [A]: '@ana', [B]: '@beto' }
  videos = [video('small', A, 'live', 5), video('big', A, 'live', 90), video('past', A, 'none'), video('old', B, 'none')]
}
globalThis.fetch = async (input, init) => {
  const url = new URL(input)
  const kind = url.pathname.split('/').pop()
  if (url.host === 'oauth2.googleapis.com') {
    calls.push({ kind, url, body: Object.fromEntries(init.body) })
    return kind === 'token' ? tokenAnswer() : new Response('{}')
  }
  calls.push({ kind, url, headers: init.headers })
  if (kind === 'videos.xml') {
    const list = url.searchParams.get('playlist_id').replace('UULV', 'UC')
    return new Response(
      videos
        .filter((v) => v.snippet.channelId === list)
        .map((v) => `<yt:videoId>${v.id}</yt:videoId>`)
        .join(''),
    )
  }
  if (fails) return Response.json({ error: { errors: [{ reason: fails }] } }, { status: 403 })
  const q = url.searchParams
  if (kind === 'subscriptions') {
    const from = Number(q.get('pageToken') || 0)
    const all = [A, B, ...Array.from({ length: 128 }, (_, i) => `UC${String(i).padStart(22, '0')}`)]
    const items = all.slice(from, from + 50).map((channelId) => ({ snippet: { title: 'x', resourceId: { channelId } } }))
    return Response.json({ items, nextPageToken: String(from + 50), pageInfo: { totalResults: 130 } })
  }
  const items = {
    channels: () =>
      Object.entries(names)
        .filter(([c, handle]) => q.get('id')?.split(',').includes(c) || q.get('forHandle') === handle)
        .map(([c, handle]) => ({ id: c, snippet: { title: handle.slice(1), customUrl: handle }, statistics: { subscriberCount: '7' } })),
    playlistItems: () =>
      videos
        .filter((v) => q.get('playlistId').slice(4) === v.snippet.channelId.slice(2))
        .map((v) => ({ contentDetails: { videoId: v.id } })),
    videos: () => videos.filter((v) => q.get('id').split(',').includes(v.id)),
    search: () => videos.filter((v) => v.snippet.liveBroadcastContent === 'live').map((v) => ({ id: { videoId: v.id } })),
  }[kind]()
  return Response.json({ items })
}

const site = async () => {
  start()
  const worker = await freshWorker()
  const env = { YOUTUBE_API_KEY: 'cle-secrete', DB: fakeD1() }
  const ask = async (query, { e = env, method = 'GET', body } = {}) => {
    const before = calls.length
    const res = await worker.fetch(
      new Request(`https://w.example/api/youtube?${query}`, {
        method,
        body: body && JSON.stringify(body),
        headers: { 'CF-Connecting-IP': '10.0.0.1' },
      }),
      e,
      {
        waitUntil() {},
      },
    )
    const text = await res.text()
    assert.ok(!text.includes('cle-secrete'))
    return { status: res.status, data: res.status === 404 ? null : JSON.parse(text), asked: calls.slice(before).map((c) => c.kind) }
  }
  return Object.assign(ask, { db: env.DB, env })
}

const later = async (ms, run) => {
  const { now } = Date
  Date.now = () => now() + ms
  try {
    return await run()
  } finally {
    Date.now = now
  }
}
const MINUTE = 60_000

test('sans clé : la route n’existe pas', async () => {
  const ask = await site()
  assert.equal((await ask(`channels=${A}`, { e: {} })).status, 404)
  assert.equal(calls.length, 0)
})

test('demandes invalides : refusées sans appeler YouTube', async () => {
  const ask = await site()
  for (const q of ['', 'channels=x', 'channel=ana', 'channel=@a/b', 'video=x', 'find=an', 'lives=xx', 'toString=1']) {
    assert.equal((await ask(q)).status, 400, q)
  }
  assert.equal((await ask(`channels=${A}`, { method: 'PUT' })).status, 405)
  assert.equal(calls.length, 0)
})

test('chaînes suivies : le direct le plus regardé, la clé seulement en en-tête', async () => {
  const ask = await site()
  const { data } = await ask(`channels=${A},${B}`)
  assert.deepEqual(
    data.channels.map((c) => [c.slug, c.stream?.video, c.stream?.viewers]),
    [
      ['@ana', id('big'), 90],
      ['@beto', undefined, undefined],
    ],
  )
  assert.equal(data.channels[1].lastEnd, '2027-01-01T02:00:00Z')
  for (const { url, kind, headers } of calls) {
    assert.ok(!String(url).includes('cle-secrete'))
    assert.equal(headers?.['X-Goog-Api-Key'], kind === 'videos.xml' ? undefined : 'cle-secrete')
  }
})

test('réponse gardée, puis seules les vidéos ouvertes sont relues', async () => {
  const ask = await site()
  await ask(`channels=${A},${B}`)
  assert.deepEqual((await ask(`channels=${A},${B}`)).asked, [])
  await later(4 * MINUTE, async () => {
    assert.deepEqual((await ask(`channels=${B}`)).asked, ['videos.xml'])
    videos[1] = video('big', A, 'none')
    const { data, asked } = await ask(`channels=${A}`)
    assert.deepEqual(asked, ['videos.xml', 'videos'])
    assert.equal(calls.at(-1).url.searchParams.get('id').split(',').length, 2)
    assert.equal(data.channels[0].stream.video, id('small'))
  })
})

test('quota épuisé : la dernière réponse reste, et YouTube n’est plus appelé', async () => {
  const ask = await site()
  await ask(`channels=${A}`)
  fails = 'quotaExceeded'
  await later(4 * MINUTE, async () => {
    const { status, data } = await ask(`channels=${A}`)
    assert.deepEqual([status, data.channels[0].stream.video], [200, id('big')])
    assert.deepEqual((await ask(`channel=${B}`)).status, 502)
    assert.deepEqual((await ask(`channel=${B}`)).asked, [])
  })
})

test('par nom : trouvé une fois, inconnu aussi', async () => {
  const ask = await site()
  assert.equal((await ask('channel=@ANA')).data.channel.followers, 7)
  assert.deepEqual((await ask('channel=@ana')).asked, [])
  assert.equal((await ask('channel=@nadie')).data.channel, null)
  assert.deepEqual((await ask('channel=@nadie')).asked, [])
  assert.deepEqual(
    (await ask('find=Ana')).data.channels.map((c) => c.slug),
    ['@ana'],
  )
})

test('une vidéo et sa chaîne', async () => {
  const ask = await site()
  const { data } = await ask(`video=${id('past')}`)
  assert.deepEqual([data.video.isLive, data.video.canEmbed, data.channel.slug], [false, true, '@ana'])
  assert.deepEqual((await ask(`video=${id('past')}`)).asked, [])
  assert.deepEqual((await ask(`video=${id('nada')}`)).data, { channel: null, video: null })
})

test('directs les plus regardés : les jeux cherchés à part, toutes les 4 heures, une seule fois par chaîne', async () => {
  const ask = await site()
  const { data, asked } = await ask('lives=es')
  assert.equal(asked.filter((k) => k === 'search').length, 2)
  assert.deepEqual(
    data.lives.map((c) => c.stream.video),
    [id('big')],
  )
  assert.deepEqual((await ask('lives=es')).asked, [])
  await later(10 * MINUTE, async () => assert.deepEqual((await ask('lives=es')).asked, ['videos']))
  await later(241 * MINUTE, async () => assert.ok((await ask('lives=es')).asked.includes('search')))
})

test('inconnus : un plafond par jour, sans toucher aux chaînes déjà connues', async () => {
  const ask = await site()
  await ask(`channels=${A}`)
  const spent = () => ask.db.prepare(`SELECT value FROM kv WHERE key LIKE 'youtube_strangers_%'`).first('value')
  // la chaîne, sa liste et ses vidéos
  assert.equal(Number(await spent()), 3)
  await ask.db.prepare(`UPDATE kv SET value = '3000' WHERE key LIKE 'youtube_strangers_%'`).run()
  const { value, expires } = await ask.db.prepare(`SELECT value, expires FROM kv WHERE key LIKE 'youtube_strangers_%'`).first()
  assert.equal(value, '3000')
  assert.ok(expires > Date.now() + 24 * 60 * MINUTE)
  const before = calls.length
  assert.equal((await ask('channel=@beto')).status, 502)
  assert.equal((await ask(`video=${id('old')}`)).status, 502)
  assert.equal(calls.length, before)
  await later(4 * MINUTE, async () => assert.equal((await ask(`channels=${A}`)).data.channels[0].stream.video, id('big')))
})

test('plusieurs arrivées à la fois : une seule recherche', async () => {
  const ask = await site()
  await Promise.all([ask('lives=es'), ask('lives=es'), ask('lives=es')])
  assert.equal(calls.filter((c) => c.kind === 'search').length, 2)
})

test('identifiant inconnu : gardé un jour, et un plafond par visiteur', async () => {
  const ask = await site()
  const nobody = `UC${'z'.repeat(22)}`
  assert.deepEqual((await ask(`channels=${nobody}`)).data, { channels: [] })
  assert.deepEqual((await ask(`channels=${nobody}`)).asked, [])
  const statuses = []
  for (let i = 0; i < 62; i++) statuses.push((await ask(`channel=@nadie${i}`)).status)
  assert.deepEqual([statuses[0], statuses.at(-1)], [200, 502])
  assert.equal((await ask(`channels=${nobody}`)).status, 200)
})

const LOGIN = { code: 'c', verifier: 'v', redirectUri: 'https://site.example/' }
const google = (e) => Object.assign(Object.create(e), { YOUTUBE_CLIENT_ID: 'app', YOUTUBE_CLIENT_SECRET: 'secret-google' })

test('abonnements : lus une fois, accès rendu, rien de privé envoyé au site', async () => {
  const ask = await site()
  const e = google(ask.env)
  const { status, data } = await ask('', { e, method: 'POST', body: LOGIN })
  assert.equal(status, 200)
  assert.deepEqual([data.channels.length, data.total], [100, 130])
  assert.deepEqual([data.channels[0].slug, data.channels[2].slug], ['@ana', `UC${'0'.repeat(22)}`])
  assert.ok(!/acces-prive|secret-google/.test(JSON.stringify(data)))
  const [exchange] = calls.filter((c) => c.kind === 'token')
  assert.deepEqual([exchange.body.code_verifier, exchange.body.client_secret], ['v', 'secret-google'])
  assert.ok(calls.every((c) => !/acces-prive|secret-google/.test(String(c.url))))
  assert.equal(calls.filter((c) => c.kind === 'subscriptions').length, 2)
  assert.deepEqual(calls.at(-1).body, { token: 'acces-prive' })
  const kept = (await ask.db.prepare(`SELECT value FROM kv UNION ALL SELECT value FROM youtube`).all()).results
  assert.ok(!/acces-prive/.test(JSON.stringify(kept)))
})

test('abonnements : erreur après l’accès, rendu quand même ; code refusé ; sans app', async () => {
  const ask = await site()
  const e = google(ask.env)
  fails = 'insufficientPermissions'
  assert.equal((await ask('', { e, method: 'POST', body: LOGIN })).status, 502)
  assert.equal(calls.at(-1).kind, 'revoke')
  const before = tokenAnswer
  tokenAnswer = () => new Response('{}', { status: 400 })
  assert.equal((await ask('', { e, method: 'POST', body: LOGIN })).status, 400)
  tokenAnswer = before
  assert.equal((await ask('', { e, method: 'POST', body: { code: 'c' } })).status, 400)
  assert.equal((await ask('', { method: 'POST', body: LOGIN })).status, 404)
})
