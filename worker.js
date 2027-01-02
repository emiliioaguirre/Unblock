const CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko'

const RESPONSE_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Cache-Control, Range, Authorization',
  'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Retry-After',
}
// browsers keep this answer, otherwise each preflight counts against the daily quota
const PREFLIGHT_HEADERS = { ...RESPONSE_HEADERS, 'Access-Control-Max-Age': '86400' }

const REQUEST_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Safari/537.36',
  Referer: 'https://www.twitch.tv/',
  Origin: 'https://www.twitch.tv',
}

// checked before going into a GQL query, so a quote can't rewrite it
const LOGIN_RE = /^[a-zA-Z0-9_]{1,25}$/
const VOD_ID_RE = /^\d{1,20}$/
const CURSOR_RE = /^[A-Za-z0-9+/=_-]{1,500}$/

const QUALITY_ORDER = ['chunked', 'source', '1080p60', '1080p30', '720p60', '720p30', '480p30', '360p30', '160p30', 'audio_only']

export default {
  async scheduled(event, env, ctx) {
    // anyone can reach this through wrangler dev, so Docker uses /api/cron and its secret
    if (dockerCron(env)) return
    applyEnvConfig(env)
    ctx.waitUntil(pushTick(env).catch((e) => recordServerError(env, 'cron/notifications', e)))
    ctx.waitUntil(relayWatch(env, new Date(event?.scheduledTime || Date.now())).catch((e) => recordServerError(env, 'cron/relay', e)))
    if (new Date(event?.scheduledTime || Date.now()).getUTCMinutes() % 5 === 3) {
      ctx.waitUntil(collectMinutes(env).catch((e) => recordServerError(env, 'cron/minutes', e)))
    }
  },

  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: PREFLIGHT_HEADERS })
    applyEnvConfig(env)

    const url = new URL(request.url)
    const workerOrigin = url.origin

    try {
      switch (url.pathname) {
        case '/':
          return new Response('Twitch Proxy - Anti 403 Ready', { headers: RESPONSE_HEADERS })
        case '/api/get-live':
          return await withProxyToken(await handleGetLive(url, workerOrigin, env), env, async () => [
            workerOrigin,
            ...(await liveRelayOrigins(env)),
          ])
        case '/api/get-channel-videos':
          return await handleGetVideos(url)
        case '/api/get-m3u8':
          return await withProxyToken(await handleGetM3U8(url, workerOrigin), env, [workerOrigin])
        case '/api/proxy':
          return await handleProxy(url, request, env)
        case '/api/vod-master':
          return await handleVodMaster(url, request, env)
        case '/api/token':
          return await handleProxyTokenGet(request, env)

        case '/api/recover-list':
          return await handleRecoverList(url)
        case '/api/recover-resolve':
          return await withProxyToken(await handleRecoverResolve(url, workerOrigin), env, [workerOrigin])

        case '/api/sync/get':
          return await handleSyncGet(url, request, env)
        case '/api/sync/post':
          return await handleSyncPost(request, env)
        case '/api/sync/prefs':
          return await handleSyncPrefs(url, request, env)

        case '/api/ping':
          return await handlePing(request, env)
        case '/api/stats':
          return await cachedStats(request, env, ctx)
        case '/api/spade':
          return await handleSpade(request)
        case '/api/pair':
          return await handlePair(url, request, env)
        case '/api/kick':
          return await handleKick(request, env)
        case '/api/youtube':
          return await handleYoutube(url, request, env)

        case '/api/admin/me':
          return await handleAdminMe(request)
        case '/api/admin/usage':
          return await handleAdminUsage(request, env)
        case '/api/admin/dashboard':
          return await handleAdminDashboard(url, request, env)
        case '/api/admin/usage/delete':
          return await audited(request, env, ctx, (r) => handleAdminUsageDelete(r, env))
        case '/api/admin/sync/delete':
          return await audited(request, env, ctx, (r) => handleAdminSyncDelete(r, env))
        case '/api/admin/audit':
          return await handleAdminAudit(request, env)
        case '/api/admin/forget':
          return await handleAdminForget(request, env, ctx)

        case '/api/announcement':
          return await handleAnnouncementGet(request, env)
        case '/api/sources':
          return await handleSourcesGet(request, env)
        case '/api/admin/sources':
          return await audited(request, env, ctx, (r) => handleAdminSources(r, env))
        case '/api/admin/proxy-token':
          return await audited(request, env, ctx, (r) => handleAdminProxyToken(r, env, ctx))
        case '/api/announcement/react':
          return await handleAnnouncementReact(request, env)
        case '/api/poll':
          return await handlePollState(request, env)
        case '/api/notices':
          return await handleNotices(request, env)
        case '/api/poll/vote':
          return await handlePollVote(request, env)
        case '/api/admin/poll':
          return await audited(request, env, ctx, (r) => handleAdminPoll(r, env))
        case '/api/feedback':
          return await handleFeedback(request, env, ctx)
        case '/api/feedback/thread':
          return await handleFeedbackThread(request, env)
        case '/api/feedback/reply':
          return await handleFeedbackReply(request, env, ctx)
        case '/api/feedback/photo':
          return await handleFeedbackPhoto(url, request, env)
        case '/api/feedback/mine':
          return await handleFeedbackMine(request, env)
        case '/api/admin/feedback':
          return await audited(request, env, ctx, (r) => handleAdminFeedback(r, env, ctx))
        case '/api/admin/reports':
          return await handleAdminReports(request, env, ctx)

        case '/api/push/key':
          return await handlePushKey(env)
        case '/api/push/subscribe':
          return await handlePushSubscribe(request, env)
        case '/api/push/unsubscribe':
          return await handlePushUnsubscribe(request, env)
        case '/api/push/test':
          return await handlePushTest(request, env)
        case '/api/cron':
          return await handleCron(request, env)

        case '/api/bot-commands/moobot':
          return await handleMoobotCommands(url, request)
        case '/api/admin/announcement':
          return await audited(request, env, ctx, (r) => handleAdminAnnouncement(r, env))

        default:
          if (env.ASSETS && request.method === 'GET' && !url.pathname.startsWith('/api/')) {
            return env.ASSETS.fetch(new Request(new URL('/', url).href, { headers: request.headers }))
          }
          return new Response('Not Found', { status: 404, headers: RESPONSE_HEADERS })
      }
    } catch (e) {
      // the inner error message is never sent to the client
      const saving = recordServerError(env, `${request.method} ${url.pathname}`, e)
      if (ctx?.waitUntil) ctx.waitUntil(saving)
      return new Response(JSON.stringify({ error: 'Erreur interne' }), {
        status: 500,
        headers: { ...RESPONSE_HEADERS, 'Content-Type': 'application/json' },
      })
    }
  },
}

// backup of history and settings
const tokenCache = new Map()
async function tokenUserId(request) {
  return (await tokenIdentity(request))?.userId ?? null
}

async function tokenIdentity(request) {
  return tokenIdentityOf(request.headers.get('Authorization') || '')
}

// the site sends its token in the body, a header would add a preflight to the quota
async function tokenIdentityOf(auth) {
  const token = String(auth || '')
    .replace(/^(Bearer|OAuth)\s+/i, '')
    .trim()
  if (!token || token.length > 200) return null
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
  const key = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
  const hit = tokenCache.get(key)
  if (hit && hit.until > Date.now()) return hit
  const res = await fetch('https://id.twitch.tv/oauth2/validate', { headers: { Authorization: `OAuth ${token}` } })
  if (!res.ok) {
    tokenCache.delete(key)
    return null
  }
  const v = await res.json()
  const userId = v && v.user_id ? String(v.user_id) : null
  if (!userId) return null
  if (tokenCache.size > 500) tokenCache.clear()
  const entry = {
    userId,
    login: String(v.login || '').toLowerCase(),
    clientId: String(v.client_id || ''),
    until: Date.now() + 30 * 60 * 1000,
  }
  tokenCache.set(key, entry)
  return entry
}

async function authorizeSync(request, userId) {
  if (!/^\d{1,20}$/.test(userId)) return jsonError('User ID invalide', 400)
  const owner = await tokenUserId(request)
  if (!owner) return jsonError('Jeton Twitch manquant ou expiré', 401)
  if (owner !== userId) return jsonError("Ce jeton n'appartient pas à cet utilisateur", 403)
  return null
}

async function handleSyncGet(url, request, env) {
  if (!env.DB) return jsonError("Erreur Serveur : base D1 'DB' non liée au Worker.", 500)
  const userId = String(url.searchParams.get('userId') || '')
  const denied = await authorizeSync(request, userId)
  if (denied) return denied

  const data = await store(env).get(`user_${userId}`, { type: 'json' })
  return jsonResponse(syncView(data))
}

function syncView(data) {
  const d = data || {}
  return { history: d.history || [], progress: d.progress || {}, gens: syncGens(d.resets) }
}

function syncGens(resets) {
  const gens = {}
  for (const [id, r] of Object.entries(resets || {})) if (r && Number(r.g) > 0) gens[id] = Number(r.g)
  return gens
}

async function handleSyncPost(request, env) {
  if (request.method !== 'POST') return jsonError('Method Not Allowed', 405)
  if (!env.DB) return jsonError("Erreur Serveur : base D1 'DB' non liée au Worker.", 500)

  const raw = await request.text()
  if (raw.length > SYNC_MAX_BYTES) return jsonError('Sauvegarde trop volumineuse', 413)
  let body
  try {
    body = JSON.parse(raw)
  } catch (e) {
    return jsonError('JSON invalide', 400)
  }
  if (!body || typeof body !== 'object') return jsonError('JSON invalide', 400)
  const userId = String(body.userId || '')
  const denied = await authorizeSync(request, userId)
  if (denied) return denied

  // the apps and the site both write here, so merge instead of replacing
  const key = `user_${userId}`
  const incoming = body.data || {}
  const current = (await store(env).get(key, { type: 'json' })) || {}
  const progress = { ...(current.progress || {}) }
  // without this, another device would send the erased position back
  const resets = { ...(current.resets || {}) }
  const resetNow = new Set()
  const asked = Array.isArray(incoming.reset) ? incoming.reset.slice(0, SYNC_MAX_RESETS_PER_POST) : []
  for (const raw of asked) {
    const id = String(raw)
    if (!/^\d{1,12}$/.test(id) || resetNow.has(id)) continue
    resetNow.add(id)
    const prev = resets[id]
    resets[id] = { g: (Number(prev?.g) || 0) + 1, from: Math.max(Number(progress[id]) || 0, Number(prev?.from) || 0) }
    delete progress[id]
  }
  // older apps don't send `gens`, so only a position past the erased one gets through
  const known = incoming.gens && typeof incoming.gens === 'object' && !Array.isArray(incoming.gens) ? incoming.gens : null
  for (const [id, t] of Object.entries(incoming.progress || {})) {
    const v = Number(t)
    if (!/^\d{1,12}$/.test(id) || !Number.isFinite(v)) continue
    const r = resets[id]
    if (r && !resetNow.has(id) && (known ? (Number(known[id]) || 0) < r.g : v <= r.from)) continue
    if (v > (Number(progress[id]) || 0)) progress[id] = Math.round(v)
  }
  // keeping the furthest position never removes anything, so keep the newest vods only
  const newest = (map) => {
    const list = Object.keys(map)
    if (list.length <= SYNC_MAX_PROGRESS) return
    list.sort((a, b) => (BigInt(b) > BigInt(a) ? 1 : -1))
    for (const id of list.slice(SYNC_MAX_PROGRESS)) delete map[id]
  }
  newest(progress)
  newest(resets)
  const next = {
    history: Array.isArray(incoming.history) ? incoming.history.slice(0, 50).map(cleanHistoryItem).filter(Boolean) : current.history || [],
    progress,
  }
  if (Object.keys(resets).length) next.resets = resets

  // no write when nothing changed, D1 allows 100,000 a day for free
  const was = { history: current.history || [], progress: current.progress || {} }
  if (current.resets && Object.keys(current.resets).length) was.resets = current.resets
  const after = JSON.stringify(next)
  if (JSON.stringify(was) === after) return jsonResponse({ success: true, unchanged: true, gens: syncGens(resets) })

  await store(env).put(key, after)
  return jsonResponse({ success: true, gens: syncGens(resets) })
}

const SYNC_MAX_BYTES = 256 * 1024
const SYNC_MAX_PROGRESS = 500
const SYNC_MAX_RESETS_PER_POST = 50
function cleanHistoryItem(it) {
  if (!it || typeof it !== 'object') return null
  const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : undefined)
  const term = str(it.term, 100)
  if (!term || (it.type !== 'vod' && it.type !== 'channel')) return null
  const out = { term, type: it.type, display: str(it.display, 300) || term }
  const thumb = str(it.thumb, 500)
  if (thumb && /^https:\/\//.test(thumb)) out.thumb = thumb
  const avatar = str(it.avatar, 500)
  if (avatar && /^https:\/\//.test(avatar)) out.avatar = avatar
  const streamer = str(it.streamer, 50)
  if (streamer) out.streamer = streamer
  const addedAt = Number(it.addedAt)
  if (Number.isFinite(addedAt) && addedAt > 0) out.addedAt = addedAt
  return out
}

// kept apart from the backup, so apps that don't know it can't erase it
const PREFS_SECTIONS = ['common', 'pinned', 'hidden', 'kick', 'ios']
const PREFS_MAX_BYTES = 128 * 1024
const PREFS_DOC_MAX_BYTES = 256 * 1024
const prefsKey = (userId) => `prefs_${userId}`

function readPrefsDoc(raw) {
  const src = raw && typeof raw === 'object' && raw.sections && typeof raw.sections === 'object' ? raw.sections : {}
  const sections = {}
  for (const name of PREFS_SECTIONS) {
    const s = src[name]
    if (s && typeof s === 'object' && Number.isFinite(s.at) && s.at > 0 && s.data !== undefined) sections[name] = { at: s.at, data: s.data }
  }
  return { v: 1, sections }
}

// a clock running ahead would otherwise win forever
function cleanPrefsSection(name, s, now) {
  if (!s || typeof s !== 'object' || Array.isArray(s)) return null
  const at = s.at
  if (typeof at !== 'number' || !Number.isFinite(at) || at < 1) return null
  const data = cleanPrefsData(name, s.data)
  return data === null ? null : { at: Math.min(Math.round(at), now), data }
}

function cleanPrefsData(name, d) {
  const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
  const stamp = (v) => {
    const n = Number(v)
    return Number.isFinite(n) && n >= 0 && n < 1e14 ? Math.round(n) : 0
  }
  if (name === 'pinned') {
    if (!Array.isArray(d)) return null
    return [...new Set(d.filter((x) => typeof x === 'string' && LOGIN_RE.test(x)).map((x) => x.toLowerCase()))].slice(0, 300)
  }
  if (!d || typeof d !== 'object' || Array.isArray(d)) return null
  if (name === 'hidden') {
    const list = (v) => (Array.isArray(v) ? v : [])
    return {
      channels: list(d.channels)
        .filter((x) => x && typeof x.login === 'string' && LOGIN_RE.test(x.login))
        .slice(0, 500)
        .map((x) => ({ login: x.login.toLowerCase(), name: str(x.name, 100) || x.login.toLowerCase(), at: stamp(x.at) })),
      categories: list(d.categories)
        .filter((x) => x && /^\d{1,20}$/.test(String(x.id ?? '')))
        .slice(0, 200)
        .map((x) => {
          const box = str(x.box, 500)
          return { id: String(x.id), name: str(x.name, 100), box: box.startsWith('https://') ? box : '', at: stamp(x.at) }
        }),
    }
  }
  if (name === 'kick') {
    const list = (v) => (Array.isArray(v) ? v : [])
    const follows = list(d.follows)
      .filter((x) => x && Number.isSafeInteger(x.id) && typeof x.slug === 'string' && /^[\w-]{1,60}$/.test(x.slug))
      .map((x) => {
        const avatar = str(x.avatar, 500)
        const slug = x.slug.toLowerCase()
        return { id: x.id, slug, name: str(x.name, 100) || slug, avatar: avatar.startsWith('https://') ? avatar : '' }
      })
    const pins = list(d.pinned).filter((x) => typeof x === 'string' && /^kick\/[\w-]{1,60}$/.test(x))
    return {
      follows: [...new Map(follows.toReversed().map((c) => [c.slug, c])).values()].toReversed().slice(0, 100),
      pinned: [...new Set(pins.map((x) => x.toLowerCase()))].slice(0, 100),
    }
  }
  const shallow = (v, depth) => v === null || typeof v !== 'object' || (depth < 4 && Object.values(v).every((x) => shallow(x, depth + 1)))
  const out = {}
  for (const [k, v] of Object.entries(d).slice(0, 100)) {
    if (k !== '__proto__' && /^[A-Za-z0-9_]{1,60}$/.test(k) && shallow(v, 0)) out[k] = v
  }
  return out
}

async function handleSyncPrefs(url, request, env) {
  if (!env.DB) return jsonError("Erreur Serveur : base D1 'DB' non liée au Worker.", 500)
  if (request.method === 'GET') {
    const userId = String(url.searchParams.get('userId') || '')
    const denied = await authorizeSync(request, userId)
    if (denied) return denied
    return jsonResponse(readPrefsDoc(await store(env).get(prefsKey(userId), { type: 'json' })))
  }
  if (request.method !== 'POST') return jsonError('Method Not Allowed', 405)

  const raw = await request.text()
  if (raw.length > PREFS_MAX_BYTES) return jsonError('Réglages trop volumineux', 413)
  let body
  try {
    body = JSON.parse(raw)
  } catch (e) {
    return jsonError('JSON invalide', 400)
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return jsonError('JSON invalide', 400)
  const userId = String(body.userId || '')
  const denied = await authorizeSync(request, userId)
  if (denied) return denied
  const incoming = body.sections
  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) return jsonError('Sections manquantes', 400)

  const key = prefsKey(userId)
  // read again when another device wrote in between, so its section isn't lost
  for (let attempt = 0; attempt < 5; attempt++) {
    const read = await store(env).getWithMetadata(key)
    let stored = null
    try {
      stored = read.value == null ? null : JSON.parse(read.value)
    } catch (e) {
      stored = null
    }
    const doc = readPrefsDoc(stored)
    const now = Date.now()
    const accepted = []
    let changed = false
    for (const name of PREFS_SECTIONS) {
      if (!Object.prototype.hasOwnProperty.call(incoming, name)) continue
      const s = cleanPrefsSection(name, incoming[name], now)
      if (!s) continue
      const cur = doc.sections[name]
      if (cur && JSON.stringify(cur.data) === JSON.stringify(s.data)) {
        accepted.push(name)
        continue
      }
      if (cur && cur.at >= s.at) continue
      doc.sections[name] = s
      accepted.push(name)
      changed = true
    }
    const done = () => jsonResponse({ success: true, accepted, ...doc })
    if (!changed) return done()
    const out = JSON.stringify(doc)
    if (out.length > PREFS_DOC_MAX_BYTES) return jsonError('Réglages trop volumineux', 413)
    if (read.value == null) {
      await store(env).put(key, out)
      return done()
    }
    if (await store(env).putIf(key, out, {}, read)) return done()
  }
  return jsonError("Réglages changés pendant l'envoi, réessaie", 409)
}

async function handleGetVideos(url) {
  const name = (url.searchParams.get('name') || '').trim()
  const cursor = url.searchParams.get('cursor') || null
  if (!LOGIN_RE.test(name)) return jsonError('Nom invalide', 400)
  if (cursor && !CURSOR_RE.test(cursor)) return jsonError('Curseur invalide', 400)

  const query = `query($login: String!, $after: Cursor) { user(login: $login) { profileImageURL(width: 70) videos(first: 100, type: ARCHIVE, sort: TIME, after: $after) { edges { node { id, title, publishedAt, lengthSeconds, viewCount, previewThumbnailURL(height: 180, width: 320) } } pageInfo { hasNextPage, endCursor } } } }`

  try {
    const data = await twitchGQL(query, { login: name.toLowerCase(), after: cursor })
    const user = data.data.user
    if (!user || !user.videos) return jsonError('Aucune vidéo', 404)

    return jsonResponse({
      videos: user.videos.edges.map((e) => e.node),
      pagination: user.videos.pageInfo,
      avatar: user.profileImageURL,
    })
  } catch (e) {
    console.error(e)
    return jsonError('Twitch injoignable', 502)
  }
}

async function handleGetLive(url, workerOrigin, env) {
  const login = (url.searchParams.get('name') || '').trim().toLowerCase()
  if (!LOGIN_RE.test(login)) return jsonError('Nom invalide', 400)
  const useProxy = true

  const wanted = url.searchParams.get('source')
  const list = await readSources(env).catch(() => sourcesCache?.value ?? DEFAULT_SOURCES)
  const ids = list.filter((s) => s.on).map((s) => s.id)
  const steps =
    url.searchParams.get('only') === '1'
      ? ids.includes(wanted)
        ? [wanted]
        : []
      : liveSourceSteps(url.searchParams.get('order'), wanted, ids)
  const customs = {}
  for (const id of CUSTOM_SOURCE_IDS) {
    const base = customSourceBase(url.searchParams.get(id))
    if (base) customs[id] = base
  }
  const asked = String(url.searchParams.get('order') || '')
    .split(',')
    .map((s) => s.trim())
  const placed = Object.keys(customs)
    .map((id) => ({ id, at: asked.indexOf(id) }))
    .sort((a, b) => a.at - b.at || CUSTOM_SOURCE_IDS.indexOf(a.id) - CUSTOM_SOURCE_IDS.indexOf(b.id))
  let head = 0
  for (const { id, at } of placed) {
    const before = at < 0 ? 0 : new Set(asked.slice(0, at).filter((x) => steps.includes(x))).size
    steps.splice(at < 0 ? head++ : Math.min(head + before, steps.length), 0, id)
  }

  let m3u8Content = ''
  let masterUrl = ''
  let source = ''
  const seen = {}
  for (const id of steps) {
    try {
      const relay = list.find((s) => s.id === id)?.url
      if (relay) {
        const got = await relayLive(relay, login, workerOrigin)
        if (got) return jsonResponse({ ...got, source: id })
        continue
      }
      const got =
        id === 'twitch'
          ? await usherLiveMaster(login, seen)
          : Object.hasOwn(customs, id)
            ? await customLiveMaster(customs[id], login)
            : null
      // a channel that is off is off everywhere, so don't wake the other relays
      if (!got && id === 'twitch' && seen.offline && !seen.geo) break
      if (!got) continue
      m3u8Content = got.text
      masterUrl = got.url
      source = id
      break
    } catch (err) {}
  }
  // Twitch limits this live to some countries, older clients expect a 404
  if (!m3u8Content && seen.geo) return jsonError('Direct réservé à certains pays', 404, { code: 'geo_blocked' })
  if (!m3u8Content) return jsonError('Offline ou introuvable', 404)

  if (source === 'twitch' && typeof env?.SHARE_LIVE === 'function') {
    ;({ text: m3u8Content, url: masterUrl } = await env.SHARE_LIVE(login, { text: m3u8Content, url: masterUrl, headers: REQUEST_HEADERS }))
  }

  const links = parseAndProxyM3U8(m3u8Content, masterUrl, workerOrigin, false, useProxy)
  // the proxy doesn't relay this address, the browser reads the playlist itself
  if (Object.hasOwn(customs, source)) links.Auto = masterUrl
  const variants = variantInfo(m3u8Content)

  try {
    const meta = await twitchGQL(
      `query($login: String!) { user(login: $login) { profileImageURL(width: 70) broadcastSettings { title game { displayName } } } }`,
      { login },
    )
    const info = meta.data?.user?.broadcastSettings,
      avatar = meta.data?.user?.profileImageURL
    return jsonResponse({
      links,
      variants,
      source,
      best: links['Source'] || links['Auto'],
      title: info?.title || 'Live',
      game: info?.game?.displayName || '',
      thumbnail: `https://static-cdn.jtvnw.net/previews-ttv/live_user_${login}-640x360.jpg`,
      avatar: avatar || '',
    })
  } catch (e) {
    return jsonResponse({
      links,
      variants,
      source,
      best: links['Source'] || links['Auto'],
      title: 'Live',
      game: '',
      thumbnail: `https://static-cdn.jtvnw.net/previews-ttv/live_user_${login}-640x360.jpg`,
      avatar: '',
    })
  }
}

async function handleGetM3U8(url, workerOrigin) {
  const vodId = url.searchParams.get('id') || ''
  if (!VOD_ID_RE.test(vodId)) return jsonError('ID invalide', 400)
  const useProxy = url.searchParams.get('proxy') !== 'false'

  try {
    const token = await getAccessToken(vodId, false)
    if (token) {
      const res = await fetch(
        `https://usher.ttvnw.net/vod/${vodId}.m3u8?nauth=${encodeURIComponent(token.value)}&nauthsig=${encodeURIComponent(token.signature)}&allow_source=true&allow_audio_only=true&player_backend=mediaplayer`,
        { headers: REQUEST_HEADERS },
      )
      if (res.ok) {
        const text = await res.text()
        let links = parseAndProxyM3U8(text, res.url, workerOrigin, true, useProxy)
        const variants = variantInfo(text)
        // without an account Twitch hides the original above 1080p, so take it from the CDN
        if (!Object.keys(links).some((k) => /source/i.test(k))) {
          const orig = await cdnOriginal(text).catch(() => null)
          if (orig) {
            const { Auto, ...rest } = links
            links = {
              Auto,
              Source: useProxy ? `${workerOrigin}/api/proxy?url=${encodeURIComponent(orig.url)}&isVod=true` : orig.url,
              ...rest,
            }
            variants.Source = { h: orig.h, fps: 0, bw: 0, codecs: orig.codecs }
          }
        }
        return jsonResponse({ links, variants, best: links['Source'] || links['Auto'] })
      }
      console.warn(`get-m3u8 ${vodId} : usher ${res.status}`)
    } else console.warn(`get-m3u8 ${vodId} : pas de jeton`)
  } catch (e) {
    console.warn(`get-m3u8 ${vodId} :`, e.message)
  }

  try {
    const data = await twitchGQL(`query($id: ID!) { video(id: $id) { seekPreviewsURL } }`, { id: vodId })
    const seekUrl = data.data?.video?.seekPreviewsURL
    if (seekUrl) {
      const rawLinks = await storyboardHack(seekUrl, vodId)
      if (Object.keys(rawLinks).length > 0) {
        const proxied = (u) => (useProxy ? `${workerOrigin}/api/proxy?url=${encodeURIComponent(u)}&isVod=true` : u)
        const master = useProxy ? backupMasterLink(rawLinks, vodId, workerOrigin) : null
        const finalLinks = { Auto: master || proxied(rawLinks[QUALITY_ORDER.find((q) => rawLinks[q])]) }
        const source = rawLinks.chunked || rawLinks.source
        if (source) finalLinks.Source = proxied(source)
        for (const q of QUALITY_ORDER) {
          if (q !== 'chunked' && q !== 'source' && rawLinks[q]) finalLinks[q] = proxied(rawLinks[q])
        }
        const info = source ? await originalInfo(source).catch(() => null) : null
        const variants = info ? { Source: { h: info.h, fps: 0, bw: 0, codecs: info.codecs } } : undefined
        return jsonResponse({
          links: finalLinks,
          ...(variants ? { variants } : {}),
          best: finalLinks['Source'] || finalLinks['Auto'],
          info: 'Backup',
        })
      }
      console.warn(`get-m3u8 ${vodId} : secours sans résultat`)
    } else console.warn(`get-m3u8 ${vodId} : pas d'aperçu (VOD supprimée ?)`)
  } catch (e) {
    console.warn(`get-m3u8 ${vodId} : secours`, e.message)
  }
  return jsonError('VOD introuvable', 404)
}

// recovery of deleted vods
const RECOVER_HOSTS = [
  'd3vd9lfkzbru3h.cloudfront.net',
  'd2nvs31859zcd8.cloudfront.net',
  'd3stzm2eumvgb4.cloudfront.net',
  'd1m7jfoe9zdc1j.cloudfront.net',
  'd2vi6trrdongqn.cloudfront.net',
  'd3fi1amfgojobc.cloudfront.net',
  'dgeft87wbj63p.cloudfront.net',
  'ddacn6pr5v0tl.cloudfront.net',
  'd2e2de1etea730.cloudfront.net',
  'dqrpb9wgowsf5.cloudfront.net',
  'ds0h3roq6wcgc.cloudfront.net',
  'd2aba1wr3818hz.cloudfront.net',
  'd3c27h4odz752x.cloudfront.net',
  'd1ymi26ma8va5x.cloudfront.net',
  'd1mhjrowxxagfy.cloudfront.net',
  'd36nr0u3xmc4mm.cloudfront.net',
  'd1oca24q5dwo6d.cloudfront.net',
  'd2um2qdswy1tb0.cloudfront.net',
  'vod-secure.twitch.tv',
  'vod-metro.twitch.tv',
  'vod-pop-secure.twitch.tv',
]

async function sha1hex(s) {
  const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(s))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

async function handleRecoverList(url) {
  const channel = (url.searchParams.get('channel') || '').toLowerCase()
  if (!LOGIN_RE.test(channel)) return jsonError('Chaîne invalide', 400)
  let arr
  try {
    const r = await fetch(`https://api.vodvod.top/channels/@${channel}`, {
      headers: { 'User-Agent': REQUEST_HEADERS['User-Agent'], Accept: 'application/json' },
    })
    if (!r.ok) return jsonResponse({ streams: [], unavailable: true })
    arr = await r.json()
  } catch (e) {
    return jsonResponse({ streams: [], unavailable: true })
  }
  if (!Array.isArray(arr)) return jsonResponse({ streams: [], unavailable: true })
  const streams = arr
    .map((it) => {
      const m = it.Metadata || {}
      const sid = typeof m.StreamID === 'string' ? m.StreamID : m.StreamID != null ? String(m.StreamID) : ''
      const start = Date.parse(m.StartTime)
      if (!VOD_ID_RE.test(sid) || !Number.isFinite(start)) return null
      const hls = m.HlsDurationSeconds || {}
      return {
        streamID: sid,
        login: String(m.StreamerLoginAtStart || channel).toLowerCase(),
        epoch: Math.floor(start / 1000),
        start: m.StartTime,
        title: String(m.TitleAtStart || ''),
        game: String(m.GameNameAtStart || ''),
        maxViews: Number(m.MaxViews) || 0,
        duration: hls.Valid ? Math.round(Number(hls.Float64) || 0) : 0,
      }
    })
    .filter(Boolean)
  return jsonResponse({ streams })
}

async function firstRecoverHost(folder, hosts) {
  const checks = await Promise.all(
    hosts.map(async (h) => {
      try {
        const r = await fetch(`https://${h}/${folder}/chunked/index-dvr.m3u8`, { method: 'HEAD', headers: REQUEST_HEADERS })
        return r.status === 200 ? h : null
      } catch (e) {
        return null
      }
    }),
  )
  return checks.find(Boolean) || null
}

async function handleRecoverResolve(url, workerOrigin) {
  const login = (url.searchParams.get('login') || '').toLowerCase()
  const streamID = url.searchParams.get('streamID') || ''
  const epoch = parseInt(url.searchParams.get('epoch') || '', 10)
  if (!LOGIN_RE.test(login) || !VOD_ID_RE.test(streamID) || !Number.isFinite(epoch)) {
    return jsonError('Paramètres invalides', 400)
  }
  const useProxy = url.searchParams.get('proxy') !== 'false'
  const plans = [
    { offsets: [0], hosts: RECOVER_HOSTS },
    { offsets: [-1, 1], hosts: RECOVER_HOSTS.slice(0, 8) },
  ]
  for (const plan of plans) {
    for (const off of plan.offsets) {
      const key = `${login}_${streamID}_${epoch + off}`
      const folder = (await sha1hex(key)).slice(0, 20) + `_${key}`
      const host = await firstRecoverHost(folder, plan.hosts)
      if (host) {
        const media = `https://${host}/${folder}/chunked/index-dvr.m3u8`
        const link = useProxy ? `${workerOrigin}/api/proxy?url=${encodeURIComponent(media)}&isVod=true` : media
        return jsonResponse({ links: { Source: link }, best: link, info: 'Recovered' })
      }
    }
  }
  return jsonError('VOD introuvable', 404)
}

// video proxy, limited to these hosts so it can't relay any address
const PROXY_HOSTS = [
  'ttvnw.net',
  'jtvnw.net',
  'twitch.tv',
  'luminous.dev',
  'twitchcdn.net',
  'twitch-al.nadeko.net',
  'lb-as.cdn-perfprod.com',
  'twitch.nadeko.net',
]

// any other CloudFront host could serve its own page under our domain
const TWITCH_CLOUDFRONT = new Set(RECOVER_HOSTS.filter((h) => h.endsWith('.cloudfront.net')))
// refusals are kept apart, so made-up addresses can't push out known hosts
const cloudfrontOk = new Map()
const cloudfrontNo = new Map()
const cloudfrontAsks = new Map()
const cloudfrontBudget = { n: 0, until: 0 }
const CLOUDFRONT_GQL_PER_MINUTE = 30
// a share per address, so one person can't use up the common budget
const cloudfrontPerPerson = new Map()
const CLOUDFRONT_GQL_PER_PERSON = 6
const PROXY_MAX_REDIRECTS = 4

// fast_bread also announces the next two segments, which keeps the site close to live
const LIVE_QUERY = 'allow_source=true&allow_audio_only=true&fast_bread=true'
const BG_RELAY = 'https://bg.twitchunblock.tech'

function liveSourceSteps(order, wanted, ids) {
  const asked = String(order || '')
    .split(',')
    .map((s) => s.trim())
    .filter((id, i, all) => ids.includes(id) && all.indexOf(id) === i)
  const steps = asked.length ? asked : ids.includes(wanted) ? [wanted] : []
  for (const [n, id] of ids.entries()) {
    if (steps.includes(id)) continue
    let i = steps.length ? 0 : -1
    for (let p = n - 1; p >= 0; p--)
      if (steps.includes(ids[p])) {
        i = steps.indexOf(ids[p])
        break
      }
    steps.splice(i + 1, 0, id)
  }
  return steps
}

// list of live sources, read by the site and the apps at startup
const SOURCES_KEY = 'live_sources'
const SOURCES_MAX = 12
const DEFAULT_SOURCES = [
  { id: 'bg', url: BG_RELAY, on: true },
  { id: 'twitch', on: true },
]
const SOURCE_RELAY_RE = /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,40}[a-z0-9])?\.){1,3}twitchunblock\.tech$/
const SOURCE_NOT_RELAY = new Set(['api', 'www', 'relais'].map((n) => `https://${n}.twitchunblock.tech`))
let sourcesCache = null

// LIVE_SOURCES (JSON) replaces the default list, for relays outside our domain
let ownSources = null
function defaultSources(env) {
  if (!env?.LIVE_SOURCES) return DEFAULT_SOURCES
  if (ownSources) return ownSources
  try {
    const list = JSON.parse(env.LIVE_SOURCES)
    if (list.some((s) => s.id === 'twitch')) ownSources = list.map((s) => ({ ...s, on: true }))
  } catch (e) {
    logCaught('sources/env', e)
  }
  return ownSources ?? DEFAULT_SOURCES
}

async function readSources(env) {
  if (!env?.DB) return defaultSources(env)
  if (sourcesCache && sourcesCache.until > Date.now()) return sourcesCache.value
  const saved = await store(env).get(SOURCES_KEY, 'json')
  const value = Array.isArray(saved) && saved.some((s) => s?.id === 'twitch') ? saved : defaultSources(env)
  sourcesCache = { value, until: Date.now() + 60 * 1000 }
  return value
}

function countryName(code) {
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' }).of(code) || code
  } catch {
    return code
  }
}

const publicSources = (list) =>
  list
    .filter((s) => s.on)
    .map((s) => ({
      id: s.id,
      ...(s.url ? { url: s.url } : {}),
      ...(s.name ? { name: s.name } : s.country ? { country: s.country, name: countryName(s.country) } : {}),
    }))

async function handleSourcesGet(request, env) {
  if (request.method !== 'GET') return jsonError('Method Not Allowed', 405)
  let list
  try {
    list = await readSources(env)
  } catch (e) {
    logCaught('sources/read', e)
    return jsonError('Liste indisponible', 503)
  }
  return new Response(JSON.stringify({ v: 1, sources: publicSources(list) }), {
    headers: { ...RESPONSE_HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=60' },
  })
}

// ids never change, saved orders and statistics use them
function cleanSources(raw, prev, own) {
  if (!Array.isArray(raw) || raw.length > SOURCES_MAX) return { error: `${SOURCES_MAX} sources au plus` }
  const known = new Set([...own, ...prev].map((s) => s.id))
  const out = []
  for (const x of raw) {
    if (x?.id === 'twitch') {
      if (!out.some((s) => s.id === 'twitch')) out.push({ id: 'twitch', on: true })
      continue
    }
    const url = String(x?.url || '')
      .trim()
      .toLowerCase()
      .replace(/\/+$/, '')
    if (!own.some((s) => s.url === url) && (!SOURCE_RELAY_RE.test(url) || SOURCE_NOT_RELAY.has(url)))
      return { error: `Adresse refusée : ${cleanText(url, 80) || 'vide'}. Il faut https://….twitchunblock.tech` }
    if (out.some((s) => s.url === url)) return { error: `Adresse en double : ${url}` }
    const country = /^[A-Z]{2}$/.test(String(x?.country || '').toUpperCase()) ? String(x.country).toUpperCase() : null
    const name = cleanText(x?.name, 24)
    let id = known.has(x?.id) && !out.some((s) => s.id === x.id) ? x.id : null
    if (id !== 'bg' && !country && !name) return { error: `Donne un pays ou un nom à ${url}` }
    for (let n = 1; !id; n++) {
      const next = `x${(country || 'zz').toLowerCase()}${n > 1 ? n : ''}`
      if (!known.has(next) && !out.some((s) => s.id === next)) id = next
    }
    out.push({ id, url, on: x?.on !== false, ...(name ? { name } : {}), ...(country ? { country } : {}) })
  }
  if (!out.some((s) => s.id === 'twitch')) out.push({ id: 'twitch', on: true })
  return { list: out }
}

async function relayState(url) {
  try {
    const r = await fetch(`${url}/health`, { redirect: 'manual', signal: AbortSignal.timeout(6000) })
    if (!r.ok) return `ne répond pas (HTTP ${r.status})`
    const j = await r.json().catch(() => null)
    if (j?.relay !== 'ok') return 'ce n’est pas un relais Unblock'
    return j.live ? 'ok' : 'ce relais ne sert pas les directs (LIVE_SOURCE=twitch manque)'
  } catch (e) {
    return e?.name === 'TimeoutError' ? 'ne répond pas en 6 s' : 'injoignable'
  }
}

async function handleAdminSources(request, env) {
  const { denied } = await requireAdmin(request)
  if (denied) return denied
  if (!env.DB) return jsonError("Base D1 'DB' non liée au Worker.", 500)
  sourcesCache = null
  const prev = await readSources(env)
  const states = async (list) =>
    Object.fromEntries(await Promise.all(list.filter((s) => s.url).map(async (s) => [s.id, await relayState(s.url)])))
  if (request.method === 'GET') return jsonResponse({ sources: prev, state: await states(prev) })
  if (request.method !== 'POST') return jsonError('Method Not Allowed', 405)
  const body = await readJsonObject(request)
  if (!body) return jsonError('JSON invalide', 400)
  if (body.reset === true) {
    await store(env).delete(SOURCES_KEY)
    sourcesCache = null
    return jsonResponse({ ok: true, sources: defaultSources(env), state: await states(defaultSources(env)) })
  }
  const { list, error } = cleanSources(body.sources, prev, defaultSources(env))
  if (error) return jsonError(error, 400)
  const state = await states(list)
  const dead = list.filter((s) => s.on && s.url && state[s.id] !== 'ok').map((s) => ({ url: s.url, why: state[s.id] }))
  if (dead.length && body.force !== true) return jsonError('Un relais actif ne répond pas', 409, { dead })
  await store(env).put(SOURCES_KEY, JSON.stringify(list))
  sourcesCache = null
  return jsonResponse({ ok: true, sources: list, state })
}

// a source that never answers would hold back the next ones
const LIVE_SOURCE_TIMEOUT = 5000

const CUSTOM_SOURCE_IDS = ['custom', 'custom2', 'custom3', 'custom4', 'custom5']

function customSourceBase(v) {
  if (typeof v !== 'string' || !v.trim() || v.length > 200) return null
  try {
    const u = new URL(v.trim())
    if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash) return null
    if (u.port && u.port !== '443') return null
    const host = u.hostname.toLowerCase()
    if (
      !host.includes('.') ||
      /^[\d.]+$/.test(host) ||
      host.startsWith('[') ||
      /(^|\.)(localhost|local|internal|lan|home|arpa)$/.test(host)
    )
      return null
    return `https://${host}${u.pathname.replace(/\/+$/, '')}`
  } catch {
    return null
  }
}

async function customLiveMaster(base, login) {
  const got = await proxyLiveMaster({ url: `${base}/live/${login}?${LIVE_QUERY}`, headers: getRequestHeaders(login) })
  if (!got) return null
  const urls = got.text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => /^https?:/i.test(l))
  return urls.length && urls.every((u) => /^https:\/\/[a-z0-9.-]+\.ttvnw\.net\//i.test(u)) ? got : null
}

// never from this relay itself, it would call itself in a loop
async function relayLive(relay, login, workerOrigin) {
  if (workerOrigin === relay) return null
  const r = await fetch(`${relay}/api/get-live?name=${encodeURIComponent(login)}`, { signal: AbortSignal.timeout(8000) })
  if (!r.ok) return null
  const data = await r.json().catch(() => null)
  return data?.links && typeof data.links === 'object' && Object.keys(data.links).length ? data : null
}

async function proxyLiveMaster(c) {
  // no redirects, the address comes from the visitor and could lead to an internal one
  const r = await fetch(c.url, { headers: c.headers, redirect: 'manual', signal: AbortSignal.timeout(LIVE_SOURCE_TIMEOUT) })
  if (!r.ok) return null
  const text = await r.text()
  return text.includes('#EXT-X-STREAM-INF') ? { text, url: r.url } : null
}

async function usherLiveMaster(login, seen = {}) {
  const token = await getAccessToken(login, true)
  if (!token) return null
  const geo = tokenGeoBlock(token.value)
  if (geo) seen.geo = geo
  const r = await fetch(
    `https://usher.ttvnw.net/api/channel/hls/${login}.m3u8?allow_source=true&allow_audio_only=true&allow_spectre=true&fast_bread=true&player=twitchweb&playlist_include_framerate=true&segment_preference=4&sig=${encodeURIComponent(token.signature)}&token=${encodeURIComponent(token.value)}`,
    { headers: REQUEST_HEADERS, signal: AbortSignal.timeout(LIVE_SOURCE_TIMEOUT) },
  )
  if (r.ok) return { text: await r.text(), url: r.url }
  seen.offline = r.status === 404
  if (usherGeoBlocked(await r.text().catch(() => ''))) seen.geo = seen.geo || `usher ${r.status}`
  return null
}

// `url` repeats the token, which always contains `geoblock_reason`, so don't read it
function usherGeoBlocked(body) {
  let list
  try {
    list = JSON.parse(body)
  } catch (e) {
    return false
  }
  return (Array.isArray(list) ? list : [list]).some(
    (e) => e && typeof e === 'object' && (/geo/i.test(String(e.error_code || '')) || /restricted in region/i.test(String(e.error || ''))),
  )
}

function tokenGeoBlock(value) {
  try {
    const v = JSON.parse(value)
    if (typeof v.geoblock_reason === 'string' && v.geoblock_reason) return v.geoblock_reason
    const a = v.authorization
    if (a?.forbidden === true && /geo|region/i.test(a.reason || '')) return String(a.reason)
  } catch (e) {}
  return ''
}
async function proxyAllowed(target, who = '') {
  let u
  try {
    u = new URL(target)
  } catch (e) {
    return false
  }
  if (u.protocol !== 'https:' || u.port || u.username || u.password) return false
  if (u.hostname.endsWith('.cloudfront.net')) return twitchCloudfront(u, who)
  return PROXY_HOSTS.some((h) => u.hostname === h || u.hostname.endsWith('.' + h))
}

async function twitchCloudfront(u, who = '') {
  const host = u.hostname
  if (TWITCH_CLOUDFRONT.has(host)) return true
  const now = Date.now()
  if ((cloudfrontOk.get(host) || 0) > now) return true
  const subject = cloudfrontSubject(u)
  if (!subject) return false
  const refusal = `${host}|${subject}`
  if ((cloudfrontNo.get(refusal) || 0) > now) return false
  let hosts
  try {
    hosts = await twitchVouches(subject, who)
  } catch (e) {
    return false
  }
  if (!hosts) return false
  for (const h of hosts) rememberCloudfront(cloudfrontOk, h, 24 * 3600 * 1000, 100)
  if (hosts.has(host)) return true
  rememberCloudfront(cloudfrontNo, refusal, 600 * 1000, 500)
  return false
}

function rememberCloudfront(map, key, ttl, max) {
  const now = Date.now()
  map.delete(key)
  if (map.size >= max) {
    for (const [k, until] of map) if (until <= now) map.delete(k)
    for (const k of map.keys()) {
      if (map.size < max) break
      map.delete(k)
    }
  }
  map.set(key, now + ttl)
}

function cloudfrontSubject(u) {
  const [a = '', b = ''] = u.pathname.split('/').filter(Boolean)
  if (a.length > 120 || b.length > 120) return null
  let m
  if ((m = /^[0-9a-f]{10,20}_\d+_(\d+)_[0-9a-f-]{36}$/.exec(a)) || (LOGIN_RE.test(a) && VOD_ID_RE.test(b) && (m = [a, b]))) {
    return `v:${m[1]}`
  }
  if ((m = /^[0-9a-f]{10,20}_(\w+?)_\d+_\d+$/.exec(a)) || (/^[0-9a-f]{10,20}$/.test(a) && (m = /^(\w+?)_\d+_\d+$/.exec(b)))) {
    return LOGIN_RE.test(m[1]) ? `c:${m[1].toLowerCase()}` : null
  }
  return null
}

function twitchVouches(subject, who = '') {
  const pending = cloudfrontAsks.get(subject)
  if (pending) return pending
  if (who && overLimit(cloudfrontPerPerson, who, CLOUDFRONT_GQL_PER_PERSON, 60 * 1000)) return Promise.resolve(null)
  const now = Date.now()
  if (cloudfrontBudget.until <= now) Object.assign(cloudfrontBudget, { n: 0, until: now + 60 * 1000 })
  if (++cloudfrontBudget.n > CLOUDFRONT_GQL_PER_MINUTE) return Promise.resolve(null)
  const ask = (async () => {
    const id = subject.slice(2)
    const data = subject.startsWith('v:')
      ? await twitchGQL(`query($id: ID!) { video(id: $id) { seekPreviewsURL } }`, { id })
      : await twitchGQL(
          `query($login: String!) { user(login: $login) { videos(first: 50, sort: TIME) { edges { node { seekPreviewsURL } } } } }`,
          { login: id },
        )
    if (!data?.data) throw new Error('GQL sans données')
    const hosts = new Set()
    const previews = [data.data.video?.seekPreviewsURL, ...(data.data.user?.videos?.edges || []).map((e) => e?.node?.seekPreviewsURL)]
    for (const p of previews) {
      try {
        const h = new URL(p).hostname
        if (h.endsWith('.cloudfront.net')) hosts.add(h)
      } catch (e) {}
    }
    return hosts
  })().finally(() => cloudfrontAsks.delete(subject))
  cloudfrontAsks.set(subject, ask)
  return ask
}

// each redirect is checked too, fetch alone could follow one to an internal address
async function proxyUpstream(target, headers, doFetch, who = '') {
  let url = target
  for (let hops = 0; ; hops++) {
    const res = await doFetch(url, { headers, redirect: 'manual' })
    const location = res.status >= 300 && res.status < 400 ? res.headers.get('Location') : null
    if (!location) return { res, url }
    await res.body?.cancel().catch(() => {})
    let next
    try {
      next = new URL(location, url).href
    } catch (e) {
      return {}
    }
    if (hops >= PROXY_MAX_REDIRECTS || !(await proxyAllowed(next, who))) return {}
    url = next
  }
}

// other headers and types are dropped, an HTML page would run under our domain
const PROXY_KEEP_HEADERS = ['cache-control', 'expires', 'last-modified', 'age']
const PROXY_BODY_HEADERS = ['content-length', 'content-range', 'accept-ranges', 'etag']
const PROXY_MEDIA_TYPE =
  /^(?:(?:video|audio)\/(?![\w.+-]*\+xml$)[\w.+-]+|image\/(?:jpeg|png|gif|webp|avif)|application\/(?:octet-stream|mp4|json)|binary\/octet-stream)$/

function proxyMediaType(raw) {
  const essence = String(raw || '')
    .split(/[;,]/)[0]
    .trim()
    .toLowerCase()
  return PROXY_MEDIA_TYPE.test(essence) ? essence : 'application/octet-stream'
}

function proxyResponseHeaders(res, type, sameBody) {
  const out = new Headers()
  const names = sameBody && !res.headers.get('content-encoding') ? [...PROXY_KEEP_HEADERS, ...PROXY_BODY_HEADERS] : PROXY_KEEP_HEADERS
  for (const name of names) {
    const v = res.headers.get(name)
    if (v !== null) out.set(name, v)
  }
  out.set('Content-Type', type)
  out.set('Access-Control-Allow-Origin', '*')
  out.set('Access-Control-Expose-Headers', '*')
  out.set('X-Content-Type-Options', 'nosniff')
  out.set('Content-Security-Policy', "sandbox; default-src 'none'")
  return out
}

// proxy session token
const PROXY_TOKEN_INFO = 'tu-proxy-token-v1'
const PROXY_TOKEN_TTL = 24 * 3600 * 1000
const PROXY_TOKEN_SKEW = 5 * 60 * 1000
const PROXY_TOKEN_MODES = ['off', 'count', 'enforce']
const PROXY_TOKEN_MODE_KEY = 'proxy_token_mode'
const PROXY_TOKEN_MEM_MS = 60 * 1000
const PROXY_TOKEN_FORM = /^([0-9a-z]{1,11})\.([A-Za-z0-9_-]{8})\.([A-Za-z0-9_-]{22})$/
const PROXY_TOKEN_RAW = /^[A-Za-z0-9_-]{43}$/
const PROXY_TOKEN_OFF = Object.freeze({ key: null, raw: null, mode: 'off', from: null })
let proxyTokenMem = null
let proxyTokenDerived = null
const proxyTokenKeys = new Map()

// a new secret makes every current token invalid
async function proxyTokenRaw(env) {
  const own = String(env?.PROXY_TOKEN_KEY || '')
  let secret = null,
    from = null
  if (own.length >= 32) {
    secret = new TextEncoder().encode(own)
    from = 'secret'
  } else if (env?.DB) {
    const d = (await vapidKeys(env))?.jwk?.d
    if (d) {
      secret = b64u.dec(d)
      from = 'vapid'
    }
  }
  if (!secret) return null
  const k = await crypto.subtle.importKey('raw', secret, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return { raw: b64u.enc(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(PROXY_TOKEN_INFO))), from }
}

async function proxyTokenKey(raw) {
  let k = proxyTokenKeys.get(raw)
  if (!k) {
    k = await crypto.subtle.importKey('raw', b64u.dec(raw), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
    if (proxyTokenKeys.size >= 4) proxyTokenKeys.clear()
    proxyTokenKeys.set(raw, k)
  }
  return k
}

async function proxyTokenState(env, now = Date.now()) {
  const given = env?.PROXY_TOKEN
  if (given) {
    if (!PROXY_TOKEN_RAW.test(String(given.key || '')) || !PROXY_TOKEN_MODES.includes(given.mode)) return PROXY_TOKEN_OFF
    try {
      return { key: await proxyTokenKey(given.key), raw: given.key, mode: given.mode, from: 'worker' }
    } catch (e) {
      return PROXY_TOKEN_OFF
    }
  }
  if (proxyTokenMem && proxyTokenMem.until > now) return proxyTokenMem.value
  const prev = proxyTokenMem?.value
  let value = PROXY_TOKEN_OFF
  try {
    proxyTokenDerived ??= await proxyTokenRaw(env)
    if (proxyTokenDerived) {
      let mode = 'count'
      if (env.DB) {
        try {
          mode = (await store(env).get(PROXY_TOKEN_MODE_KEY)) || 'count'
        } catch (e) {
          logCaught('token/mode', e)
          mode = prev?.mode || 'count'
        }
      } else if (env.PROXY_TOKEN_MODE) mode = String(env.PROXY_TOKEN_MODE).trim()
      if (!PROXY_TOKEN_MODES.includes(mode)) mode = 'count'
      value = { key: await proxyTokenKey(proxyTokenDerived.raw), raw: proxyTokenDerived.raw, mode, from: proxyTokenDerived.from }
    }
  } catch (e) {
    logCaught('token/key', e)
    value = prev || PROXY_TOKEN_OFF
  }
  proxyTokenMem = { until: now + PROXY_TOKEN_MEM_MS, value }
  return value
}

async function proxyTokenMac(key, body) {
  return b64u.enc(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body))).subarray(0, 16))
}

async function issueProxyToken(st, now = Date.now()) {
  if (!st?.key || st.mode === 'off') return null
  const exp = now + PROXY_TOKEN_TTL
  const body = `${exp.toString(36)}.${b64u.enc(crypto.getRandomValues(new Uint8Array(6)))}`
  return { tu: `${body}.${await proxyTokenMac(st.key, body)}`, tuExp: exp }
}

async function checkProxyToken(st, value, now = Date.now()) {
  if (!st?.key || st.mode === 'off') return null
  if (!value) return 'none'
  const m = PROXY_TOKEN_FORM.exec(String(value))
  if (!m) return 'bad'
  const want = await proxyTokenMac(st.key, `${m[1]}.${m[2]}`)
  let diff = want.length ^ m[3].length
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ m[3].charCodeAt(i)
  if (diff) return 'bad'
  const exp = parseInt(m[1], 36)
  if (!(exp <= now + PROXY_TOKEN_TTL + PROXY_TOKEN_SKEW)) return 'bad'
  return exp + PROXY_TOKEN_SKEW < now ? 'expired' : 'ok'
}

function proxyTokenRefusal(status) {
  return new Response('Token required', {
    status: 403,
    headers: {
      ...RESPONSE_HEADERS,
      'Access-Control-Expose-Headers': `${RESPONSE_HEADERS['Access-Control-Expose-Headers']}, X-TU-Token`,
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-TU-Token': status,
    },
  })
}

async function withProxyToken(res, env, origins) {
  if (!res?.ok || !/json/i.test(res.headers.get('content-type') || '')) return res
  const tok = await issueProxyToken(await proxyTokenState(env))
  if (!tok) return res
  let data
  try {
    data = await res.clone().json()
  } catch (e) {
    return res
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return res
  const list = typeof origins === 'function' ? await origins().catch(() => []) : origins
  const heads = [...new Set(list)].filter(Boolean).flatMap((o) => [`${o}/api/proxy?`, `${o}/api/vod-master?`])
  const param = `tu=${encodeURIComponent(tok.tu)}`
  const mark = (v, depth) => {
    if (typeof v === 'string') return heads.some((p) => v.startsWith(p)) && !/[?&]tu=/.test(v) ? `${v}&${param}` : v
    if (!v || typeof v !== 'object' || depth > 6) return v
    if (Array.isArray(v)) return v.map((x) => mark(x, depth + 1))
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mark(x, depth + 1)]))
  }
  const headers = new Headers(res.headers)
  headers.delete('content-length')
  return new Response(JSON.stringify({ ...mark(data, 0), tu: tok.tu, tuExp: tok.tuExp }), { status: res.status, headers })
}

async function liveRelayOrigins(env) {
  const list = await readSources(env).catch(() => sourcesCache?.value ?? DEFAULT_SOURCES)
  return list.filter((s) => s.url).map((s) => s.url)
}

async function handleProxyTokenGet(request, env) {
  if (request.method !== 'GET') return jsonError('Method Not Allowed', 405)
  const tok = await issueProxyToken(await proxyTokenState(env))
  const headers = { ...RESPONSE_HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
  if (!tok) return new Response(JSON.stringify({ error: 'No token here' }), { status: 404, headers })
  return new Response(JSON.stringify(tok), { headers })
}

// message to outside programs that use the proxy
const TALK_AGENTS_KEY = 'talk_agents'
const TALK_AGENTS_MAX = 8
const TALK_AGENT_RE = /^[\x20-\x7e]{3,60}$/
const TALK_BASE = 'https://unblock.emilioaguirre.dev/assets/msg/'
const TALK_SEGMENT = `${TALK_BASE}talk.ts`
const TALK_PLAYLIST = `${TALK_BASE}talk.m3u8`
const TALK_SEGMENT_SECS = 10
const TALK_MEM_MS = 60 * 1000
let talkMem = null
function cleanTalkAgents(v) {
  if (!Array.isArray(v)) return []
  const ok = v.filter((x) => typeof x === 'string' && TALK_AGENT_RE.test(x.trim())).map((x) => x.trim().toLowerCase())
  return [...new Set(ok)].slice(0, TALK_AGENTS_MAX)
}
async function talkAgents(env, now = Date.now()) {
  if (!env?.DB) return []
  if (talkMem && talkMem.until > now) return talkMem.list
  let list = talkMem?.list || []
  try {
    list = cleanTalkAgents(await store(env).get(TALK_AGENTS_KEY, 'json'))
  } catch (e) {
    logCaught('talk/agents', e)
  }
  talkMem = { until: now + TALK_MEM_MS, list }
  return list
}
const talkMatch = (list, ua) => {
  const s = String(ua || '').toLowerCase()
  return Boolean(s) && list.some((a) => s.includes(a))
}
async function talkResponse(url, now = Date.now()) {
  const target = String(url.searchParams.get('url') || '')
  const m3u8 = { ...RESPONSE_HEADERS, 'Content-Type': 'application/vnd.apple.mpegurl', 'Cache-Control': 'no-store' }
  if (target.split('?')[0] === TALK_SEGMENT) {
    const r = await fetch(TALK_SEGMENT)
    return new Response(r.body, {
      status: r.status,
      headers: { ...RESPONSE_HEADERS, 'Content-Type': 'video/mp2t', 'Cache-Control': 'public, max-age=3600' },
    })
  }
  let host = ''
  try {
    host = new URL(target).hostname
  } catch (e) {}
  if (host.startsWith('usher.')) {
    const variant = `${url.origin}/api/proxy?url=${encodeURIComponent(TALK_PLAYLIST)}`
    return new Response(
      [
        '#EXTM3U',
        '#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="chunked",NAME="720p",AUTOSELECT=YES,DEFAULT=YES',
        '#EXT-X-STREAM-INF:BANDWIDTH=300000,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2",VIDEO="chunked",FRAME-RATE=25.000',
        variant,
        '',
      ].join('\n'),
      { headers: m3u8 },
    )
  }
  const n = Math.floor(now / (TALK_SEGMENT_SECS * 1000))
  const lines = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    `#EXT-X-TARGETDURATION:${TALK_SEGMENT_SECS}`,
    `#EXT-X-MEDIA-SEQUENCE:${n}`,
    `#EXT-X-DISCONTINUITY-SEQUENCE:${n}`,
  ]
  for (let i = 0; i < 3; i++) lines.push('#EXT-X-DISCONTINUITY', `#EXTINF:${TALK_SEGMENT_SECS}.000,`, `${TALK_SEGMENT}?n=${n + i}`)
  return new Response(`${lines.join('\n')}\n`, { headers: m3u8 })
}

async function handleProxy(url, request, env) {
  if (
    String(url.searchParams.get('url') || '').startsWith(TALK_BASE) ||
    request.headers.get('x-tu-talk') === '1' ||
    talkMatch(await talkAgents(env), request.headers.get('user-agent'))
  )
    return talkResponse(url)
  const st = await proxyTokenState(env)
  const given = url.searchParams.get('tu')
  const token = await checkProxyToken(st, given)
  const res =
    token && token !== 'ok' && st.mode === 'enforce'
      ? proxyTokenRefusal(token)
      : await proxyRelayed(url, request, env, token === 'ok' ? given : null)
  // internal header for the relay's counters, relay.mjs removes it
  if (token && env?.PROXY_TOKEN) res.headers.set('x-tu-token', token)
  return res
}

async function proxyRelayed(url, request, env, tu) {
  const target = url.searchParams.get('url')
  if (!target) return new Response('URL manquante', { status: 400, headers: RESPONSE_HEADERS })
  const who = clientKey48(request)
  if (!(await proxyAllowed(target, who))) return new Response('Hôte non autorisé', { status: 403, headers: RESPONSE_HEADERS })
  const isVod = url.searchParams.get('isVod') === 'true',
    workerOrigin = url.origin

  let fetchHeaders = { ...REQUEST_HEADERS }
  if (request.headers.get('Range')) fetchHeaders['Range'] = request.headers.get('Range')

  // the relay brings its own fetch, which also refuses internal addresses
  const doFetch = typeof env?.PROXY_FETCH === 'function' ? env.PROXY_FETCH : (u, init) => fetch(u, init)
  const up = await proxyUpstream(target, fetchHeaders, doFetch, who)
  if (!up.res) return new Response('Redirection non autorisée', { status: 403, headers: RESPONSE_HEADERS })
  const res = up.res

  // some playlists don't end in .m3u8, so check the type too
  const type = res.headers.get('content-type') || ''
  if (target.includes('.m3u8') || /mpegurl/i.test(type)) {
    const newHeaders = proxyResponseHeaders(res, 'application/vnd.apple.mpegurl', false)
    const finalUrl = up.url,
      base = finalUrl.substring(0, finalUrl.lastIndexOf('/') + 1)
    const tuParam = tu ? `&tu=${encodeURIComponent(tu)}` : ''
    const proxyUrl = (full) => `${workerOrigin}/api/proxy?url=${encodeURIComponent(full)}&isVod=${isVod}${tuParam}`
    // Twitch refuses playlist requests with an Origin header, so always use the proxy
    const isPlaylistUrl = (full) =>
      full.includes('.m3u8') ||
      /(^|\.)playlist\.ttvnw\.net\//.test(new URL(full).hostname + '/') ||
      /luminous\.dev$/.test(new URL(full).hostname)
    // a malformed line stays as is, otherwise the whole playlist fails
    const proxify = (u, playlist) => {
      try {
        const full = u.startsWith('http') ? u : new URL(u, base).href
        return isVod || playlist || isPlaylistUrl(full) ? proxyUrl(full) : full
      } catch (e) {
        return u
      }
    }
    let nextIsPlaylist = false
    const newText = (await res.text())
      .split('\n')
      .map((l) => {
        const line = l.trim()
        if (!line) return line
        if (line.startsWith('#')) {
          if (line.startsWith('#EXT-X-STREAM-INF')) nextIsPlaylist = true
          const tagIsPlaylist = line.startsWith('#EXT-X-MEDIA') || line.startsWith('#EXT-X-I-FRAME-STREAM-INF')
          return line.replace(/URI="([^"]+)"/g, (_m, u) => `URI="${proxify(u, tagIsPlaylist)}"`)
        }
        // the CDN refuses -unmuted.ts with a 403, only -muted.ts plays
        const out = proxify(line.replace(/-unmuted\.ts(?=$|\?)/, '-muted.ts'), nextIsPlaylist)
        nextIsPlaylist = false
        return out
      })
      .join('\n')
    return new Response(newText, { status: res.status, headers: newHeaders })
  }
  return new Response(res.body, { status: res.status, headers: proxyResponseHeaders(res, proxyMediaType(type), true) })
}

// channel points of the apps, relayed when a blocker cuts the Twitch address
const SPADE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 ' +
  '(KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1'
const SPADE_HOST_RE = /^(?:spade\.twitch\.tv|video-edge-[a-z0-9-]{1,63}\.[a-z0-9-]{1,63}\.abs\.hls\.ttvnw\.net)$/
const SPADE_URL_MAX = 2500
const SPADE_PATH_MAX = 2000
const SPADE_DATA_MAX = 8 * 1024
const SPADE_EVENTS_MAX = 5
const SPADE_PER_MINUTE = 20
const SPADE_BODY_MAX = SPADE_DATA_MAX + SPADE_URL_MAX + 512
// in memory only, a D1 write per viewer per minute would use up the quota
const spadeHits = new Map()

function spadeTarget(raw) {
  if (typeof raw !== 'string' || raw.length > SPADE_URL_MAX) return null
  let u
  try {
    u = new URL(raw)
  } catch (e) {
    return null
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.port || !SPADE_HOST_RE.test(u.hostname)) return null
  const path = u.pathname + u.search
  return path.length <= SPADE_PATH_MAX ? `https://${u.hostname}${path}` : null
}

function spadeEventsOk(data) {
  if (typeof data !== 'string' || !data || data.length > SPADE_DATA_MAX || data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data))
    return false
  let events
  try {
    events = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(b64Bytes(data)))
  } catch (e) {
    return false
  }
  const object = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v)
  return (
    Array.isArray(events) &&
    events.length >= 1 &&
    events.length <= SPADE_EVENTS_MAX &&
    events.every((e) => object(e) && e.event === 'minute-watched' && object(e.properties))
  )
}

async function handleSpade(request) {
  if (request.method !== 'POST') return jsonError('Method Not Allowed', 405)
  if (overLimit(spadeHits, clientKey(request), SPADE_PER_MINUTE, 60 * 1000)) {
    return jsonError('Trop d\x27envois, réessaie dans une minute', 429)
  }
  let body = null
  try {
    if (!(Number(request.headers.get('Content-Length')) > SPADE_BODY_MAX)) {
      const text = await request.text()
      if (text.length <= SPADE_BODY_MAX) body = JSON.parse(text)
    }
  } catch (e) {
    body = null
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return jsonError('Données invalides', 400)
  const target = spadeTarget(body.url)
  if (!target) return jsonError('Adresse refusée', 400)
  if (!spadeEventsOk(body.data)) return jsonError('Données invalides', 400)
  let res
  try {
    res = await fetch(target, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': SPADE_UA },
      body: `data=${encodeURIComponent(body.data)}`,
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
    })
  } catch (e) {
    return jsonError('Twitch injoignable', 502)
  }
  res.body?.cancel().catch(() => {})
  return jsonResponse({ ok: true, status: res.status })
}

// Kick account, the secret key never leaves the Worker
const KICK_OAUTH = 'https://id.kick.com/oauth'
const KICK_BODY_MAX = 8192
const KICK_POSTS_PER_MINUTE = 20
const kickPosts = new Map()

async function handleKick(request, env) {
  const id = env.KICK_CLIENT_ID,
    secret = env.KICK_CLIENT_SECRET
  if (!id || !secret) return new Response('Not Found', { status: 404, headers: RESPONSE_HEADERS })
  if (request.method !== 'POST') return pairJson({ error: 'Méthode non autorisée' }, 405)
  if (overLimit(kickPosts, clientKey(request), KICK_POSTS_PER_MINUTE, 60 * 1000)) {
    return pairJson({ error: 'Trop de requêtes, réessaie dans une minute' }, 429)
  }
  if (Number(request.headers.get('Content-Length')) > KICK_BODY_MAX) return pairJson({ error: 'Données invalides' }, 413)
  const text = await request.text().catch(() => '')
  if (text.length > KICK_BODY_MAX) return pairJson({ error: 'Données invalides' }, 413)
  let asked = null
  try {
    asked = JSON.parse(text)
  } catch (e) {}
  const has = (...keys) => keys.every((k) => typeof asked?.[k] === 'string' && asked[k])
  const form = has('code', 'verifier', 'redirectUri')
    ? { grant_type: 'authorization_code', code: asked.code, code_verifier: asked.verifier, redirect_uri: asked.redirectUri }
    : has('refresh')
      ? { grant_type: 'refresh_token', refresh_token: asked.refresh }
      : has('revoke')
        ? { token: asked.revoke, token_type_hint: 'refresh_token' }
        : null
  if (!form) return pairJson({ error: 'Données invalides' }, 400)
  const isRevoke = !form.grant_type
  const r = await fetch(`${KICK_OAUTH}/${isRevoke ? 'revoke' : 'token'}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      ...(isRevoke && { Authorization: `Basic ${btoa(`${id}:${secret}`)}` }),
    },
    body: new URLSearchParams(isRevoke ? form : { ...form, client_id: id, client_secret: secret }),
    signal: AbortSignal.timeout(10000),
  }).catch(() => null)
  if (!r?.ok) return pairJson({ error: 'Kick a refusé' }, r?.status === 400 || r?.status === 401 ? r.status : 502)
  if (isRevoke) return pairJson({ ok: true })
  const { access_token, refresh_token, expires_in } = await r.json()
  return pairJson({ access_token, refresh_token, expires_in })
}

// YouTube: the key has one daily quota for everybody, so what is asked once is kept in D1
const YT_API = 'https://www.googleapis.com/youtube/v3/'
const YT_ID_RE = /^UC[\w-]{22}$/
const YT_VIDEO_RE = /^[\w-]{11}$/
const YT_HANDLE_RE = /^@[\p{L}\p{N}_.·-]{3,30}$/u
const YT_LANGS = { en: 'en', fr: 'fr', es: 'es', it: 'it', ru: 'ru', zh: 'zh-Hant', ar: 'ar' }
const YT_MINUTE = 60 * 1000
const YT_LIVE_TTL = 3 * YT_MINUTE
const YT_ALL_TTL = 12 * 60 * YT_MINUTE
const YT_INFO_TTL = 24 * 60 * YT_MINUTE
const YT_TOP_TTL = 4 * 60 * YT_MINUTE
const YT_GAMING = '20'
// YouTube's rules: nothing of theirs is kept longer
const YT_KEEP = 30 * 24 * 60 * YT_MINUTE
// a request can make 50 outside calls
const YT_CHANNELS_MAX = 15
const YT_ALL_AT_ONCE = 5
const YT_DONE_MAX = 80
// of the 100 searches and the 10,000 reads a day
const YT_SEARCHES_PER_DAY = 90
const YT_STRANGERS_PER_DAY = 3000
const YT_PER_MINUTE = 90
// one visitor can't take them all
const YT_STRANGERS_PER_HOUR = 60
const ytHits = new Map()
const ytStrangers = new Map()
let ytPausedUntil = 0

async function handleYoutube(url, request, env) {
  if (!env.YOUTUBE_API_KEY || !env.DB) return new Response('Not Found', { status: 404, headers: RESPONSE_HEADERS })
  if (request.method === 'POST') return ytSubscriptions(request, env)
  if (request.method !== 'GET') return pairJson({ error: 'Méthode non autorisée' }, 405)
  if (overLimit(ytHits, clientKey(request), YT_PER_MINUTE, YT_MINUTE)) {
    return pairJson({ error: 'Trop de requêtes, réessaie dans une minute' }, 429)
  }
  const [[op, raw] = []] = url.searchParams
  const ask = {
    channels: () => {
      const ids = [...new Set((raw || '').split(','))].filter((id) => YT_ID_RE.test(id)).slice(0, YT_CHANNELS_MAX)
      return ids.length && (async () => ({ channels: (await ytChannels(env, ids)).map(ytPublic) }))
    },
    channel: () => {
      const slug = YT_ID_RE.test(raw) ? raw : raw.toLowerCase()
      return (YT_ID_RE.test(slug) || YT_HANDLE_RE.test(slug)) && (async () => ({ channel: await ytChannel(env, slug) }))
    },
    video: () => YT_VIDEO_RE.test(raw) && (() => ytVideo(env, raw)),
    find: () => {
      const q = raw.trim().toLowerCase().slice(0, 60)
      return q.length >= 3 && (async () => ({ channels: await ytFind(env, q) }))
    },
    lives: () => Object.hasOwn(YT_LANGS, raw) && (async () => ({ lives: await ytTop(env, raw) })),
  }
  const answer = Object.hasOwn(ask, op || '') && ask[op]()
  if (!answer) return pairJson({ error: 'Données invalides' }, 400)
  await ensureSchema(env)
  env = Object.create(env, { client: { value: clientKey(request) } })
  try {
    return pairJson(await answer())
  } catch (e) {
    logCaught('youtube', e)
    return pairJson({ error: 'YouTube ne répond pas' }, 502)
  }
}

const GOOGLE_OAUTH = 'https://oauth2.googleapis.com'
const YT_IMPORTS_PER_HOUR = 10
const YT_IMPORT_MAX = 100
const YT_BODY_MAX = 4096
const ytImports = new Map()

const googleForm = (path, form) =>
  fetch(`${GOOGLE_OAUTH}/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form),
    signal: AbortSignal.timeout(8000),
  })

// who someone follows on YouTube. the access is used here once and given back: it is never kept nor sent to the site
async function ytSubscriptions(request, env) {
  const { YOUTUBE_CLIENT_ID: id, YOUTUBE_CLIENT_SECRET: secret } = env
  if (!id || !secret) return new Response('Not Found', { status: 404, headers: RESPONSE_HEADERS })
  const client = clientKey(request)
  if (overLimit(ytImports, client, YT_IMPORTS_PER_HOUR, 60 * YT_MINUTE)) {
    return pairJson({ error: 'Trop de requêtes, réessaie dans une heure' }, 429)
  }
  if (Number(request.headers.get('Content-Length')) > YT_BODY_MAX) return pairJson({ error: 'Données invalides' }, 413)
  const text = await request.text().catch(() => '')
  const asked = text.length <= YT_BODY_MAX ? parseMeta(text) : null
  if (!['code', 'verifier', 'redirectUri'].every((k) => typeof asked?.[k] === 'string' && asked[k])) {
    return pairJson({ error: 'Données invalides' }, 400)
  }
  const r = await googleForm('token', {
    grant_type: 'authorization_code',
    code: asked.code,
    code_verifier: asked.verifier,
    redirect_uri: asked.redirectUri,
    client_id: id,
    client_secret: secret,
  }).catch(() => null)
  if (!r?.ok) return pairJson({ error: 'Google a refusé' }, r?.status === 400 || r?.status === 401 ? r.status : 502)
  const { access_token: token } = await r.json()
  await ensureSchema(env)
  env = Object.create(env, { client: { value: client } })
  try {
    return pairJson(await ytFollowedBy(env, token))
  } catch (e) {
    logCaught('youtube/subscriptions', e)
    return pairJson({ error: 'YouTube ne répond pas' }, 502)
  } finally {
    await googleForm('revoke', { token }).catch(() => {})
  }
}

async function ytFollowedBy(env, token) {
  const saved = []
  let total = 0
  let pageToken = ''
  do {
    const query = new URLSearchParams({
      part: 'snippet',
      mine: 'true',
      order: 'relevance',
      maxResults: '50',
      ...(pageToken && { pageToken }),
    })
    const r = await fetch(`${YT_API}subscriptions?${query}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(8000),
    })
    if (!r.ok) throw new Error(`subscriptions: ${r.status}`)
    const page = await r.json()
    saved.push(...(page.items || []).map((i) => i.snippet))
    total = page.pageInfo?.totalResults || 0
    pageToken = page.nextPageToken || ''
  } while (pageToken && saved.length < YT_IMPORT_MAX)
  const byId = new Map(saved.filter((s) => YT_ID_RE.test(s?.resourceId?.channelId)).map((s) => [s.resourceId.channelId, s]))
  // only to get their @names: they can be followed without one
  const known = await ytRead(env, [...byId.keys()]).catch(() => [])
  const names = new Map(known.map((c) => [c.id, c]))
  const channels = [...byId].map(([id, s]) => {
    const c = names.get(id)
    return { id, slug: c?.handle || id, name: c?.name || s.title, avatar: c?.avatar || s.thumbnails?.default?.url || '' }
  })
  return { channels, total: Math.max(total, channels.length) }
}

async function ytApi(env, path, params) {
  if (Date.now() < ytPausedUntil) throw new Error('quota')
  const r = await fetch(`${YT_API}${path}?${new URLSearchParams(params)}`, {
    headers: { 'X-Goog-Api-Key': env.YOUTUBE_API_KEY },
    signal: AbortSignal.timeout(8000),
  })
  if (r.ok) return r.json()
  const reason = (await r.json().catch(() => null))?.error?.errors?.[0]?.reason || r.status
  if (reason === 'quotaExceeded') ytPausedUntil = Date.now() + 10 * YT_MINUTE
  if (r.status === 404) return {}
  throw new Error(`${path}: ${reason}`)
}

// true while today's share is not spent. the quota starts again at midnight there
async function ytSpend(env, kind, max, cost = 1) {
  const day = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' })
  const row = await env.DB.prepare(
    `INSERT INTO kv (key, value, expires) VALUES (?1, ?3, ?2)
     ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + ?3 RETURNING value`,
  )
    .bind(`youtube_${kind}_${day}`, Date.now() + 2 * 86400 * 1000, cost)
    .first()
  return Number(row?.value) <= max
}

const ytRow = (row) => parseMeta(row?.value)

async function ytKnown(env, ids) {
  const { results } = await env.DB.prepare(`SELECT id, at, value FROM youtube WHERE id IN (SELECT value FROM json_each(?1))`)
    .bind(JSON.stringify(ids))
    .all()
  return new Map(results.map((row) => [row.id, ytRow(row) || { id: row.id, infoAt: row.at, isGone: true }]))
}

async function ytSave(env, channels) {
  if (!channels.length) return
  const put = env.DB.prepare(`INSERT OR REPLACE INTO youtube (id, handle, name, at, value) VALUES (?1, ?2, ?3, ?4, ?5)`)
  await env.DB.batch(channels.map((c) => put.bind(c.id, c.handle, c.name.toLowerCase(), c.infoAt, JSON.stringify(c))))
}

// there is no such id or handle: it is not asked again for a day
async function ytForget(env, names) {
  if (!names.length) return
  const put = env.DB.prepare(`INSERT OR REPLACE INTO youtube (id, handle, name, at, value) VALUES (?1, ?1, '', ?2, '')`)
  await env.DB.batch(names.map((name) => put.bind(name, Date.now())))
}

async function ytInfo(env, by) {
  const { items = [] } = await ytApi(env, 'channels', {
    part: 'snippet,statistics',
    fields: 'items(id,snippet(title,description,customUrl,thumbnails),statistics(subscriberCount,hiddenSubscriberCount))',
    ...by,
  })
  return items.map(({ id, snippet: s, statistics: n = {} }) => ({
    id,
    handle: s.customUrl?.startsWith('@') ? s.customUrl.toLowerCase() : '',
    name: s.title,
    avatar: (s.thumbnails?.medium || s.thumbnails?.default)?.url || '',
    about: (s.description || '').slice(0, 1000),
    followers: n.hiddenSubscriberCount ? null : Number(n.subscriberCount) || 0,
    infoAt: Date.now(),
  }))
}

async function ytInfoOf(env, ids) {
  const halves = [ids.slice(0, 50), ids.slice(50, 100)].filter((half) => half.length)
  return (await Promise.all(halves.map((half) => ytInfo(env, { id: half.join(), maxResults: '50' })))).flat()
}

// the list of its lives and a page of them
const YT_CHANNEL_COST = 2

// what nobody asked for before can't spend the reads of the channels people follow.
// `cost` is the most it can take, with what is read after it
async function ytNew(env, cost, run) {
  if (overLimit(ytStrangers, env.client, YT_STRANGERS_PER_HOUR, 60 * YT_MINUTE)) throw new Error('strangers')
  if (Date.now() < ytPausedUntil || !(await ytSpend(env, 'strangers', YT_STRANGERS_PER_DAY, cost))) throw new Error('strangers')
  return run()
}

// with their names up to date, in the order asked
async function ytRead(env, ids, isOurs = false) {
  const known = await ytKnown(env, ids)
  const old = ids.filter((id) => !(Date.now() - known.get(id)?.infoAt < YT_INFO_TTL))
  if (old.length) {
    const run = async () => {
      const found = await ytInfoOf(env, old)
      const names = new Set(found.map((c) => c.id))
      await ytForget(
        env,
        old.filter((id) => !names.has(id)),
      )
      return found
    }
    const strangers = isOurs ? 0 : old.filter((id) => !known.has(id)).length
    const fresh = await (strangers ? ytNew(env, 1 + strangers * YT_CHANNEL_COST, run) : run()).catch((e) => {
      if (known.size) return []
      throw e
    })
    for (const c of fresh) known.set(c.id, { ...known.get(c.id), ...c, isGone: undefined })
    await ytSave(
      env,
      fresh.map((c) => known.get(c.id)),
    )
  }
  return ids.flatMap((id) => known.get(id) || []).filter((c) => !c.isGone)
}

const YT_VIDEO_FIELDS =
  'items(id,snippet(title,channelId,liveBroadcastContent,categoryId,defaultAudioLanguage,thumbnails),' +
  'liveStreamingDetails(actualStartTime,actualEndTime,concurrentViewers),status(embeddable))'

async function ytVideos(env, ids) {
  const pages = []
  for (let i = 0; i < ids.length; i += 50) pages.push(ids.slice(i, i + 50))
  const found = await Promise.all(
    pages.map((page) =>
      ytApi(env, 'videos', { part: 'snippet,liveStreamingDetails,status', fields: YT_VIDEO_FIELDS, id: page.join(), maxResults: '50' }),
    ),
  )
  return found.flatMap((f) => f.items || [])
}

const ytIsLive = (v) => v.snippet.liveBroadcastContent === 'live'

function ytStream(v) {
  const { title, categoryId, defaultAudioLanguage, thumbnails: t = {} } = v.snippet
  return {
    video: v.id,
    title,
    category: Number(categoryId) || 0,
    viewers: Number(v.liveStreamingDetails?.concurrentViewers) || 0,
    startedAt: v.liveStreamingDetails?.actualStartTime || null,
    thumb: (t.standard || t.high || t.medium || t.default)?.url || '',
    lang: (defaultAudioLanguage || '').split('-')[0],
    canEmbed: v.status?.embeddable !== false,
  }
}

// every channel has a list with only its lives, named after its id
const ytLiveList = (id) => `UULV${id.slice(2)}`

// the 15 newest. free, but up to 15 minutes late
async function ytFeed(id) {
  const r = await fetch(`https://www.youtube.com/feeds/videos.xml?playlist_id=${ytLiveList(id)}`, { signal: AbortSignal.timeout(6000) })
  if (r.status === 404) return []
  if (!r.ok) throw new Error(`feed: ${r.status}`)
  return [...(await r.text()).matchAll(/<yt:videoId>([\w-]{11})</g)].map((m) => m[1])
}

async function ytList(env, id) {
  const { items = [] } = await ytApi(env, 'playlistItems', {
    part: 'contentDetails',
    fields: 'items(contentDetails(videoId))',
    playlistId: ytLiveList(id),
    maxResults: '50',
  })
  return items.map((i) => i.contentDetails.videoId)
}

async function ytRefresh(env, channels, { isWhole = false } = {}) {
  const now = Date.now()
  const old = channels.filter((c) => !(now - c.liveAt < YT_LIVE_TTL))
  if (!old.length) return channels
  let left = YT_ALL_AT_ONCE
  const asked = await Promise.all(
    old.map(async (c) => {
      const isAll = (isWhole || !(now - c.allAt < YT_ALL_TTL)) && left-- > 0
      try {
        const ids = isAll ? await ytList(env, c.id) : await ytFeed(c.id)
        if (isAll) c.allAt = now
        return new Set([...(c.open || []), ...ids.filter((id) => !c.done?.includes(id))])
      } catch (e) {
        logCaught('youtube/list', e)
        return new Set(c.open || [])
      }
    }),
  )
  const ids = [...new Set(asked.flatMap((set) => [...set]))]
  let videos
  try {
    videos = new Map((ids.length ? await ytVideos(env, ids) : []).map((v) => [v.id, v]))
  } catch (e) {
    // better a few minutes old than nothing
    if (old.some((c) => c.liveAt)) return channels
    throw e
  }
  old.forEach((c, i) => {
    const mine = [...asked[i]].map((id) => [id, videos.get(id)])
    const isOpen = ([, v]) => v && v.snippet.liveBroadcastContent !== 'none'
    const ended = mine.filter((m) => !isOpen(m))
    const ends = ended.flatMap(([, v]) => v?.liveStreamingDetails?.actualEndTime || [])
    c.open = mine.filter(isOpen).map(([id]) => id)
    c.done = [...ended.map(([id]) => id), ...(c.done || [])].slice(0, YT_DONE_MAX)
    c.lastEnd = [c.lastEnd || '', ...ends].sort().pop() || null
    c.stream =
      mine
        .filter(([, v]) => v && ytIsLive(v))
        .map(([, v]) => ytStream(v))
        .sort((a, b) => b.viewers - a.viewers)[0] || null
    c.liveAt = now
  })
  await ytSave(env, old)
  return channels
}

const ytChannels = async (env, ids) => ytRefresh(env, await ytRead(env, ids))

const ytPublic = ({ id, handle, name, avatar, lastEnd, stream }) => ({
  id,
  slug: handle || id,
  name,
  avatar,
  lastEnd: lastEnd || null,
  stream: stream || null,
})
const ytWhole = (c) => ({ ...ytPublic(c), about: c.about, followers: c.followers })

// the id a name goes with, or null. names that don't exist are kept a day too
async function ytResolve(env, handle) {
  const row = await env.DB.prepare(`SELECT id, at, value FROM youtube WHERE handle = ?1 ORDER BY at DESC`).bind(handle).first()
  if (row && Date.now() - row.at < YT_INFO_TTL) return row.value ? row.id : null
  const [found] = await ytNew(env, 1 + YT_CHANNEL_COST, () => ytInfo(env, { forHandle: handle }))
  if (!found) {
    await ytForget(env, [handle])
    return null
  }
  const before = (await ytKnown(env, [found.id])).get(found.id)
  await ytSave(env, [{ ...before, ...found }])
  return found.id
}

async function ytChannel(env, slug) {
  const id = YT_ID_RE.test(slug) ? slug : await ytResolve(env, slug)
  const [channel] = id ? await ytRefresh(env, await ytRead(env, [id]), { isWhole: true }) : []
  return channel ? ytWhole(channel) : null
}

const ytVideoKept = new Map()
async function ytVideo(env, id) {
  const kept = ytVideoKept.get(id)
  if (kept && Date.now() - kept.at < YT_LIVE_TTL) return kept.answer
  const [v] = await ytNew(env, 2 + YT_CHANNEL_COST, () => ytVideos(env, [id]))
  const [channel] = v ? await ytRead(env, [v.snippet.channelId], true) : []
  const answer = channel ? { channel: ytWhole(channel), video: { ...ytStream(v), isLive: ytIsLive(v) } } : { channel: null, video: null }
  if (ytVideoKept.size > 500) ytVideoKept.clear()
  ytVideoKept.set(id, { at: Date.now(), answer })
  return answer
}

async function ytFind(env, q) {
  const handle = `@${q.replace(/^@|\s+/g, '')}`
  const isName = YT_HANDLE_RE.test(handle)
  const exact = isName ? await ytResolve(env, handle).catch(() => null) : null
  const { results } = await env.DB.prepare(
    `SELECT value FROM youtube WHERE value <> '' AND (id = ?1 OR instr(name, ?2) > 0) ORDER BY id = ?1 DESC LIMIT 5`,
  )
    .bind(exact || '', q)
    .all()
  return results.map(ytRow).map(ytPublic)
}

async function ytSearch(env, lang, more = {}) {
  if (!(await ytSpend(env, 'searches', YT_SEARCHES_PER_DAY))) return []
  const { items = [] } = await ytApi(env, 'search', {
    part: 'id',
    fields: 'items(id(videoId))',
    type: 'video',
    eventType: 'live',
    order: 'viewCount',
    videoEmbeddable: 'true',
    relevanceLanguage: YT_LANGS[lang],
    maxResults: '50',
    ...more,
  }).catch((e) => {
    logCaught('youtube/search', e)
    return {}
  })
  return items.map((i) => i.id.videoId)
}

// the most watched lives. searched every 4 hours, the numbers are read more often
async function ytTop(env, lang) {
  const key = `youtube_top_${lang}`
  const now = Date.now()
  await env.DB.prepare(`INSERT OR IGNORE INTO kv (key, value) VALUES (?1, '{"at":0,"askedAt":0,"ids":[],"lives":[]}')`).bind(key).run()
  // only one of those who arrive at once takes it
  const claimed = await env.DB.prepare(
    `UPDATE kv SET value = json_set(value, '$.at', ?2) WHERE key = ?1 AND json_extract(value, '$.at') < ?3 RETURNING value`,
  )
    .bind(key, now, now - YT_LIVE_TTL)
    .first()
  if (!claimed) return ytRow(await env.DB.prepare(`SELECT value FROM kv WHERE key = ?1`).bind(key).first()).lives
  const kept = ytRow(claimed)
  const save = (next) =>
    env.DB.prepare(`UPDATE kv SET value = ?2, expires = ?3 WHERE key = ?1`).bind(
      key,
      JSON.stringify({ ...kept, ...next, at: now }),
      now + YT_KEEP,
    )
  let { ids, askedAt } = kept
  if (now - askedAt > YT_TOP_TTL && now > ytPausedUntil) {
    // news fill the whole list, so games are asked for apart
    const found = await Promise.all([ytSearch(env, lang), ytSearch(env, lang, { videoCategoryId: YT_GAMING })])
    const fresh = [...new Set(found.flat())]
    if (fresh.length) ids = fresh
    askedAt = now
    await save({ ids, askedAt }).run()
  }
  const videos = (ids.length ? await ytVideos(env, ids) : []).filter(ytIsLive)
  const channels = new Map((await ytRead(env, [...new Set(videos.map((v) => v.snippet.channelId))], true)).map((c) => [c.id, c]))
  const isTheirs = (x) => x.stream.lang === lang
  const lives = videos
    .flatMap((v) => (channels.has(v.snippet.channelId) ? { ...ytPublic(channels.get(v.snippet.channelId)), stream: ytStream(v) } : []))
    .sort((a, b) => b.stream.viewers - a.stream.viewers)
    // one of each channel
    .filter((x, i, all) => all.findIndex((y) => y.id === x.id) === i)
    .sort((a, b) => isTheirs(b) - isTheirs(a))
  await env.DB.batch([
    save({ ids, askedAt, lives }),
    env.DB.prepare(`DELETE FROM youtube WHERE at < ?1 OR (value = '' AND at < ?2)`).bind(now - YT_KEEP, now - YT_INFO_TTL),
  ])
  return lives
}

// web session sent from the iPhone to the TV, encrypted with a key we never see
const PAIR_ID_RE = /^[A-Za-z0-9_-]{22}$/
const PAIR_BLOB_RE = /^[A-Za-z0-9_-]+$/
const PAIR_BLOB_MAX = 4096
const PAIR_BLOB_MIN = 38
const PAIR_BODY_MAX = PAIR_BLOB_MAX + 256
const PAIR_TTL = 300
const PAIR_LIVE_MAX = 500
const PAIR_POSTS_PER_MINUTE = 10
const PAIR_GETS_PER_MINUTE = 75
const PAIR_PREFIX = 'tvpair_'
const pairPosts = new Map()
const pairGets = new Map()

function pairJson(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...RESPONSE_HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  })
}

async function handlePair(url, request, env) {
  if (request.method === 'POST') return pairDrop(request, env)
  if (request.method === 'GET') return pairPickUp(url, request, env)
  return pairJson({ error: 'Méthode non autorisée' }, 405)
}

async function pairDrop(request, env) {
  if (overLimit(pairPosts, clientKey(request), PAIR_POSTS_PER_MINUTE, 60 * 1000)) {
    return pairJson({ error: 'Trop de requêtes, réessaie dans une minute' }, 429)
  }
  if (Number(request.headers.get('Content-Length')) > PAIR_BODY_MAX) return pairJson({ error: 'Paquet trop gros' }, 413)
  let text = ''
  try {
    text = await request.text()
  } catch (e) {
    return pairJson({ error: 'Données invalides' }, 400)
  }
  if (text.length > PAIR_BODY_MAX) return pairJson({ error: 'Paquet trop gros' }, 413)
  let body = null
  try {
    body = JSON.parse(text)
  } catch (e) {
    body = null
  }
  const fields = body && typeof body === 'object' && !Array.isArray(body) ? body : {}
  const { id, blob } = fields
  if (typeof id !== 'string' || !PAIR_ID_RE.test(id) || typeof blob !== 'string') return pairJson({ error: 'Données invalides' }, 400)
  if (blob.length > PAIR_BLOB_MAX) return pairJson({ error: 'Paquet trop gros' }, 413)
  if (blob.length < PAIR_BLOB_MIN || blob.length % 4 === 1 || !PAIR_BLOB_RE.test(blob)) return pairJson({ error: 'Données invalides' }, 400)
  if (!env.DB) return pairJson({ error: "Base D1 'DB' non liée au Worker." }, 503)
  await ensureSchema(env)
  const now = Date.now()
  const end = prefixEnd(PAIR_PREFIX)
  const [, live] = await env.DB.batch([
    env.DB.prepare(`DELETE FROM kv WHERE key >= ?1 AND key < ?2 AND expires IS NOT NULL AND expires <= ?3`).bind(PAIR_PREFIX, end, now),
    env.DB.prepare(`SELECT COUNT(*) AS n FROM kv WHERE key >= ?1 AND key < ?2`).bind(PAIR_PREFIX, end),
  ])
  if (Number(live?.results?.[0]?.n) >= PAIR_LIVE_MAX) {
    return pairJson({ error: 'Trop d\x27envois en cours, réessaie dans quelques minutes' }, 429)
  }
  const put = await env.DB.prepare(`INSERT INTO kv (key, value, meta, expires) VALUES (?1, ?2, NULL, ?3) ON CONFLICT(key) DO NOTHING`)
    .bind(PAIR_PREFIX + id, blob, now + PAIR_TTL * 1000)
    .run()
  if (!(put?.meta?.changes > 0)) return pairJson({ error: 'Ce code a déjà servi' }, 409)
  return pairJson({ ok: true })
}

async function pairPickUp(url, request, env) {
  if (overLimit(pairGets, clientKey(request), PAIR_GETS_PER_MINUTE, 60 * 1000)) {
    return pairJson({ error: 'Trop de requêtes, réessaie dans une minute' }, 429)
  }
  const id = url.searchParams.get('id') || ''
  if (!PAIR_ID_RE.test(id)) return pairJson({ error: 'Identifiant invalide' }, 400)
  if (!env.DB) return pairJson({ error: "Base D1 'DB' non liée au Worker." }, 503)
  await ensureSchema(env)
  const key = PAIR_PREFIX + id
  const now = Date.now()
  const waiting = await env.DB.prepare(`SELECT 1 AS ok FROM kv WHERE key = ?1 AND meta IS NULL AND value <> '' AND expires > ?2`)
    .bind(key, now)
    .first()
  if (!waiting) return pairJson({ error: 'Rien pour le moment' }, 404)
  // taken and erased in one transaction, so only one reader gets it
  const [took] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE kv SET meta = '{"read":1}' WHERE key = ?1 AND meta IS NULL AND value <> '' AND expires > ?2 RETURNING value`,
    ).bind(key, now),
    env.DB.prepare(`UPDATE kv SET value = '' WHERE key = ?1 AND meta IS NOT NULL`).bind(key),
  ])
  const blob = took?.results?.[0]?.value
  if (typeof blob !== 'string' || !blob) return pairJson({ error: 'Rien pour le moment' }, 404)
  return pairJson({ blob })
}

// the original is always called Source, so saved qualities stay valid
function variantName(streamInf, sourceGroups = new Set(), ivsSource = true) {
  const attr = (name) => (streamInf.match(new RegExp(`[:,]${name}="([^"]+)"`)) || [])[1]
  const name = attr('VIDEO') || attr('STABLE-VARIANT-ID') || attr('IVS-NAME') || ''
  const ivs = ivsSource && attr('IVS-VARIANT-SOURCE') === 'source' && /[:,]RESOLUTION=/.test(streamInf)
  return name === 'chunked' || sourceGroups.has(name) || ivs ? 'Source' : name
}

function singleIvsSource(content) {
  return (
    content
      .split('\n')
      .filter((l) => l.startsWith('#EXT-X-STREAM-INF') && /[:,]IVS-VARIANT-SOURCE="source"/.test(l) && /[:,]RESOLUTION=/.test(l)).length <=
    1
  )
}

function sourceGroupsOf(content) {
  const groups = new Set()
  for (const l of content.split('\n')) {
    if (!l.startsWith('#EXT-X-MEDIA') || !/\(source\)/i.test(l)) continue
    const g = (l.match(/GROUP-ID="([^"]+)"/) || [])[1]
    if (g) groups.add(g)
  }
  return groups
}

function variantInfo(content) {
  const sources = sourceGroupsOf(content),
    single = singleIvsSource(content),
    out = {}
  let last = null
  for (const l of content.split('\n')) {
    if (l.startsWith('#EXT-X-STREAM-INF')) {
      const name = variantName(l, sources, single)
      const num = (re) => Number((l.match(re) || [])[1]) || 0
      last = name
        ? {
            name,
            info: { h: num(/[:,]RESOLUTION=\d+x(\d+)/), fps: Math.round(num(/[:,]FRAME-RATE=([\d.]+)/)), bw: num(/[:,]BANDWIDTH=(\d+)/) },
          }
        : null
    } else if (l.startsWith('http') && last) {
      out[last.name] = last.info
      last = null
    }
  }
  return out
}

function parseAndProxyM3U8(content, master, workerOrigin, isVod, useProxy = true) {
  const lines = content.split('\n')
  const proxyBase = `${workerOrigin}/api/proxy?url=`
  let unsorted = {},
    last = ''
  const sources = sourceGroupsOf(content),
    single = singleIvsSource(content)
  lines.forEach((l) => {
    if (l.startsWith('#EXT-X-STREAM-INF')) {
      last = variantName(l, sources, single)
    } else if (l.startsWith('http') && last) {
      unsorted[last] = useProxy ? `${proxyBase}${encodeURIComponent(l)}&isVod=${isVod}` : l
      last = ''
    }
  })
  let sorted = {}
  sorted['Auto'] = useProxy ? `${proxyBase}${encodeURIComponent(master)}&isVod=${isVod}` : master
  ;['Source', '1080p60', '1080p30', '720p60', '720p30', '480p30', '360p30', '160p30', 'audio_only'].forEach((key) => {
    Object.keys(unsorted).forEach((k) => {
      if (k.toLowerCase().includes(key.toLowerCase())) {
        sorted[k] = unsorted[k]
        delete unsorted[k]
      }
    })
  })
  Object.assign(sorted, unsorted)
  return sorted
}

async function twitchGQL(query, variables = {}, { deviceId = true } = {}) {
  const res = await fetch('https://gql.twitch.tv/gql', {
    method: 'POST',
    headers: {
      'Client-ID': CLIENT_ID,
      'Content-Type': 'application/json',
      'User-Agent': REQUEST_HEADERS['User-Agent'],
      ...(deviceId ? { 'Device-ID': 'MkMq8a9' + Math.random().toString(36).substring(2, 15) } : {}),
    },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(10000),
  })
  if (!res.ok) throw new Error(`GQL ${res.status}`)
  return await res.json()
}

// with the site player or a Device-ID, Twitch adds many more ads to the live
async function getAccessToken(id, isLive) {
  const query = isLive
    ? `query($id: String!) { streamPlaybackAccessToken(channelName: $id, params: {platform: "site", playerBackend: "mediaplayer", playerType: "embed"}) { value signature } }`
    : `query($id: ID!) { videoPlaybackAccessToken(id: $id, params: {platform: "web", playerBackend: "mediaplayer", playerType: "site"}) { value signature } }`
  const data = await twitchGQL(query, { id }, { deviceId: !isLive })
  return isLive ? data.data?.streamPlaybackAccessToken : data.data?.videoPlaybackAccessToken
}

async function storyboardHack(seekUrl, vodId) {
  try {
    const parts = seekUrl.split('/')
    const storyIndex = parts.indexOf('storyboards')
    if (storyIndex === -1) return {}
    const hash = parts[storyIndex - 1]
    const root = `https://${new URL(seekUrl).host}/${hash}`

    let found = {}
    const names = ['index-dvr.m3u8', ...(VOD_ID_RE.test(vodId || '') ? [`highlight-${vodId}.m3u8`] : [])]
    await Promise.all(
      QUALITY_ORDER.map(async (q) => {
        for (const name of names) {
          const u = `${root}/${q}/${name}`
          const res = await fetch(u, { method: 'HEAD', headers: REQUEST_HEADERS })
          if (res.status === 200) {
            found[q] = u
            return
          }
        }
      }),
    )
    return found
  } catch (e) {
    return {}
  }
}

// the original is left out, it is often HEVC and switching codecs is unreliable
const VOD_MASTER_LEVELS = {
  '1080p60': { bw: 8000000, res: '1920x1080', fps: 60 },
  '1080p30': { bw: 5500000, res: '1920x1080', fps: 30 },
  '720p60': { bw: 3500000, res: '1280x720', fps: 60 },
  '720p30': { bw: 2500000, res: '1280x720', fps: 30 },
  '480p30': { bw: 1500000, res: '852x480', fps: 30 },
  '360p30': { bw: 700000, res: '640x360', fps: 30 },
  '160p30': { bw: 250000, res: '284x160', fps: 30 },
}
const VOD_MASTER_ROOT_RE = /^https:\/\/[a-z0-9.-]+\/[A-Za-z0-9_-]{1,200}$/
const vodMasterNameOk = (name, vodId) => name === 'index-dvr.m3u8' || name === `highlight-${vodId}.m3u8`

function backupMasterLink(rawLinks, vodId, workerOrigin) {
  const qs = Object.keys(VOD_MASTER_LEVELS).filter((q) => rawLinks[q])
  if (!qs.length) return null
  const m = /^(.*)\/[^/]+\/([^/]+)$/.exec(rawLinks[qs[0]])
  if (!m || !VOD_MASTER_ROOT_RE.test(m[1]) || !vodMasterNameOk(m[2], vodId)) return null
  const [, root, name] = m
  const same = qs.filter((q) => rawLinks[q] === `${root}/${q}/${name}`)
  if (same.length < 2) return null
  return `${workerOrigin}/api/vod-master?id=${vodId}&root=${encodeURIComponent(root)}&name=${encodeURIComponent(name)}&q=${same.join(',')}`
}

async function handleVodMaster(url, request, env) {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: RESPONSE_HEADERS })
  if (request.method !== 'GET' && request.method !== 'HEAD')
    return new Response('Method Not Allowed', { status: 405, headers: RESPONSE_HEADERS })
  const p = url.searchParams
  const vodId = p.get('id') || '',
    root = p.get('root') || '',
    name = p.get('name') || ''
  const qs = [...new Set((p.get('q') || '').split(','))].filter((q) => Object.hasOwn(VOD_MASTER_LEVELS, q))
  if (!VOD_ID_RE.test(vodId) || !VOD_MASTER_ROOT_RE.test(root) || !vodMasterNameOk(name, vodId) || !qs.length) {
    return new Response('Paramètres invalides', { status: 400, headers: RESPONSE_HEADERS })
  }
  if (!(await proxyAllowed(`${root}/${qs[0]}/${name}`, clientKey48(request))))
    return new Response('Hôte non autorisé', { status: 403, headers: RESPONSE_HEADERS })
  const given = p.get('tu')
  const tuParam = given && (await checkProxyToken(await proxyTokenState(env), given)) === 'ok' ? `&tu=${encodeURIComponent(given)}` : ''
  const order = Object.keys(VOD_MASTER_LEVELS).filter((q) => qs.includes(q))
  const lines = ['#EXTM3U', '#EXT-X-INDEPENDENT-SEGMENTS']
  for (const q of order) {
    const l = VOD_MASTER_LEVELS[q]
    lines.push(`#EXT-X-STREAM-INF:BANDWIDTH=${l.bw},RESOLUTION=${l.res},FRAME-RATE=${l.fps.toFixed(3)},VIDEO="${q}"`)
    lines.push(`${url.origin}/api/proxy?url=${encodeURIComponent(`${root}/${q}/${name}`)}&isVod=true${tuParam}`)
  }
  return new Response(request.method === 'HEAD' ? null : lines.join('\n') + '\n', {
    headers: { ...RESPONSE_HEADERS, 'Content-Type': 'application/vnd.apple.mpegurl', 'Cache-Control': 'private, max-age=300' },
  })
}

async function cdnOriginal(master) {
  const variant = master
    .split('\n')
    .map((l) => l.trim())
    .find((l) => /^https:\/\/[^/?#]+\/[^?#]+\.m3u8$/.test(l))
  const url = variant && variant.replace(/\/[^/]+\/([^/]+\.m3u8)$/, '/chunked/$1')
  if (!url || url === variant) return null
  const info = await originalInfo(url)
  return info ? { url, ...info } : null
}

async function originalInfo(url) {
  const res = await fetch(url, { headers: REQUEST_HEADERS, signal: AbortSignal.timeout(8000) })
  if (!res.ok || !res.body) {
    await res.body?.cancel()
    return null
  }
  const head = await readHead(res, 16384)
  if (!head.startsWith('#EXTM3U')) return null
  const map = (head.match(/#EXT-X-MAP:URI="([^"]+)"/) || [])[1]
  if (!map) return { h: 0, codecs: '' }
  const init = await fetch(new URL(map, url).href, { headers: REQUEST_HEADERS, signal: AbortSignal.timeout(8000) })
  if (!init.ok) {
    await init.body?.cancel()
    return { h: 0, codecs: '' }
  }
  return mp4VideoInfo(new Uint8Array(await init.arrayBuffer()))
}

async function readHead(res, max) {
  const reader = res.body.getReader()
  const parts = []
  let size = 0
  try {
    while (size < max) {
      const { done, value } = await reader.read()
      if (done) break
      parts.push(value)
      size += value.length
    }
  } finally {
    reader.cancel().catch(() => {})
  }
  const all = new Uint8Array(size)
  let at = 0
  for (const p of parts) {
    all.set(p, at)
    at += p.length
  }
  return new TextDecoder().decode(all.subarray(0, max))
}

// Twitch puts audio first and lists avc1 even for HEVC, so read each stsd
function mp4VideoInfo(b) {
  const tagAt = (i) => String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3])
  const find = (tag, from) => {
    for (let i = from; i + 4 <= b.length; i++) if (tagAt(i) === tag) return i
    return -1
  }
  let at = -1
  for (let s = find('stsd', 4); s >= 0; s = find('stsd', s + 4)) {
    if (s + 48 <= b.length && ['hvc1', 'hev1', 'av01', 'avc1', 'avc3'].includes(tagAt(s + 16))) {
      at = s + 16
      break
    }
  }
  if (at < 0) return { h: 0, codecs: '' }
  const entry = tagAt(at)
  const h = (b[at + 30] << 8) | b[at + 31]
  const hex = (n) => n.toString(16).toUpperCase()
  let codecs = entry
  if (entry === 'hvc1' || entry === 'hev1') {
    const c = find('hvcC', at) + 4
    if (c > 3 && c + 13 <= b.length) {
      const space = b[c + 1] >> 6,
        tier = (b[c + 1] >> 5) & 1,
        profile = b[c + 1] & 0x1f
      let compat = ((b[c + 2] << 24) | (b[c + 3] << 16) | (b[c + 4] << 8) | b[c + 5]) >>> 0,
        rev = 0
      for (let i = 0; i < 32; i++) {
        rev = ((rev << 1) | (compat & 1)) >>> 0
        compat >>>= 1
      }
      const flags = Array.from(b.subarray(c + 6, c + 12))
      while (flags.length && flags[flags.length - 1] === 0) flags.pop()
      codecs = `${entry}.${['', 'A', 'B', 'C'][space]}${profile}.${hex(rev)}.${tier ? 'H' : 'L'}${b[c + 12]}${flags.length ? '.' + flags.map(hex).join('.') : ''}`
    }
  } else if (entry === 'av01') {
    const c = find('av1C', at) + 4
    if (c > 3 && c + 3 <= b.length) {
      const depth = (b[c + 2] >> 5) & 1 ? 12 : (b[c + 2] >> 6) & 1 ? 10 : 8
      codecs = `av01.${b[c + 1] >> 5}.${String(b[c + 1] & 0x1f).padStart(2, '0')}${b[c + 2] >> 7 ? 'H' : 'M'}.${String(depth).padStart(2, '0')}`
    }
  } else {
    const c = find('avcC', at) + 4
    if (c > 3 && c + 4 <= b.length) codecs = `${entry}.${[1, 2, 3].map((i) => b[c + i].toString(16).padStart(2, '0')).join('')}`
  }
  return { h: h > 0 && h <= 4320 ? h : 0, codecs }
}

function getRequestHeaders(login) {
  return { ...REQUEST_HEADERS, Referer: `https://www.twitch.tv/${login}` }
}

// usage counting, no IP address is stored
const USAGE_PREFIX = 'usage_'
const USAGE_ACCOUNT_PREFIX = 'usage_a_'
// empty by default, or a self-hosted server would open its tools to someone else
let ADMIN_IDS = []
const USAGE_RETENTION_DAYS = 35
// made-up ids could inflate the statistics and use up the D1 quota
const USAGE_NEW_PER_PERSON = 20
const USAGE_NEW_PER_NETWORK = 100
const USAGE_NEW_PER_DAY = 1000
const PLATFORMS = ['ios', 'web', 'tvos', 'android']
let USAGE_ORIGINS = ['https://unblock.emilioaguirre.dev']
const BOT_UA = /headless|bot\b|crawler|spider|slurp|playwright|puppeteer|selenium|phantomjs|lighthouse|preview/i
const USAGE_DEVICES = ['iphone', 'ipad', 'mac', 'tv', 'mobile', 'desktop']
const USAGE_META_FIELDS = ['li', 'lw', 'lt', 'la', 'di', 'dw', 'dt', 'da', 'os', 'xv', 'xb', 'xd']
const USAGE_EXT_VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/
const USAGE_EXT_BROWSERS = ['chrome', 'firefox', 'other']
const USAGE_EVENTS = [
  'live_as',
  'live_pp',
  'live_al',
  'live_al2',
  'live_eu',
  'live_eu2',
  'live_bg',
  'live_custom',
  'live_proxy',
  'live_twitch',
  'live_account',
  'live_worker',
  'live_unknown',
  'live_fail',
  'live_play_fail',
  'live_ad_break',
  'vod',
  'vod_fail',
  'vod_play_fail',
]
const AD_SOURCES = new Set(['as', 'pp', 'al', 'al2', 'eu', 'eu2', 'bg', 'custom', 'proxy', 'worker', 'twitch', 'account'])
const addedSourceIds = (env) =>
  readSources(env)
    .catch(() => sourcesCache?.value ?? [])
    .then((list) => list.map((s) => s.id).filter((id) => !DEFAULT_SOURCES.some((d) => d.id === id)))

async function handlePing(request, env) {
  // the Apple TV app sends nothing until `tvos` is listed here
  if (request.method === 'GET') return jsonResponse({ ok: true, platforms: PLATFORMS })
  if (request.method !== 'POST') return jsonError('Method Not Allowed', 405)
  if (!env.DB) return jsonError("Base D1 'DB' non liée au Worker.", 500)
  let body
  if (!(body = await readJsonObject(request))) return jsonError('JSON invalide', 400)

  if (body?.forget !== true && overLimit(pingHits, clientKey(request), 10)) return jsonError('Trop de requêtes', 429)

  const origin = request.headers.get('Origin')
  const ua = request.headers.get('User-Agent') || ''
  const sameOrigin = Boolean(env.CRON_SECRET) && request.headers.get('X-TU-Same-Origin') === '1'
  const siteOrigin = Boolean(origin) && (USAGE_ORIGINS.includes(origin) || sameOrigin)
  if (BOT_UA.test(ua) || (origin && !siteOrigin)) {
    return jsonResponse({ ok: true, ignored: true })
  }

  // PING_KEY only marks the official app, it can be read from the public IPA
  const fromOfficialSite = siteOrigin
  if (env.PING_KEY && !fromOfficialSite && body.forget !== true && request.headers.get('X-TU-Key') !== env.PING_KEY) {
    return jsonResponse({ ok: true, ignored: true })
  }

  const id = String(body.id || '')
  if (!/^[0-9a-fA-F-]{36}$/.test(id)) return jsonError('ID invalide', 400)

  const bodyAuth = typeof body.auth === 'string' ? body.auth.slice(0, 220) : ''
  const who = request.headers.get('Authorization') ? await tokenIdentity(request) : bodyAuth ? await tokenIdentityOf(bodyAuth) : null
  const anonKey = USAGE_PREFIX + id
  const key = who ? USAGE_ACCOUNT_PREFIX + who.userId : anonKey

  if (body.forget === true) {
    await store(env).delete(anonKey)
    if (who) await store(env).delete(key)
    return jsonResponse({ ok: true, forgotten: true })
  }

  const day = new Date().toISOString().slice(0, 10)
  const platform = PLATFORMS.includes(body.platform) ? body.platform : 'ios'
  const version = String(body.version || '?').slice(0, 16)
  let prev = {}
  try {
    prev = (await store(env).getWithMetadata(key)).metadata || {}
  } catch (e) {
    logCaught('ping/read', e)
  }

  let merged = false
  if (who) {
    let anon = null
    try {
      anon = (await store(env).getWithMetadata(anonKey)).metadata
    } catch (e) {
      logCaught('ping/anon', e)
    }
    if (anon) {
      if (!prev.first || (anon.first && anon.first < prev.first)) prev.first = anon.first
      prev.days = Math.max(prev.days || 0, anon.days || 0)
      if (anon.last && (!prev.last || anon.last > prev.last)) prev.last = anon.last
      const seen = new Set([
        ...(prev.ps ? String(prev.ps).split(',') : prev.p ? [prev.p] : []),
        ...(anon.ps ? String(anon.ps).split(',') : anon.p ? [anon.p] : []),
      ])
      prev.ps = [...seen]
        .filter((x) => PLATFORMS.includes(x))
        .sort()
        .join(',')
      merged = true
      await store(env).delete(anonKey)
    }
  }

  if (!who && !prev.first) {
    const mine = `pnew_${(await sha256hex(`ping|${day}|${clientKey(request)}`)).slice(0, 4)}`
    const net = `pnwn_${(await sha256hex(`ping|${day}|net|${clientKey48(request)}`)).slice(0, 4)}`
    let fresh = true
    try {
      await ensureSchema(env)
      fresh = await takeNtfyLimits(env, [
        [mine, USAGE_NEW_PER_PERSON],
        [net, USAGE_NEW_PER_NETWORK],
        ['pnew', USAGE_NEW_PER_DAY],
      ])
    } catch (e) {
      logCaught('ping/limit', e)
    }
    if (!fresh) return jsonResponse({ ok: true, ignored: true })
  }

  const platforms = [...new Set([...(prev.ps ? String(prev.ps).split(',') : prev.p ? [prev.p] : []), platform])]
    .filter((x) => PLATFORMS.includes(x))
    .sort()
    .join(',')
  const days = prev.last === day ? prev.days || 1 : (prev.days || 0) + 1
  const firstToday = prev.last !== day
  const meta = { first: prev.first || day, last: day, days, v: version, p: platform, ps: platforms }
  if (who) {
    meta.k = 'a'
    meta.l = who.login.slice(0, 25)
  }

  const suffix = platform === 'web' ? 'w' : platform === 'tvos' ? 't' : platform === 'android' ? 'a' : 'i'
  for (const f of USAGE_META_FIELDS) if (prev[f] !== undefined) meta[f] = prev[f]
  const lm = /^([a-z]{2})(?:-([a-z]{4}))?$/i.exec(String(body.lang || ''))
  if (lm)
    meta['l' + suffix] = lm[2] ? `${lm[1].toLowerCase()}-${lm[2][0].toUpperCase()}${lm[2].slice(1).toLowerCase()}` : lm[1].toLowerCase()
  if (USAGE_DEVICES.includes(body.device)) meta['d' + suffix] = body.device
  if (platform === 'ios' && /^\d{1,2}$/.test(String(body.os ?? ''))) meta.os = String(body.os)
  if (platform === 'web') {
    // a string only, an array would pass the test and be stored as is
    if (typeof body.ext === 'string' && USAGE_EXT_VERSION.test(body.ext)) {
      meta.xv = body.ext
      meta.xd = day
      if (USAGE_EXT_BROWSERS.includes(body.extBrowser)) meta.xb = body.extBrowser
    } else if (body.ext === 'none' && !meta.xd) meta.xv = '-'
  }

  const counts = {}
  const addedSources = await addedSourceIds(env)
  if (firstToday) {
    counts.a = 1
    counts['a_' + platform] = 1
    counts[who ? 'a_acct' : 'a_anon'] = 1
    counts[`a_${platform}_${who ? 'acct' : 'anon'}`] = 1
  }
  if (body.ev && typeof body.ev === 'object') {
    for (const k of [...USAGE_EVENTS, ...addedSources.map((id) => `live_${id}`)]) {
      const n = Math.min(50, Math.max(0, Math.floor(Number(body.ev[k]) || 0)))
      if (n) counts[`ev_${platform}_${k}`] = n
    }
  }
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10)
  const adYesterday = {}
  if (body.adh && typeof body.adh === 'object' && !Array.isArray(body.adh)) {
    const hourNow = new Date().toISOString().slice(0, 13)
    for (const [stamp, raw] of Object.entries(body.adh).slice(0, 96)) {
      const m = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3])(?:\|([a-z0-9]{1,12})\|(pre|mid|x))?$/.exec(stamp)
      const n = Math.min(50, Math.max(0, Math.floor(Number(raw) || 0)))
      if (!m || !n || stamp.slice(0, 13) > hourNow) continue
      const metric = m[3]
        ? `adh_${platform}_${m[2]}_${AD_SOURCES.has(m[3]) || addedSources.includes(m[3]) ? m[3] : 'other'}_${m[4]}`
        : `adh_${platform}_${m[2]}`
      const into = m[1] === day ? counts : m[1] === yesterday ? adYesterday : null
      if (into) into[metric] = (into[metric] || 0) + n
    }
  }
  try {
    await bumpDaily(env, day, counts)
  } catch (e) {
    console.warn('stats_day :', e.message)
  }
  try {
    await bumpDaily(env, yesterday, adYesterday)
  } catch (e) {
    console.warn('stats_day :', e.message)
  }
  try {
    await bumpHour(env, platform, counts)
  } catch (e) {
    console.warn('stats_hour :', e.message)
  }

  const same = (f) => prev[f] === meta[f]
  if (
    !merged &&
    prev.last === day &&
    prev.v === version &&
    prev.ps === platforms &&
    (!who || prev.l === meta.l) &&
    USAGE_META_FIELDS.every(same)
  ) {
    return jsonResponse({ ok: true, days, unchanged: true })
  }
  await store(env).put(key, '', { expirationTtl: 60 * 60 * 24 * USAGE_RETENTION_DAYS, metadata: meta })
  return jsonResponse({ ok: true, days, account: Boolean(who) })
}

const pingHits = new Map()

// the Cache API does nothing on workers.dev
let statsCache = null
const STATS_CACHE_KEY = 'stats_cache'
const STATS_SHARED_TTL = 10 * 60 * 1000
async function cachedStats(request, env, ctx) {
  const reply = (body) =>
    new Response(body, { headers: { ...RESPONSE_HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })
  let fresh = false
  if (new URL(request.url).searchParams.get('fresh') === '1' && request.headers.get('Authorization')) {
    fresh = await requireAdmin(request).then(
      (r) => !r.denied,
      () => false,
    )
  }
  if (!fresh && statsCache && statsCache.until > Date.now()) return reply(statsCache.body)
  if (!fresh && env.DB) {
    try {
      await ensureSchema(env)
      const row = await env.DB.prepare(`SELECT value, meta FROM kv WHERE key = ?1`).bind(STATS_CACHE_KEY).first()
      const at = Number(parseMeta(row?.meta)?.at) || 0
      if (row?.value && Date.now() - at < STATS_SHARED_TTL) {
        statsCache = { body: row.value, until: Math.min(Date.now() + 60 * 1000, at + STATS_SHARED_TTL) }
        return reply(row.value)
      }
    } catch (e) {
      logCaught('stats/cache', e)
    }
  }
  const res = await handleStats(env)
  if (res.ok) {
    const body = await res.clone().text()
    statsCache = { body, until: Date.now() + 60 * 1000 }
    const save = store(env)
      .putStatement(STATS_CACHE_KEY, body, { metadata: { at: Date.now() } })
      .run()
      .catch((e) => logCaught('stats/cache', e))
    if (ctx?.waitUntil) ctx.waitUntil(save)
    else await save
  }
  return res
}
async function dropStatsCache(env) {
  statsCache = null
  await store(env)
    .delete(STATS_CACHE_KEY)
    .catch((e) => logCaught('stats/cache', e))
}

async function handleStats(env) {
  if (!env.DB) return jsonError("Base D1 'DB' non liée au Worker.", 500)
  const todayMs = Date.parse(new Date().toISOString().slice(0, 10) + 'T00:00:00Z')
  const blank = () => ({ today: 0, week: 0, month: 0, known: 0, returning: 0, todayNew: 0, weekNew: 0, monthNew: 0 })
  const dayKey = (offset) => new Date(todayMs - offset * 86400000).toISOString().slice(0, 10)
  const weekOf = (iso) => {
    const d = new Date(iso + 'T00:00:00Z')
    return new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * 86400000).toISOString().slice(0, 10)
  }
  const tally = (obj, k) => {
    obj[k] = (obj[k] || 0) + 1
  }
  const periods = () => ({ today: 0, week: 0, month: 0 })
  const newAgg = () => {
    const daily = {}
    for (let i = 29; i >= 0; i--)
      daily[dayKey(i)] = {
        date: dayKey(i),
        newIos: 0,
        newWeb: 0,
        newTv: 0,
        newAndroid: 0,
        lastIos: 0,
        lastWeb: 0,
        lastTv: 0,
        lastAndroid: 0,
      }
    return {
      total: blank(),
      platforms: Object.fromEntries(PLATFORMS.map((p) => [p, blank()])),
      versions: {},
      loyalty: { once: 0, few: 0, regular: 0, daily: 0 },
      returning: 0,
      totalDays: 0,
      oldestFirst: null,
      daily,
      ret: { d1: { base: 0, kept: 0 }, d7: { base: 0, kept: 0 }, d14: { base: 0, kept: 0 } },
      cohorts: {},
      devices: {
        reporting: { ios: 0, web: 0, tvos: 0, android: 0 },
        lang: { ios: {}, web: {}, tvos: {}, android: {} },
        os: {},
        device: { ios: {}, web: {}, tvos: {}, android: {} },
      },
      ext: { today: 0, week: 0, month: 0, reporting: 0, versions: {}, browsers: {} },
    }
  }
  const everyone = newAgg(),
    accounts = newAgg(),
    anonymous = newAgg()

  function addPerson(a, meta, { age, firstAge, then, firstThen, plat }) {
    for (const c of [a.total, a.platforms[plat]]) {
      c.known++
      if (age === 0) {
        c.today++
        if (firstAge === 0) c.todayNew++
      }
      if (age < 7) {
        c.week++
        if (firstAge < 7) c.weekNew++
      }
      if (age < 30) {
        c.month++
        if (firstAge < 30) c.monthNew++
      }
    }
    if (age < 30) {
      const v = `${meta.p || 'ios'} ${meta.v || '?'}`
      a.versions[v] = (a.versions[v] || 0) + 1
    }
    const d = meta.days || 1
    a.totalDays += d
    if (d >= 2) {
      a.returning++
      a.total.returning++
      a.platforms[plat].returning++
    }
    if (d === 1) a.loyalty.once++
    else if (d < 7) a.loyalty.few++
    else if (d < 30) a.loyalty.regular++
    else a.loyalty.daily++
    if (meta.first && (!a.oldestFirst || meta.first < a.oldestFirst)) a.oldestFirst = meta.first
    const p = plat === 'web' ? 'Web' : plat === 'tvos' ? 'Tv' : plat === 'android' ? 'Android' : 'Ios'
    if (a.daily[meta.first]) a.daily[meta.first]['new' + p]++
    if (a.daily[meta.last]) a.daily[meta.last]['last' + p]++

    if (meta.first && Number.isFinite(firstAge) && firstAge <= USAGE_RETENTION_DAYS) {
      const span = Math.round((then - firstThen) / 86400000)
      const week = weekOf(meta.first)
      const c = (a.cohorts[week] ??= { week, size: 0, d1: { base: 0, kept: 0 }, d7: { base: 0, kept: 0 } })
      c.size++
      for (const [n, k] of [
        [1, 'd1'],
        [7, 'd7'],
        [14, 'd14'],
      ]) {
        if (firstAge < n) continue
        a.ret[k].base++
        if (span >= n) a.ret[k].kept++
        if (c[k]) {
          c[k].base++
          if (span >= n) c[k].kept++
        }
      }
    }
    if (age < 30) {
      const dv = a.devices
      if (meta.li || meta.di || meta.os) dv.reporting.ios++
      if (meta.lw || meta.dw) dv.reporting.web++
      if (meta.lt || meta.dt) dv.reporting.tvos++
      if (meta.la || meta.da) dv.reporting.android++
      if (meta.la) tally(dv.lang.android, meta.la)
      if (meta.da) tally(dv.device.android, meta.da)
      if (meta.lt) tally(dv.lang.tvos, meta.lt)
      if (meta.dt) tally(dv.device.tvos, meta.dt)
      if (meta.li) tally(dv.lang.ios, meta.li)
      if (meta.lw) tally(dv.lang.web, meta.lw)
      if (meta.os) tally(dv.os, meta.os)
      if (meta.di) tally(dv.device.ios, meta.di)
      if (meta.dw) tally(dv.device.web, meta.dw)
      if (meta.xv) a.ext.reporting++
    }
    const xThen = meta.xd && meta.xv !== '-' ? Date.parse(meta.xd + 'T00:00:00Z') : NaN
    const xAge = Number.isNaN(xThen) ? Infinity : Math.floor((todayMs - xThen) / 86400000)
    if (xAge < 30) {
      const browser = USAGE_EXT_BROWSERS.includes(meta.xb) ? meta.xb : 'other'
      for (const c of [a.ext, (a.ext.versions[meta.xv] ??= periods()), (a.ext.browsers[browser] ??= periods())]) {
        c.month++
        if (xAge < 7) c.week++
        if (xAge === 0) c.today++
      }
    }
  }
  let cursor

  do {
    const page = await store(env).list({ prefix: USAGE_PREFIX, limit: 1000, cursor })
    for (const key of page.keys) {
      const meta = key.metadata || {}
      const then = Date.parse((meta.last || '') + 'T00:00:00Z')
      const age = Number.isNaN(then) ? Infinity : Math.floor((todayMs - then) / 86400000)
      const firstThen = Date.parse((meta.first || meta.last || '') + 'T00:00:00Z')
      const firstAge = Number.isNaN(firstThen) ? Infinity : Math.floor((todayMs - firstThen) / 86400000)
      const plats = meta.ps ? String(meta.ps).split(',') : [meta.p || 'ios']
      const plat = plats.includes('ios')
        ? 'ios'
        : plats.includes('android')
          ? 'android'
          : plats.includes('tvos')
            ? 'tvos'
            : plats.includes('web')
              ? 'web'
              : 'ios'
      const at = { age, firstAge, then, firstThen, plat }
      addPerson(everyone, meta, at)
      addPerson(meta.k === 'a' ? accounts : anonymous, meta, at)
    }
    cursor = page.list_complete ? undefined : page.cursor
  } while (cursor)

  const activeDaily = Object.keys(everyone.daily).map((date) => ({ date, total: 0, ios: 0, web: 0, tvos: 0, android: 0, acct: 0, anon: 0 }))
  const byDate = Object.fromEntries(activeDaily.map((d) => [d.date, d]))
  const byKindDate = { acct: {}, anon: {} }
  for (const kind of ['acct', 'anon']) {
    for (const d of activeDaily) byKindDate[kind][d.date] = { ios: 0, web: 0, tvos: 0, android: 0 }
  }
  const health = { week: { ios: {}, web: {}, tvos: {}, android: {} }, month: { ios: {}, web: {}, tvos: {}, android: {} }, since: null }
  let activeSince = null
  const pushDaily = Object.keys(everyone.daily).map((date) => ({ date, ok_web: 0, ok_ntfy: 0 }))
  const pushByDate = Object.fromEntries(pushDaily.map((d) => [d.date, d]))
  const pushWeek = {}
  let pushSince = null
  const adsDays = {},
    adsHours = {}
  let adsSince = null
  try {
    await ensureSchema(env)
    const { results } = await env.DB.prepare(`SELECT day, metric, n FROM stats_day WHERE day >= ?1`).bind(dayKey(29)).all()
    const weekStart = dayKey(6)
    for (const r of results || []) {
      const n = Number(r.n) || 0
      const m = String(r.metric)
      if (m.startsWith('ev_')) {
        const [, plat, ...rest] = m.split('_')
        const key = rest.join('_')
        if (!health.month[plat]) continue
        health.month[plat][key] = (health.month[plat][key] || 0) + n
        if (r.day >= weekStart) health.week[plat][key] = (health.week[plat][key] || 0) + n
        if (!health.since || r.day < health.since) health.since = r.day
      } else if (m === 'a' || m.startsWith('a_')) {
        const d = byDate[r.day]
        if (!d) continue
        const field = m === 'a' ? 'total' : m.slice(2)
        if (field in d) d[field] += n
        const [plat, kind] = field.split('_')
        const k = kind && byKindDate[kind]?.[r.day]
        if (k && plat in k) k[plat] += n
        if (m === 'a' && n > 0 && (!activeSince || r.day < activeSince)) activeSince = r.day
      } else if (m.startsWith('adh_')) {
        const [, plat, hh, src, roll] = m.split('_')
        if (!health.month[plat] || !/^\d{2}$/.test(hh) || !src || !roll) continue
        if (!adsSince || r.day < adsSince) adsSince = r.day
        const k = `${plat}|${src}|${roll}`
        const day = (adsDays[r.day] ??= {})
        day[k] = (day[k] || 0) + n
        if (r.day < weekStart) continue
        const hour = (adsHours[`${r.day}T${hh}`] ??= {})
        hour[k] = (hour[k] || 0) + n
      } else if (m.startsWith('pu_')) {
        const key = m.slice(3)
        const d = pushByDate[r.day]
        if (d) d[key] = (d[key] || 0) + n
        if (r.day >= weekStart) pushWeek[key] = (pushWeek[key] || 0) + n
        if (!pushSince || r.day < pushSince) pushSince = r.day
      }
    }
  } catch (e) {
    console.warn('stats_day :', e.message)
  }

  let push = null
  try {
    const rows = (sql, ...args) => {
      const st = env.DB.prepare(sql)
      return (args.length ? st.bind(...args) : st).all().then((r) => r.results || [])
    }
    const [subs, services, snapRow, queueRows, pauseRow] = await Promise.all([
      rows(
        `SELECT kind, COUNT(*) AS n, SUM(created >= ?1) AS today, SUM(created >= ?2) AS week
                  FROM push_subs GROUP BY kind`,
        todayMs,
        todayMs - 6 * 86400000,
      ),
      rows(`SELECT CASE
                    WHEN endpoint LIKE '%push.apple.com/%' THEN 'apple'
                    WHEN endpoint LIKE '%googleapis.com/%' THEN 'google'
                    WHEN endpoint LIKE '%push.services.mozilla.com/%' THEN 'mozilla'
                    WHEN endpoint LIKE '%notify.windows.com/%' THEN 'microsoft'
                    ELSE 'other' END AS svc, COUNT(*) AS n
                  FROM push_subs WHERE kind IS NOT 'ntfy' GROUP BY svc`),
      rows(`SELECT meta FROM kv WHERE key = ?1`, PUSH_CURSOR_KEY),
      rows(`SELECT kind, COUNT(*) AS n, MIN(at) AS oldest FROM push_queue GROUP BY kind`),
      rows(`SELECT value FROM kv WHERE key = 'push_ntfy_pause'`),
    ])
    const snap = parseMeta(snapRow[0]?.meta) || {}
    const channels = Number.isFinite(snap.n)
      ? [{ n: snap.n, live: snap.live }]
      : await rows(`SELECT COUNT(*) AS n, SUM(stream IS NOT NULL AND stream != '?') AS live FROM push_live`)
    const follows = Number.isFinite(snap.f) ? [{ n: snap.f }] : await rows(`SELECT COUNT(*) AS n FROM push_follow`)
    const side = (r) => (r.kind === 'ntfy' ? 'ntfy' : 'web')
    const kinds = Object.fromEntries(subs.map((r) => [side(r), r]))
    const queue = {}
    for (const r of queueRows) {
      const q = (queue[side(r)] ??= { n: 0, oldest: 0 })
      q.n += Number(r.n) || 0
      if (Number(r.oldest) && (!q.oldest || Number(r.oldest) < q.oldest)) q.oldest = Number(r.oldest)
    }
    const num = (v) => Number(v) || 0
    let pause = null
    try {
      pause = JSON.parse(pauseRow[0]?.value)
    } catch (e) {}
    const route = ntfyRoute(env)
    push = {
      subs: {
        web: num(kinds.web?.n),
        ntfy: num(kinds.ntfy?.n),
        today: num(kinds.web?.today) + num(kinds.ntfy?.today),
        week: num(kinds.web?.week) + num(kinds.ntfy?.week),
      },
      services: Object.fromEntries(services.map((r) => [r.svc, num(r.n)])),
      channels: num(channels[0]?.n),
      live: num(channels[0]?.live),
      follows: num(follows[0]?.n),
      queue,
      ntfy: {
        route,
        quota: env.NTFY_TOKEN ? null : NTFY_FREE_DAILY,
        sentToday: pushByDate[dayKey(0)]?.ok_ntfy || 0,
        pausedUntil: pause?.via === route && pause.until > Date.now() ? pause.until : 0,
        pauseCode: num(pause?.code),
      },
      daily: pushSince ? pushDaily.filter((d) => d.date >= pushSince) : [],
      week: pushWeek,
      since: pushSince,
    }
  } catch (e) {
    console.warn('stats des notifications :', e.message)
  }

  const view = (a) => ({
    ...a.total,
    platforms: a.platforms,
    returning: a.returning,
    loyalty: a.loyalty,
    retention: {
      ...a.ret,
      cohorts: Object.values(a.cohorts)
        .sort((x, y) => y.week.localeCompare(x.week))
        .slice(0, 5),
    },
    devices: a.devices,
    ext: a.ext,
    avgDays: a.total.known ? Math.round((a.totalDays / a.total.known) * 10) / 10 : 0,
    oldestFirst: a.oldestFirst,
    versions: Object.entries(a.versions)
      .map(([version, count]) => ({ version, count }))
      .sort((x, y) => y.count - x.count),
    daily: Object.values(a.daily),
  })
  const kindDaily = (kind) =>
    activeDaily.map((d) => {
      const k = byKindDate[kind][d.date]
      const known = k.ios + k.web + k.tvos + k.android
      return { date: d.date, total: d[kind], ...k, other: Math.max(0, d[kind] - known) }
    })
  const payload = {
    ...view(everyone),
    accounts: accounts.total,
    anonymous: anonymous.total,
    activeDaily,
    activeSince,
    health,
    push,
    ads: {
      since: adsSince,
      days: adsSince ? activeDaily.filter((d) => d.date >= adsSince).map((d) => ({ date: d.date, c: adsDays[d.date] || {} })) : [],
      hours: Object.entries(adsHours).map(([t, c]) => ({ t, c })),
    },
    split: {
      acct: { ...view(accounts), activeDaily: kindDaily('acct'), activeSince },
      anon: { ...view(anonymous), activeDaily: kindDaily('anon'), activeSince },
    },
    sources: (await readSources(env).catch(() => []))
      .filter((x) => x.name || x.country)
      .map(({ id, name, country }) => ({ id, name, country })),
    generatedAt: new Date().toISOString(),
  }
  return new Response(JSON.stringify(payload), {
    headers: { ...RESPONSE_HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  })
}

function jsonResponse(obj) {
  return new Response(JSON.stringify(obj), { headers: { ...RESPONSE_HEADERS, 'Content-Type': 'application/json' } })
}
function jsonError(msg, status, extra = {}) {
  return new Response(JSON.stringify({ error: msg, ...extra }), {
    status,
    headers: { ...RESPONSE_HEADERS, 'Content-Type': 'application/json' },
  })
}
function logCaught(where, e) {
  console.warn(`[${where}]`, e?.message || String(e))
}

const SERVER_ERRORS_KEY = 'fbmeta_errors'
// a repeated error would otherwise write to D1 many times a second
const SERVER_ERRORS_PER_MINUTE = 10
const serverErrorSeen = new Map()
const serverErrorBudget = { n: 0, until: 0 }
async function recordServerError(env, where, e) {
  console.error(`[${where}]`, e?.stack || e?.message || String(e))
  if (!env.DB) return
  const place = String(where).slice(0, 80)
  const now = Date.now()
  const seen = serverErrorSeen.get(place)
  if (seen && now - seen.at < 60 * 1000) {
    seen.n++
    return
  }
  if (serverErrorBudget.until <= now) Object.assign(serverErrorBudget, { n: 0, until: now + 60 * 1000 })
  if (++serverErrorBudget.n > SERVER_ERRORS_PER_MINUTE) return
  if (serverErrorSeen.size >= 200) serverErrorSeen.clear()
  serverErrorSeen.set(place, { at: now, n: 0 })
  try {
    let list = []
    try {
      list = JSON.parse((await store(env).get(SERVER_ERRORS_KEY)) || '[]')
    } catch (err) {
      list = []
    }
    if (!Array.isArray(list)) list = []
    const msg = String(e?.message || e).slice(0, 280)
    const same = list.findIndex((x) => x?.where === place && String(x.msg || '').replace(/ \(×\d+\)$/, '') === msg)
    const n = (same >= 0 ? Number(/ \(×(\d+)\)$/.exec(list[same].msg)?.[1]) || 1 : 0) + (seen?.n || 0) + 1
    if (same >= 0) list.splice(same, 1)
    list.unshift({ at: now, where: place, msg: n > 1 ? `${msg} (×${n})` : msg })
    await store(env).put(SERVER_ERRORS_KEY, JSON.stringify(list.slice(0, 50)), { expirationTtl: 14 * 86400 })
  } catch (err) {
    console.error('[errors] not saved', err?.message || err)
  }
}
async function readServerErrors(env) {
  try {
    const list = JSON.parse((await store(env).get(SERVER_ERRORS_KEY)) || '[]')
    return Array.isArray(list) ? list : []
  } catch (e) {
    logCaught('errors/read', e)
    return []
  }
}

function cleanErrors(list) {
  if (!Array.isArray(list)) return null
  const lines = list
    .slice(0, 20)
    .map((l) => cleanText(l, 240))
    .filter(Boolean)
  return lines.length ? lines.join('\n').slice(0, 2400) : null
}

// a log line may still hold tokens or passwords
function scrubSecrets(line) {
  return String(line)
    .replace(
      /([?&;](?:token|sig|signature|auth|access_token|oauth_token|refresh_token|client_secret|password|pwd|apikey|api_key)=)[^&\s"']+/gi,
      '$1…',
    )
    .replace(/\b(OAuth|Bearer)\s+[A-Za-z0-9._~+\/-]{8,}=*/gi, '$1 …')
}

function cleanJournal(list) {
  if (!Array.isArray(list)) return null
  const lines = list
    .slice(-FEEDBACK_JOURNAL_LINES)
    .map((l) => scrubSecrets(cleanText(String(l ?? '').replace(/[\r\n\t]+/g, ' '), FEEDBACK_JOURNAL_LINE)))
    .filter(Boolean)
  let size = 0,
    from = lines.length
  while (from > 0 && size + lines[from - 1].length + 1 <= FEEDBACK_JOURNAL_CHARS) size += lines[--from].length + 1
  const kept = lines.slice(from)
  return kept.length ? { text: kept.join('\n'), lines: kept.length } : null
}

async function saveFeedbackJournal(env, key, j, n) {
  if (!j) return
  const name = `${FEEDBACK_JOURNAL_PREFIX}${key}`
  let list = []
  try {
    const old = JSON.parse((await store(env).get(name)) || '[]')
    if (Array.isArray(old)) list = old
  } catch (e) {
    list = []
  }
  list.push({ n, at: Date.now(), l: j.lines, t: j.text })
  await store(env).put(name, JSON.stringify(list.slice(-FEEDBACK_JOURNALS_KEPT)), { expirationTtl: FEEDBACK_JOURNAL_TTL })
}

async function readJsonObject(request) {
  try {
    const v = await request.json()
    const body = v && typeof v === 'object' && !Array.isArray(v) ? v : null
    if (body) parsedBodies.set(request, body)
    return body
  } catch (e) {
    return null
  }
}
const parsedBodies = new WeakMap()

// admin tools, only open to tokens from these Twitch apps
let ADMIN_CLIENT_IDS = ['uyvqdqrz614y5wx5l4kev6c4ln7u9a', '1e68ku2ehgzy5cy0di3xvfy82sxpf6']
const adminToken = (who) => Boolean(who && ADMIN_IDS.includes(who.userId) && ADMIN_CLIENT_IDS.includes(who.clientId))

async function requireAdmin(request) {
  const who = await tokenIdentity(request)
  if (!who) return { denied: jsonError('Jeton Twitch manquant ou expiré', 401) }
  if (!adminToken(who)) return { denied: jsonError('Réservé au propriétaire', 403) }
  return { who }
}

async function handleAdminMe(request) {
  const who = await tokenIdentity(request)
  return jsonResponse({ login: who?.login ?? null, admin: adminToken(who), adminConfigured: ADMIN_IDS.length > 0 })
}

// owner dashboard
const STATS_KEEP_DAYS = 30
const STATS_RELAY_EVENTS_KEY = 'fbmeta_relay_events'
const statsHour = (t) => new Date(t).toISOString().slice(0, 13)
const STATS_HOUR_RE = /^\d{4}-\d\d-\d\dT\d\d$/

function statsRelays(env) {
  return String(env.STATS_RELAYS || '')
    .split(',')
    .map((s) => /^\s*([a-z0-9]{1,16})=(https?:\/\/[^\s]+?)\/*\s*$/.exec(s))
    .filter(Boolean)
    .map(([, src, url]) => ({ src, url }))
}

function mergeMinutes(old, fresh) {
  const out = {}
  for (const f of new Set([...Object.keys(old || {}), ...Object.keys(fresh || {})])) {
    if (!/^[a-z0-9]{1,10}$/.test(f)) continue
    const a = old?.[f],
      b = fresh?.[f]
    out[f] = Array.from({ length: 60 }, (_, i) => (Number.isFinite(b?.[i]) ? b[i] : Number.isFinite(a?.[i]) ? a[i] : null))
  }
  return out
}

function hourTotals(v) {
  const s = {},
    m = {}
  let n = 0
  for (const [f, list] of Object.entries(v)) {
    const known = list.filter((x) => x !== null)
    if (!known.length) continue
    n = Math.max(n, known.length)
    s[f] = Math.round(known.reduce((x, y) => x + y, 0) * 10) / 10
    m[f] = Math.max(...known)
  }
  return { n, s, m }
}

// the token key only travels over https
async function collectMinutes(env, now = Date.now()) {
  const relays = env.DB ? statsRelays(env) : []
  if (!relays.length) return {}
  await ensureSchema(env)
  const keys = await vapidKeys(env)
  const tok = await proxyTokenState(env, now)
  // sent even when empty, so a relay forgets a removed name
  const ta = await talkAgents(env, now)
  const state = {}
  const boots = []
  await Promise.all(
    relays.map(async ({ src, url }) => {
      state[src] = { ok: false }
      const lastKnown = await env.DB.prepare(`SELECT MAX(h) AS h FROM stats_minute WHERE src = ?1`).bind(src).first('h')
      const oldest = statsHour(now - 24 * 3600000)
      const from = lastKnown && lastKnown > oldest ? lastKnown : oldest
      const safe = /^https:\/\//.test(url) || /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(url)
      const token = tok.raw && tok.mode !== 'off' && safe ? { tk: tok.raw, tm: tok.mode } : { tm: 'off' }
      let got
      try {
        const body = JSON.stringify({ from, ...token, ta })
        const sha = b64u.enc(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body)))
        const jwt = await vapidJwt(keys, { exp: Math.floor(now / 1000) + 300, sha, jti: crypto.randomUUID() })
        const res = await fetch(`${url}/minutes`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}` },
          body,
          signal: AbortSignal.timeout(8000),
        })
        if (!res.ok) {
          state[src].error = `HTTP ${res.status}`
          return
        }
        got = await res.json()
      } catch (e) {
        state[src].error = 'injoignable'
        return
      }
      const version = /^[0-9a-f]{7,40}$/.test(String(got?.version || '')) ? got.version.slice(0, 7) : null
      state[src] = { ok: true, boot: Number(got?.boot) || 0, version }
      if (state[src].boot) boots.push({ src, at: state[src].boot, version })
      const inRange = ([h]) => STATS_HOUR_RE.test(h) && h >= from && h <= statsHour(now)
      const hours = Object.entries(got?.hours || {})
        .filter(inRange)
        .slice(-26)
      const seen = Object.entries(got?.clients && typeof got.clients === 'object' ? got.clients : {})
        .filter(inRange)
        .slice(-26)
        .map(([h, v]) => [h, cleanClientHour(v)])
        .filter(([, v]) => v)
      if (!hours.length && !seen.length) return
      const [{ results }, { results: had }] = await Promise.all([
        env.DB.prepare(`SELECT h, v FROM stats_minute WHERE src = ?1 AND h >= ?2`).bind(src, from).all(),
        seen.length ? env.DB.prepare(`SELECT h, v FROM stats_clients WHERE src = ?1 AND h >= ?2`).bind(src, from).all() : { results: [] },
      ])
      const old = Object.fromEntries((results || []).map((r) => [r.h, parseMeta(r.v)]))
      const oldClients = Object.fromEntries((had || []).map((r) => [r.h, parseMeta(r.v)]))
      await env.DB.batch([
        ...hours.map(([h, v]) => {
          const all = mergeMinutes(old[h], v)
          return env.DB.prepare(
            `INSERT INTO stats_minute (src, h, v, a) VALUES (?1, ?2, ?3, ?4)
                    ON CONFLICT(src, h) DO UPDATE SET v = excluded.v, a = excluded.a`,
          ).bind(src, h, JSON.stringify(all), JSON.stringify(hourTotals(all)))
        }),
        ...seen.map(([h, v]) =>
          env.DB.prepare(
            `INSERT INTO stats_clients (src, h, v) VALUES (?1, ?2, ?3)
                ON CONFLICT(src, h) DO UPDATE SET v = excluded.v`,
          ).bind(src, h, JSON.stringify(mergeClientHour(oldClients[h], v, state[src].boot))),
        ),
      ])
      try {
        await alertOutsiders(env, src, seen, now)
      } catch (e) {
        logCaught('minutes/alert', e)
      }
    }),
  )
  await noteRelayBoots(env, boots)
  if (Math.random() < 0.01) {
    const old = statsHour(now - STATS_KEEP_DAYS * 86400000)
    await env.DB.batch(
      ['stats_minute', 'stats_hour', 'stats_clients'].map((t) => env.DB.prepare(`DELETE FROM ${t} WHERE h < ?1`).bind(old)),
    )
  }
  return state
}

const PROXY_DEVICES = ['web', 'ios', 'tv', 'android', 'other']
const PROXY_COUNTS = ['ok', 'none', 'bad', 'exp', 'off']
const PROXY_REASONS = ['bad', 'expired', 'shared', 'unknown', 'loop']
const PROXY_KINDS = ['live', 'seg', 'usher', 'vod', 'other']
const PROXY_LIST_MAX = 20
const PROXY_ALERT_REQ = 300
const PROXY_ALERT_BAD = 20
const PROXY_ALERTS_PER_PASS = 3
const PROXY_ALERT_PREFIX = 'pxalert_'
const PROXY_REASON_TEXT = {
  bad: 'forged token',
  expired: 'expired token, again and again',
  shared: 'token shared across networks',
  unknown: 'unknown agent without our Origin',
  loop: 'loop on a dead playlist',
}
const RELAY_NAMES = { paris: 'Paris', moldova: 'Moldova' }

const proxyInt = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.min(1e9, Math.round(Number(v))) : 0)
const proxyCounts = (o) => Object.fromEntries(PROXY_COUNTS.map((k) => [k, proxyInt(o?.[k])]))
const proxyTime = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.min(4102444800000, Math.round(Number(v))) : 0)
const proxyLine = (v, max) => cleanText(String(v ?? '').replace(/\s+/g, ' '), max)

function cleanClientHour(v) {
  if (!v || typeof v !== 'object') return null
  const dev = Object.fromEntries(PROXY_DEVICES.map((d) => [d, proxyCounts(v.dev?.[d])]))
  const list = (Array.isArray(v.list) ? v.list : [])
    .slice(0, PROXY_LIST_MAX)
    .map((c) => {
      if (!/^[A-Za-z0-9_-]{8}$/.test(String(c?.id || ''))) return null
      const why = PROXY_REASONS.filter((w) => Array.isArray(c.why) && c.why.includes(w))
      if (!why.length) return null
      return {
        id: c.id,
        ua: proxyLine(c.ua, 120),
        origin: proxyLine(c.origin, 60),
        dev: PROXY_DEVICES.includes(c.dev) ? c.dev : 'other',
        why,
        ext: c.ext === true,
        req: proxyInt(c.req),
        e4: proxyInt(c.e4),
        n: proxyCounts(c.n),
        kinds: PROXY_KINDS.filter((k) => Array.isArray(c.kinds) && c.kinds.includes(k)),
        chans: proxyInt(c.chans),
        first: proxyTime(c.first),
        last: proxyTime(c.last),
      }
    })
    .filter(Boolean)
  return { dev, list }
}

function addClientHours(a, b) {
  if (!a) return b || null
  if (!b) return a
  const dev = Object.fromEntries(
    PROXY_DEVICES.map((d) => [d, Object.fromEntries(PROXY_COUNTS.map((k) => [k, (a.dev?.[d]?.[k] || 0) + (b.dev?.[d]?.[k] || 0)]))]),
  )
  const list = [...(a.list || []), ...(b.list || [])].sort((x, y) => y.ext - x.ext || y.req - x.req).slice(0, PROXY_LIST_MAX)
  return { dev, list }
}

function mergeClientHour(old, fresh, boot) {
  if (!old || typeof old !== 'object' || !old.cur) return { boot, prev: null, cur: fresh }
  if (old.boot === boot) return { boot, prev: old.prev || null, cur: fresh }
  return { boot, prev: addClientHours(old.prev, old.cur), cur: fresh }
}
const clientHourView = (row) => (row && typeof row === 'object' ? addClientHours(row.prev, row.cur) : null)

function outsiderAlertText(src, c) {
  const tick = (s) =>
    String(s || '')
      .replace(/`/g, "'")
      .replace(/\s+/g, ' ')
      .trim()
  const ua = tick(c.ua) || '(none)'
  const at = (t) => `<t:${Math.floor(t / 1000)}:t>`
  return [
    `🛰️ **Outside use of the proxy** on the ${RELAY_NAMES[src] || src} relay`,
    `Client \`${c.id}\` · agent \`${ua}\` · ${c.origin ? `origin \`${tick(c.origin)}\`` : 'no Origin'}`,
    `Why: ${c.why.map((w) => PROXY_REASON_TEXT[w] || w).join(', ')}`,
    `Requests in the hour: ${c.req} (valid token ${c.n.ok}, none ${c.n.none}, forged ${c.n.bad}, expired ${c.n.exp}) · ${c.chans} channel(s) or VOD(s) · ${c.kinds.join(', ') || '—'}`,
    c.first ? `Seen ${at(c.first)} → ${at(c.last || c.first)}` : '',
    `Dashboard: <${USAGE_ORIGINS[0]}/dashboard#outside>`,
  ]
    .filter(Boolean)
    .join('\n')
}

async function alertOutsiders(env, src, hours, now = Date.now()) {
  const hook = String(env.ALERT_WEBHOOK || '').trim()
  if (!hook || !env.DB) return
  const recent = statsHour(now - 3600000),
    day = new Date(now).toISOString().slice(0, 10)
  const picked = new Map()
  for (const [h, v] of hours) {
    if (h < recent) continue
    for (const c of v.list) {
      if (c.ext && !picked.has(c.id) && (c.req >= PROXY_ALERT_REQ || c.n.bad >= PROXY_ALERT_BAD)) picked.set(c.id, c)
    }
  }
  let sent = 0
  for (const c of picked.values()) {
    if (sent >= PROXY_ALERTS_PER_PASS) break
    const key = `${PROXY_ALERT_PREFIX}${src}_${day}_${c.id}`
    if ((await store(env).get(key)) !== null) continue
    await store(env).put(key, '1', { expirationTtl: 2 * 86400 })
    await discordHook(hook, { username: 'Unblock', allowed_mentions: { parse: [] }, content: outsiderAlertText(src, c) })
    sent++
  }
}

async function proxyTokenView(env) {
  const st = await proxyTokenState(env)
  return { mode: st.mode, key: Boolean(st.key), from: st.from }
}

async function handleAdminProxyToken(request, env, ctx) {
  const { denied } = await requireAdmin(request)
  if (denied) return denied
  if (!env.DB) return jsonError("Base D1 'DB' non liée au Worker.", 500)
  if (request.method === 'GET') return jsonResponse(await proxyTokenView(env))
  if (request.method !== 'POST') return jsonError('Method Not Allowed', 405)
  const body = await readJsonObject(request)
  if (!body || !PROXY_TOKEN_MODES.includes(body.mode)) return jsonError('Mode inconnu (off, count ou enforce)', 400)
  await store(env).put(PROXY_TOKEN_MODE_KEY, body.mode)
  proxyTokenMem = null
  const view = await proxyTokenView(env)
  const push = collectMinutes(env).catch((e) => logCaught('token/push', e))
  if (ctx?.waitUntil) ctx.waitUntil(push)
  else await push
  return jsonResponse({ ok: true, ...view })
}

async function noteRelayBoots(env, boots) {
  if (!boots.length) return
  let list = []
  try {
    list = JSON.parse((await store(env).get(STATS_RELAY_EVENTS_KEY)) || '[]')
  } catch (e) {
    list = []
  }
  if (!Array.isArray(list)) list = []
  const fresh = boots.filter((b) => !list.some((x) => x.src === b.src && x.at === b.at))
  if (!fresh.length) return
  list.push(...fresh)
  await store(env).put(STATS_RELAY_EVENTS_KEY, JSON.stringify(list.sort((a, b) => a.at - b.at).slice(-100)))
}

async function handleAdminDashboard(url, request, env) {
  const { denied } = await requireAdmin(request)
  if (denied) return denied
  if (!env.DB) return jsonError("Base D1 'DB' non liée au Worker.", 500)
  await ensureSchema(env)
  const now = Date.now()
  const asked = (k) => (STATS_HOUR_RE.test(url.searchParams.get(k) || '') ? url.searchParams.get(k) : null)
  const to = asked('to') || statsHour(now)
  const toAt = Date.parse(`${to}:00:00Z`)
  if (Number.isNaN(toAt)) return jsonError('Période invalide', 400)
  const floor = statsHour(toAt - 48 * 3600000)
  const from = asked('from') && asked('from') > floor ? asked('from') : asked('from') ? floor : statsHour(toAt - 5 * 3600000)
  const days = Math.min(STATS_KEEP_DAYS, Math.max(0, Math.floor(Number(url.searchParams.get('days')) || 0)))
  let state = {}
  try {
    state = await collectMinutes(env, now)
  } catch (e) {
    logCaught('dashboard/collect', e)
  }

  const since = statsHour(now - days * 86400000)
  const fromAt = Date.parse(`${from}:00:00Z`),
    end = toAt + 3600000
  const range = (prefix) =>
    env.DB.prepare(`SELECT key, meta FROM kv WHERE key >= ?1 AND key < ?2 AND ${alive(now)} ORDER BY key DESC LIMIT 200`)
      .bind(prefix + fromAt.toString(36), prefix + end.toString(36))
      .all()
      .then((r) => r.results || [])
  const [minutes, hourly, active, reports, audit, errors, boots, clientRows, token] = await Promise.all([
    env.DB.prepare(`SELECT src, h, v FROM stats_minute WHERE h >= ?1 AND h <= ?2`)
      .bind(from, to)
      .all()
      .then((r) => r.results || []),
    days
      ? env.DB.prepare(`SELECT src, h, a FROM stats_minute WHERE h >= ?1`)
          .bind(since)
          .all()
          .then((r) => r.results || [])
      : [],
    days
      ? env.DB.prepare(`SELECT h, metric, n FROM stats_hour WHERE h >= ?1`)
          .bind(since)
          .all()
          .then((r) => r.results || [])
      : [],
    range(FEEDBACK_PREFIX),
    range(AUDIT_PREFIX),
    readServerErrors(env),
    store(env)
      .get(STATS_RELAY_EVENTS_KEY)
      .then((t) => JSON.parse(t || '[]'))
      .catch(() => []),
    env.DB.prepare(`SELECT src, h, v FROM stats_clients WHERE h >= ?1 AND h <= ?2`)
      .bind(from, to)
      .all()
      .then((r) => r.results || []),
    proxyTokenView(env),
  ])
  const inside = (at) => at >= fromAt && at < end
  const clients = clientRows.map((r) => ({ src: r.src, h: r.h, ...(clientHourView(parseMeta(r.v)) || { dev: {}, list: [] }) }))
  const events = [
    ...reports
      .map((r) => ({ key: r.key, m: parseMeta(r.meta) || {} }))
      .filter((r) => FEEDBACK_KEY_RE.test(r.key) && r.m.at)
      .map(({ m }) => ({
        at: m.at,
        type: 'report',
        kind: m.k || 'other',
        text: String(m.m || '').slice(0, 140),
        platform: m.p || '?',
        version: m.v || '?',
      })),
    ...audit
      .map((r) => parseMeta(r.meta))
      .filter((m) => m?.at)
      .map((m) => ({ at: m.at, type: 'admin', text: String(m.what || '').slice(0, 140), from: m.from })),
    ...errors.map((e) => ({ at: e.at, type: 'error', text: `${e.where} : ${String(e.msg || '').slice(0, 200)}` })),
    ...(Array.isArray(boots) ? boots : []).map((b) => ({ at: b.at, type: 'relay', src: b.src, version: b.version })),
    ...clients.flatMap((r) =>
      r.list
        .filter((c) => c.first)
        .map((c) => ({
          at: c.first,
          type: c.ext ? 'outside' : 'loop',
          src: r.src,
          why: c.why,
          text: `${c.id} · ${c.ua || 'sans agent'} · ${c.req} requêtes`,
        })),
    ),
  ]
    .filter((e) => inside(e.at))
    .sort((a, b) => b.at - a.at)
    .slice(0, 300)

  const rows = (list, col) =>
    `[${list.map((r) => `{"src":${JSON.stringify(r.src)},"h":${JSON.stringify(r.h)},"${col}":${r[col]}}`).join(',')}]`
  const body =
    `{"generatedAt":${now},"from":${JSON.stringify(from)},"to":${JSON.stringify(to)},` +
    `"relays":${JSON.stringify(state)},"minutes":${rows(minutes, 'v')},"hourly":${rows(hourly, 'a')},` +
    `"active":${JSON.stringify(active.map((r) => [r.h, r.metric, r.n]))},"events":${JSON.stringify(events)},` +
    `"clients":${JSON.stringify(clients)},"token":${JSON.stringify(token)}}`
  return new Response(body, { headers: { ...RESPONSE_HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })
}

async function listUsage(env) {
  const out = []
  let cursor
  do {
    const page = await store(env).list({ prefix: USAGE_PREFIX, limit: 1000, cursor })
    out.push(...page.keys)
    cursor = page.list_complete ? undefined : page.cursor
  } while (cursor)
  return out
}

async function handleAdminUsage(request, env) {
  const { denied } = await requireAdmin(request)
  if (denied) return denied
  const keys = await listUsage(env)
  const entries = keys
    .map(({ name, metadata: m = {} }) => ({
      key: name,
      kind: m.k === 'a' ? 'account' : 'anonymous',
      login: m.l || null,
      platforms: m.ps || m.p || 'ios',
      version: m.v || '?',
      first: m.first || null,
      last: m.last || null,
      days: m.days || 1,
    }))
    .sort((a, b) => String(b.last).localeCompare(String(a.last)))
  return new Response(JSON.stringify({ entries }), {
    headers: { ...RESPONSE_HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  })
}

async function handleAdminUsageDelete(request, env) {
  if (request.method !== 'POST') return jsonError('Method Not Allowed', 405)
  const { denied } = await requireAdmin(request)
  if (denied) return denied
  let body
  if (!(body = await readJsonObject(request))) return jsonError('JSON invalide', 400)
  const target = String(body.target || '')
  const keys = await listUsage(env)
  const match = {
    key: (k) => k.name === body.key,
    anon: (k) => k.metadata?.k !== 'a',
    'anon-web': (k) => k.metadata?.k !== 'a' && (k.metadata?.ps || k.metadata?.p) === 'web',
    once: (k) => (k.metadata?.days || 1) <= 1,
    all: () => true,
  }[target]
  if (!match) return jsonError('Cible inconnue', 400)
  if (target === 'key' && !String(body.key || '').startsWith(USAGE_PREFIX)) return jsonError('Clé invalide', 400)
  const doomed = keys.filter(match).slice(0, 500)
  await store(env).deleteKeys(doomed.map((k) => k.name))
  await dropStatsCache(env)
  return jsonResponse({ ok: true, deleted: doomed.length, remaining: keys.filter(match).length - doomed.length })
}

async function handleAdminSyncDelete(request, env) {
  if (request.method !== 'POST') return jsonError('Method Not Allowed', 405)
  const { denied } = await requireAdmin(request)
  if (denied) return denied
  let body
  if (!(body = await readJsonObject(request))) return jsonError('JSON invalide', 400)
  const login = String(body.login || '')
    .trim()
    .toLowerCase()
  if (!LOGIN_RE.test(login)) return jsonError('Nom invalide', 400)
  const d = await twitchGQL('query($l: String!) { user(login: $l) { id } }', { l: login })
  const id = d?.data?.user?.id
  if (!id) return jsonError('Compte introuvable', 404)
  const found = { sync: 0, settings: 0 }
  for (const [kind, key] of [
    ['sync', `user_${id}`],
    ['settings', prefsKey(id)],
  ]) {
    if (!(await store(env).get(key))) continue
    found[kind]++
    await store(env).delete(key)
  }
  return jsonResponse({ ok: true, existed: found.sync + found.settings > 0, found })
}

// announcements
const ANNOUNCEMENT_KEY = 'announcement'
let announcementCache = null

async function readAnnouncement(env) {
  if (announcementCache && announcementCache.until > Date.now()) {
    const v = announcementCache.value
    return v && v.until > Date.now() ? v : null
  }
  let value = null
  try {
    value = await store(env).get(ANNOUNCEMENT_KEY, 'json')
  } catch (e) {
    logCaught('announcement/read', e)
  }
  if (value && !(value.until > Date.now())) value = null
  announcementCache = { value, until: Date.now() + 60 * 1000 }
  return value
}

const ANNOUNCE_TEMPLATES_KEY = 'announcement_templates'
const ANNOUNCE_TEMPLATES_OFFERED_KEY = 'announcement_templates_offered'
const ANNOUNCE_TEMPLATES_MAX = 30
const DEFAULT_ANNOUNCE_TEMPLATES = [
  {
    id: 'star',
    name: '⭐ Star the repo',
    title: 'Enjoying Unblock?',
    message: 'A ⭐ on GitHub helps more people find the project, and it only takes a second.',
    link: 'https://github.com/emiliioaguirre/Unblock',
  },
  {
    id: 'bug',
    name: '🐞 Report a bug',
    title: 'Something not working?',
    message:
      'A video that won’t load, a chat that freezes, something that looks wrong? Tell us in a few taps: your report includes the details we need to find the cause and fix it.',
    link: '',
    action: 'bug',
  },
  {
    id: 'idea',
    name: '💡 Suggest an idea',
    title: 'Got an idea?',
    message:
      'A feature you miss, or something that could work better? Send us your suggestion: we read every one, and plenty of them have already made it into the app.',
    link: '',
    action: 'idea',
  },
  {
    id: 'update',
    name: '🆕 After an update',
    title: 'New version: anything broken?',
    message: 'If something stopped working since the last update, report it right from here and we’ll fix it as soon as we can.',
    link: '',
    action: 'bug',
  },
  {
    id: 'feedback',
    name: '🙏 Bugs & ideas',
    title: 'Help us improve Unblock',
    message:
      'Unblock is a community project, born from the annoying ads we all run into. Every report counts: a bug, an idea, anything. Send it from here and we’ll reply soon.',
    link: '',
    action: 'feedback',
  },
]
const FIRST_ANNOUNCE_TEMPLATES = ['star']

function cleanAnnounceAction(v) {
  return ['bug', 'idea', 'feedback'].includes(v) ? v : null
}

async function readAnnounceTemplates(env) {
  let list = null
  try {
    list = await store(env).get(ANNOUNCE_TEMPLATES_KEY, 'json')
  } catch (e) {}
  if (!Array.isArray(list)) return DEFAULT_ANNOUNCE_TEMPLATES
  let offered = null
  try {
    offered = await store(env).get(ANNOUNCE_TEMPLATES_OFFERED_KEY, 'json')
  } catch (e) {}
  const seen = new Set(Array.isArray(offered) ? offered : FIRST_ANNOUNCE_TEMPLATES)
  const have = new Set(list.map((x) => x?.id))
  const added = DEFAULT_ANNOUNCE_TEMPLATES.filter((x) => !seen.has(x.id) && !have.has(x.id))
  return added.length ? [...list, ...added].slice(0, ANNOUNCE_TEMPLATES_MAX) : list
}

function cleanAnnounceTemplates(list) {
  const out = []
  for (const [n, x] of list.slice(0, ANNOUNCE_TEMPLATES_MAX).entries()) {
    const name = cleanText(x?.name, 40)
    const title = cleanText(x?.title, 80)
    const message = cleanText(x?.message, 500)
    const link = cleanText(x?.link, 300)
    if (!name || (!title && !message) || (link && !/^https:\/\/[^\s]+$/i.test(link))) continue
    const id = /^[a-z0-9_-]{1,24}$/i.test(String(x?.id || '')) ? String(x.id) : `${Date.now().toString(36)}${n}`
    const action = cleanAnnounceAction(x?.action)
    out.push({ id, name, title, message, link, ...(action ? { action } : {}) })
  }
  return out
}

async function handleAnnouncementGet(request, env) {
  if (!env.DB) return jsonResponse({ announcement: null })
  const announcement = announcementFor(await readAnnouncement(env), request)
  return new Response(JSON.stringify({ announcement }), {
    headers: { ...RESPONSE_HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  })
}

function cleanAudience(a) {
  if (!a || typeof a !== 'object') return null
  const beforeBuild = Number.isInteger(a.beforeBuild) && a.beforeBuild > 0 && a.beforeBuild < 1e6 ? a.beforeBuild : null
  const only = beforeBuild ? 'ios' : ['ios', 'web'].includes(a.only) ? a.only : null
  return only ? { only, beforeBuild } : null
}

function appBuildOf(request) {
  const m = /^TwitchUnblock\/(\d+)\s+CFNetwork\//.exec(request.headers.get('User-Agent') || '')
  return m ? Number(m[1]) : null
}

function announcementFor(a, request) {
  if (!a?.audience) return a
  const build = appBuildOf(request)
  const web = new URL(request.url).searchParams.get('p') === 'web'
  const { only, beforeBuild } = a.audience
  if (only === 'ios' && build === null) return null
  if (only === 'web' && !web) return null
  if (beforeBuild && !(build < beforeBuild)) return null
  return a
}

async function handleAdminAnnouncement(request, env) {
  const { denied } = await requireAdmin(request)
  if (denied) return denied
  if (request.method === 'GET') {
    const announcement = await readAnnouncement(env)
    return jsonResponse({
      announcement,
      reactions: announcement ? await countReactions(env, announcement.id) : null,
      templates: await readAnnounceTemplates(env),
    })
  }
  if (request.method !== 'POST') return jsonError('Method Not Allowed', 405)
  let body
  if (!(body = await readJsonObject(request))) return jsonError('JSON invalide', 400)
  if (Array.isArray(body.templates)) {
    const templates = cleanAnnounceTemplates(body.templates)
    await store(env).put(ANNOUNCE_TEMPLATES_KEY, JSON.stringify(templates))
    await store(env).put(ANNOUNCE_TEMPLATES_OFFERED_KEY, JSON.stringify(DEFAULT_ANNOUNCE_TEMPLATES.map((x) => x.id)))
    return jsonResponse({ ok: true, templates })
  }
  announcementCache = null
  if (body.clear === true) {
    await store(env).delete(ANNOUNCEMENT_KEY)
    return jsonResponse({ ok: true, announcement: null })
  }
  const title = String(body.title || '')
    .trim()
    .slice(0, 80)
  const message = String(body.message || '')
    .trim()
    .slice(0, 500)
  if (!title && !message) return jsonError('Titre ou message requis', 400)
  let link = String(body.link || '')
    .trim()
    .slice(0, 300)
  if (link && !/^https:\/\/[^\s]+$/i.test(link)) return jsonError('Lien : https:// uniquement', 400)
  let prev = null
  if (body.edit === true) {
    try {
      prev = await store(env).get(ANNOUNCEMENT_KEY, 'json')
    } catch (e) {
      logCaught('announcement/edit', e)
    }
    if (!prev || !(prev.until > Date.now())) return jsonError('Aucune annonce en cours à modifier', 404)
  }
  let ttl
  if (prev && body.keepUntil === true) {
    ttl = Math.max(60, Math.round((prev.until - Date.now()) / 1000))
  } else {
    const hours = Math.min(24 * 30, Math.max(1 / 60, Number(body.hours) || 24))
    ttl = Math.round(hours * 3600)
  }
  const audience = Object.hasOwn(body, 'audience') ? cleanAudience(body.audience) : (prev?.audience ?? null)
  const action = Object.hasOwn(body, 'action') ? cleanAnnounceAction(body.action) : cleanAnnounceAction(prev?.action)
  const announcement = {
    id: prev && body.renotify !== true ? prev.id : Date.now().toString(36),
    title,
    message,
    link: link || null,
    ...(action ? { action } : {}),
    until: prev && body.keepUntil === true ? prev.until : Date.now() + ttl * 1000,
    createdAt: prev ? prev.createdAt : Date.now(),
    ...(prev ? { editedAt: Date.now() } : {}),
    ...(audience ? { audience } : {}),
  }
  await store(env).put(ANNOUNCEMENT_KEY, JSON.stringify(announcement), { expirationTtl: Math.max(60, ttl) })
  return jsonResponse({ ok: true, announcement })
}

// user reports and their discussions, only a hash of each token is stored
const FEEDBACK_PREFIX = 'fb_'
const FEEDBACK_PHOTO_PREFIX = 'fbimg_'
const FEEDBACK_KINDS = ['bug', 'idea', 'other']
const FEEDBACK_STATUSES = ['new', 'seen', 'accepted', 'progress', 'test', 'done', 'refused']
const FEEDBACK_TTL = 180 * 86400
const FEEDBACK_MAX_PHOTOS = 3
const FEEDBACK_MAX_PHOTO_B64 = 700000
const FEEDBACK_MAX_MESSAGES = 100
const FEEDBACK_KEY_RE = /^fb_[a-z0-9]{6,12}_[0-9a-f]{8}$/
const FEEDBACK_TOKEN_RE = /^[0-9a-f]{48}$/
// detailed logs are only read with the reports key, never sent to Discord
const FEEDBACK_JOURNAL_PREFIX = 'fblog_'
const FEEDBACK_JOURNAL_LINES = 400
const FEEDBACK_JOURNAL_LINE = 400
const FEEDBACK_JOURNAL_CHARS = 64 * 1024
const FEEDBACK_JOURNALS_KEPT = 3
const FEEDBACK_JOURNAL_TTL = 60 * 86400
// limits in memory only cover one instance, so daily ones are also kept in D1
const FEEDBACK_PER_PERSON = 10
const FEEDBACK_PER_NETWORK = 30
const FEEDBACK_PER_DAY = 300
const FEEDBACK_REPLIES_PER_DAY = 1000
// a full D1 database accepts no writes at all, so stop before that
const FEEDBACK_DB_MAX = 400 * 1024 * 1024
const feedbackHits = new Map()
const replyHits = new Map()
const threadHits = new Map()
const mineHits = new Map()
// never renewed, or reports found again through an account would look deleted
const FEEDBACK_ACCOUNT_KEY = 'fbmeta_acctkey'
let feedbackAccountHmac = null
// later reports need a verified account, anyone could sign with someone's login
const FEEDBACK_LINK_SINCE_KEY = 'fbmeta_linksince'
let feedbackLinkSince = 0
const FEEDBACK_HOOK_KEY = 'fbmeta_webhook'
const FEEDBACK_DISCORD_PREFIX = 'fbdc_'
const FEEDBACK_STATUS_LABELS = {
  new: 'New',
  seen: 'Seen',
  accepted: 'Accepted',
  progress: 'In progress',
  test: 'In test build',
  done: 'Done',
  refused: 'Declined',
}

function notifyDiscord(env, ctx, entry, photos = [], opts = {}) {
  const hook = env.FEEDBACK_WEBHOOK ? String(env.FEEDBACK_WEBHOOK) : ''
  const job = (async () => {
    if (opts.waitLink && opts.key && !entry.dt) {
      for (let i = 0; i < 5 && !entry.dt; i++) {
        await new Promise((r) => setTimeout(r, 2000))
        const { metadata } = await store(env).getWithMetadata(opts.key)
        if (metadata?.dt) entry = { ...entry, dt: metadata.dt }
      }
    }
    const r = hook ? await postFeedbackToDiscord(hook, entry, photos, opts) : { ok: false, status: 0, detail: 'missing' }
    if (r.thread && opts.key) await linkDiscordThread(env, opts.key, r.thread, r.thread !== entry.dt)
    const { thread, ...state } = r
    await store(env).put(FEEDBACK_HOOK_KEY, '', { metadata: { ...state, forum: Boolean(thread), at: Date.now() } })
    return r
  })().catch(() => ({ ok: false, status: 0, detail: 'error' }))
  if (ctx?.waitUntil) ctx.waitUntil(job)
  return job
}

async function linkDiscordThread(env, key, thread, fresh) {
  if (fresh && !(await store(env).patchMeta(key, 'dt', thread))) return
  await store(env).put(`${FEEDBACK_DISCORD_PREFIX}${thread}`, key, { expirationTtl: FEEDBACK_TTL })
}

async function listStoreKeys(env, prefix) {
  const out = []
  let cursor
  do {
    const page = await store(env).list({ prefix, limit: 1000, cursor })
    out.push(...page.keys)
    cursor = page.list_complete ? undefined : page.cursor
  } while (cursor && out.length < 5000)
  return out
}

function overLimit(map, key, max, period = 60 * 60 * 1000) {
  const now = Date.now()
  const hit = map.get(key)
  if (hit && hit.until >= now) return ++hit.n > max
  map.delete(key)
  if (map.size >= 5000) {
    for (const [k, v] of map) if (v.until < now) map.delete(k)
    if (map.size >= 4000) {
      ;[...map]
        .sort((a, b) => a[1].n - b[1].n)
        .slice(0, map.size - 4000)
        .forEach(([k]) => map.delete(k))
    }
  }
  map.set(key, { n: 1, until: now + period })
  return false
}

// an IPv6 user often has a whole /64, so count that instead of the address
function clientKey(request) {
  const ip = request.headers.get('CF-Connecting-IP') || ''
  if (!ip.includes(':')) return ip
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(ip)
  if (v4) return v4[1]
  const [head, tail] = ip.toLowerCase().split('::')
  const left = head ? head.split(':') : []
  const right = tail ? tail.split(':') : []
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right]
  return (
    groups
      .slice(0, 4)
      .map((g) => g.padStart(4, '0'))
      .join(':') + '::/64'
  )
}

function clientKey48(request) {
  const key = clientKey(request)
  return key.endsWith('::/64') ? `${key.split(':').slice(0, 3).join(':')}::/48` : key
}

const FEEDBACK_PHOTOS_PER_DAY = 60 * 1024 * 1024
const FEEDBACK_PHOTOS_PER_PERSON = 6 * 1024 * 1024
const FEEDBACK_PHOTOS_PER_NETWORK = 15 * 1024 * 1024

async function photoMetrics(day, who, group) {
  const bucket = async (prefix, id) => `${prefix}_${(await sha256hex(`photos|${day}|${id}`)).slice(0, 4)}`
  return [
    ['fb_photo_b64', FEEDBACK_PHOTOS_PER_DAY],
    [await bucket('fbp', who), FEEDBACK_PHOTOS_PER_PERSON],
    ...(group ? [[await bucket('fbq', `net|${group}`), FEEDBACK_PHOTOS_PER_NETWORK]] : []),
  ]
}
const photoCount = (env, day, metric, n) =>
  env.DB.prepare(
    `INSERT INTO stats_day (day, metric, n) VALUES (?1, ?2, ?3)
    ON CONFLICT(day, metric) DO UPDATE SET n = n + excluded.n RETURNING n`,
  ).bind(day, metric, n)

// only a daily hash is kept, never an address
async function photoAllowance(env, photos, who, group = '') {
  if (!photos.length) return photos
  const size = photos.reduce((n, p) => n + p.b64.length, 0)
  const day = new Date().toISOString().slice(0, 10)
  const metrics = await photoMetrics(day, who, group)
  let counts, dbSize
  try {
    await ensureSchema(env)
    const res = await env.DB.batch(metrics.map(([metric]) => photoCount(env, day, metric, size)))
    counts = res.map((r) => Number(r?.results?.[0]?.n) || 0)
    dbSize = Number(res[res.length - 1]?.meta?.size_after) || 0
  } catch (e) {
    console.warn('retours : plafond des photos illisible,', e.message)
    return photos
  }
  const why =
    counts[1] > FEEDBACK_PHOTOS_PER_PERSON
      ? 'part de la personne'
      : counts.length > 2 && counts[2] > FEEDBACK_PHOTOS_PER_NETWORK
        ? 'part du réseau'
        : counts[0] > FEEDBACK_PHOTOS_PER_DAY
          ? 'plafond du jour'
          : dbSize > FEEDBACK_DB_MAX
            ? 'base pleine'
            : null
  if (!why) return photos
  await env.DB.batch(metrics.map(([metric]) => photoCount(env, day, metric, -size))).catch(() => {})
  console.warn(
    `retours : photos refusées (${why} ; ${Math.round((counts[0] - size) / 1e6)} Mo aujourd'hui, base de ${Math.round(dbSize / 1e6)} Mo)`,
  )
  return []
}

async function dropFeedbackPhotos(env, key, ph, photos, who = null, group = '') {
  for (const n of ph)
    await store(env)
      .delete(`${FEEDBACK_PHOTO_PREFIX}${key}_${n}`)
      .catch((e) => logCaught('feedback/photos', e))
  if (who === null || !photos.length) return
  const size = photos.reduce((n, p) => n + p.b64.length, 0)
  const day = new Date().toISOString().slice(0, 10)
  const metrics = await photoMetrics(day, who, group)
  await env.DB.batch(metrics.map(([metric]) => photoCount(env, day, metric, -size))).catch((e) => logCaught('feedback/photos', e))
}

async function dbBytes(env) {
  try {
    return Number((await env.DB.prepare('SELECT 1').run())?.meta?.size_after) || 0
  } catch (e) {
    logCaught('db/size', e)
    return 0
  }
}

const cleanText = (v, max) =>
  String(v ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, max)

async function sha256hex(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

function cleanPhotos(list) {
  if (!Array.isArray(list)) return []
  const out = []
  for (const raw of list.slice(0, FEEDBACK_MAX_PHOTOS)) {
    const s = String(raw || '').replace(/^data:image\/[a-z]+;base64,/, '')
    if (!s || s.length > FEEDBACK_MAX_PHOTO_B64 || s.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(s)) continue
    try {
      atob(s)
    } catch {
      continue
    }
    const type = s.startsWith('/9j/')
      ? 'image/jpeg'
      : s.startsWith('iVBORw0KGgo')
        ? 'image/png'
        : s.startsWith('UklGR')
          ? 'image/webp'
          : null
    if (type) out.push({ type, b64: s })
  }
  return out
}

function b64Bytes(b64) {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}

async function saveFeedbackPhotos(env, key, photos, first) {
  const ids = []
  for (let i = 0; i < photos.length; i++) {
    const n = first + i
    await store(env).put(`${FEEDBACK_PHOTO_PREFIX}${key}_${n}`, photos[i].b64, {
      metadata: { t: photos[i].type },
      expirationTtl: FEEDBACK_TTL,
    })
    ids.push(n)
  }
  return ids
}

// reserved in one step, so two uploads can't overwrite each other's photos
async function reserveFeedbackPhotos(env, key, count) {
  if (!count) return 0
  await ensureSchema(env)
  const row = await env.DB.prepare(
    `UPDATE kv SET meta = json_set(COALESCE(meta, '{}'), '$.ph', COALESCE(json_extract(meta, '$.ph'), 0) + ?2)
        WHERE key = ?1 AND ${alive(Date.now())} RETURNING json_extract(meta, '$.ph') AS ph`,
  )
    .bind(key, count)
    .first()
  return row ? Number(row.ph) - count : null
}

async function updateFeedbackThread(env, key, change) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const read = await store(env).getWithMetadata(key)
    if (!read.metadata) return { gone: true }
    const out = await change(feedbackThread(read.value, read.metadata), read.metadata)
    if (!out?.thread || out.unchanged) return out
    if (await store(env).putIf(key, JSON.stringify(out.thread), { metadata: out.metadata, expirationTtl: FEEDBACK_TTL }, read)) return out
  }
  logCaught('feedback/update', new Error(`écriture concurrente sans fin : ${key}`))
  return { busy: true }
}

function feedbackThread(value, meta) {
  try {
    const t = JSON.parse(value || '')
    if (Array.isArray(t) && t.length) return t
  } catch (e) {}
  return [{ f: 'u', m: meta?.m || '', at: meta?.at || 0 }]
}

async function ownedFeedback(env, id, token) {
  if (!FEEDBACK_KEY_RE.test(String(id || '')) || !FEEDBACK_TOKEN_RE.test(String(token || ''))) return null
  const { value, metadata } = await store(env).getWithMetadata(id)
  if (!metadata?.h) return null
  if (
    metadata.h !== (await sha256hex(token)) &&
    !(feedbackLinked(metadata) && (await sameSecret(token, await feedbackAccountToken(env, id))))
  )
    return null
  return { meta: metadata, thread: feedbackThread(value, metadata) }
}

const feedbackLinked = (meta) => Boolean(meta?.tu) || meta?.ns === 't'

async function feedbackAccountToken(env, id) {
  if (!feedbackAccountHmac) {
    await ensureSchema(env)
    const fresh = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('')
    await env.DB.prepare(`INSERT INTO kv (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO NOTHING`).bind(FEEDBACK_ACCOUNT_KEY, fresh).run()
    const row = await env.DB.prepare(`SELECT value FROM kv WHERE key = ?1`).bind(FEEDBACK_ACCOUNT_KEY).first()
    if (!/^[0-9a-f]{64}$/.test(row?.value || '')) throw new Error('Clé des jetons de compte illisible')
    const raw = new Uint8Array(row.value.match(/../g).map((h) => parseInt(h, 16)))
    feedbackAccountHmac = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  }
  const sig = await crypto.subtle.sign('HMAC', feedbackAccountHmac, new TextEncoder().encode(`fb-account|${id}`))
  return [...new Uint8Array(sig).slice(0, 24)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

async function feedbackLinkStart(env) {
  if (feedbackLinkSince) return feedbackLinkSince
  await ensureSchema(env)
  await env.DB.prepare(`INSERT INTO kv (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO NOTHING`)
    .bind(FEEDBACK_LINK_SINCE_KEY, String(Date.now()))
    .run()
  const row = await env.DB.prepare(`SELECT value FROM kv WHERE key = ?1`).bind(FEEDBACK_LINK_SINCE_KEY).first()
  const since = Number(row?.value)
  if (!Number.isSafeInteger(since) || since <= 0) throw new Error('Date du rattachement illisible')
  feedbackLinkSince = since
  return since
}

// older clients don't know the test state, so they get in progress
function publicFeedback(id, meta, thread, testOk = false) {
  const st = (s) => (s === 'test' && !testOk ? 'progress' : s)
  const shown = testOk ? thread : thread.map((x) => (x?.s === 'test' ? { ...x, s: 'progress' } : x))
  return {
    id,
    kind: meta.k || 'other',
    status: st(meta.s || 'new'),
    updatedAt: meta.u || meta.at || 0,
    lastFrom: meta.r || 'u',
    thread: shown,
    ...(meta.bl ? { closed: true } : {}),
    ...(thread.length >= FEEDBACK_MAX_MESSAGES ? { full: true } : {}),
  }
}

const knowsTestStatus = (request) => new URL(request.url).searchParams.get('testStatus') === '1'

function feedbackName(body) {
  const nm = cleanText(String(body?.name ?? '').replace(/\s+/g, ' '), 30)
  if (!nm) return {}
  return { nm, ns: body.nameSource === 'twitch' && LOGIN_RE.test(nm) ? 't' : 'p' }
}

async function handleFeedback(request, env, ctx) {
  if (request.method !== 'POST') return jsonError('Method Not Allowed', 405)
  if (!env.DB) return jsonError("Base D1 'DB' non liée au Worker.", 500)
  if (BOT_UA.test(request.headers.get('User-Agent') || '')) return jsonResponse({ ok: true, ignored: true })

  let body
  if (!(body = await readJsonObject(request))) return jsonError('JSON invalide', 400)
  const message = cleanText(body.message, 2000)
  if (message.length < 5) return jsonError('Message trop court', 400)
  if (overLimit(feedbackHits, clientKey(request), 5)) {
    return jsonError('Trop de messages, réessaie dans une heure', 429)
  }
  if ((await dbBytes(env)) > FEEDBACK_DB_MAX) return jsonError('Retours en pause (base presque pleine), réessaie plus tard', 429)
  const fbDay = new Date().toISOString().slice(0, 10)
  const fbWho = `fbn_${(await sha256hex(`fb|${fbDay}|${clientKey(request)}`)).slice(0, 8)}`
  const fbNet = `fbw_${(await sha256hex(`fb|${fbDay}|net|${clientKey48(request)}`)).slice(0, 8)}`
  if (
    !(await takeNtfyLimits(env, [
      [fbWho, FEEDBACK_PER_PERSON],
      [fbNet, FEEDBACK_PER_NETWORK],
      ['fbd', FEEDBACK_PER_DAY],
    ]).catch(() => true))
  ) {
    return jsonError('Trop de messages aujourd\x27hui, réessaie demain', 429)
  }
  let info = body.info
  if (info && typeof info === 'object') {
    try {
      info = JSON.stringify(info)
    } catch (e) {
      info = ''
    }
  }
  const asked = cleanPhotos(body.photos)
  const photos = await photoAllowance(env, asked, clientKey(request), clientKey48(request))
  if (body.nameSource === 'twitch') await feedbackLinkStart(env).catch((e) => logCaught('feedback/link', e))

  const now = Date.now()
  const key = `${FEEDBACK_PREFIX}${now.toString(36)}_${crypto.randomUUID().slice(0, 8)}`
  const token = (crypto.randomUUID() + crypto.randomUUID()).replace(/-/g, '').slice(0, 48)
  const ph = await saveFeedbackPhotos(env, key, photos, 0)
  const journal = cleanJournal(body.journal)
  const entry = {
    k: FEEDBACK_KINDS.includes(body.kind) ? body.kind : 'other',
    m: message,
    c: cleanText(body.contact, 100) || null,
    ...feedbackName(body),
    p: PLATFORMS.includes(body.platform) ? body.platform : 'web',
    v: cleanText(body.version, 32) || '?',
    i: cleanText(info, 600) || null,
    el: cleanErrors(body.errors),
    at: now,
    s: 'new',
    u: now,
    r: 'u',
    n: 1,
    ph: ph.length,
    ...(journal ? { j: journal.lines } : {}),
    h: await sha256hex(token),
  }
  if (entry.ns === 't') {
    const who = await tokenIdentity(request).catch(() => null)
    if (who && who.login === entry.nm.toLowerCase()) entry.tu = who.userId
  }
  const thread = [{ f: 'u', m: message, at: now, ...(ph.length ? { ph } : {}), ...(journal ? { jl: journal.lines } : {}) }]
  await store(env).put(key, JSON.stringify(thread), { metadata: entry, expirationTtl: FEEDBACK_TTL })
  await saveFeedbackJournal(env, key, journal, 0).catch((e) => logCaught('feedback/journal', e))
  const hook = notifyDiscord(env, ctx, entry, photos, { key })
  if (!ctx?.waitUntil) await hook
  const dropped = asked.length - photos.length
  return jsonResponse({ ok: true, id: key, token, ...(dropped ? { photosDropped: dropped } : {}) })
}

async function handleFeedbackThread(request, env) {
  if (request.method !== 'POST') return jsonError('Method Not Allowed', 405)
  if (!env.DB) return jsonError("Base D1 'DB' non liée au Worker.", 500)
  if (overLimit(threadHits, clientKey(request), 600)) return jsonError('Trop de requêtes', 429)
  let body
  if (!(body = await readJsonObject(request))) return jsonError('JSON invalide', 400)
  const list = Array.isArray(body.items) ? body.items.slice(0, 30) : []
  const items = []
  for (const it of list) {
    const id = String(it?.id || '')
    const found = await ownedFeedback(env, id, it?.token)
    items.push(found ? publicFeedback(id, found.meta, found.thread, knowsTestStatus(request)) : { id, gone: true })
  }
  return new Response(JSON.stringify({ items }), {
    headers: { ...RESPONSE_HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  })
}

async function handleFeedbackMine(request, env) {
  if (request.method !== 'POST') return jsonError('Method Not Allowed', 405)
  if (!env.DB) return jsonError("Base D1 'DB' non liée au Worker.", 500)
  if (overLimit(mineHits, clientKey(request), 30)) return jsonError('Trop de requêtes', 429)
  const who = await tokenIdentity(request).catch(() => null)
  if (!who) return jsonError('Jeton Twitch manquant ou expiré', 401)
  const since = await feedbackLinkStart(env)
  // two queries, because an OR would not use the indexes
  const range = `key >= ?1 AND key < ?2 AND substr(key, 1, 3) = ?1 AND ${alive(Date.now())}`
  const [byAccount, byLogin] = await env.DB.batch([
    env.DB.prepare(
      `SELECT key, value, meta FROM kv WHERE json_extract(meta, '$.tu') = ?3 AND ${range}
                        ORDER BY key DESC LIMIT 30`,
    ).bind(FEEDBACK_PREFIX, prefixEnd(FEEDBACK_PREFIX), who.userId),
    env.DB.prepare(
      `SELECT key, value, meta FROM kv WHERE json_extract(meta, '$.ns') = 't'
                          AND lower(json_extract(meta, '$.nm')) = ?3 AND json_extract(meta, '$.tu') IS NULL
                          AND json_extract(meta, '$.at') < ?4 AND ${range}
                        ORDER BY key DESC LIMIT 30`,
    ).bind(FEEDBACK_PREFIX, prefixEnd(FEEDBACK_PREFIX), who.login, since),
  ])
  const results = [...(byAccount?.results || []), ...(byLogin?.results || [])]
    .sort((a, b) => (a.key < b.key ? 1 : a.key > b.key ? -1 : 0))
    .slice(0, 30)
  const items = []
  for (const row of results) {
    const meta = parseMeta(row.meta)
    if (!meta?.h || !FEEDBACK_KEY_RE.test(row.key)) continue
    items.push({
      ...publicFeedback(row.key, meta, feedbackThread(row.value, meta), knowsTestStatus(request)),
      token: await feedbackAccountToken(env, row.key),
      at: meta.at || 0,
    })
  }
  return new Response(JSON.stringify({ items }), {
    headers: { ...RESPONSE_HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  })
}

async function handleFeedbackReply(request, env, ctx) {
  if (request.method !== 'POST') return jsonError('Method Not Allowed', 405)
  if (!env.DB) return jsonError("Base D1 'DB' non liée au Worker.", 500)
  if (BOT_UA.test(request.headers.get('User-Agent') || '')) return jsonResponse({ ok: true, ignored: true })
  if (overLimit(replyHits, clientKey(request), 20)) {
    return jsonError('Trop de messages, réessaie dans une heure', 429)
  }
  let body
  if (!(body = await readJsonObject(request))) return jsonError('JSON invalide', 400)
  const id = String(body.id || '')
  const found = await ownedFeedback(env, id, body.token)
  if (!found) return jsonError('Retour introuvable', 404)
  const message = cleanText(body.message, 2000)
  const asked = cleanPhotos(body.photos)
  if (!message && !asked.length) return jsonError('Message vide', 400)
  const { meta, thread } = found
  if (meta.bl) return jsonError('This conversation was closed by the developer', 403, { closed: true })
  if (thread.length >= FEEDBACK_MAX_MESSAGES) return jsonError('Discussion trop longue', 409, { full: true })
  if ((await dbBytes(env)) > FEEDBACK_DB_MAX) return jsonError('Retours en pause (base presque pleine), réessaie plus tard', 429)
  if (!(await takeNtfyLimits(env, [['fbr', FEEDBACK_REPLIES_PER_DAY]]).catch(() => true))) {
    return jsonError('Trop de messages aujourd\x27hui, réessaie demain', 429)
  }
  const who = clientKey(request),
    net = clientKey48(request)
  const photos = await photoAllowance(env, asked, who, net)
  const dropped = asked.length - photos.length
  if (!message && !photos.length) return jsonError('Photos en pause pour aujourd’hui, réessaie demain', 429, { photosDropped: dropped })

  const now = Date.now()
  const first = await reserveFeedbackPhotos(env, id, photos.length)
  if (first === null) {
    await dropFeedbackPhotos(env, id, [], photos, who, net)
    return jsonError('Retour introuvable', 404)
  }
  const ph = await saveFeedbackPhotos(env, id, photos, first)
  const journal = cleanJournal(body.journal)
  let at = -1
  const out = await updateFeedbackThread(env, id, (th, m) => {
    if (m.bl) return { closed: true }
    if (th.length >= FEEDBACK_MAX_MESSAGES) return { full: true }
    at = th.length
    th.push({ f: 'u', m: message, at: now, ...(ph.length ? { ph } : {}), ...(journal ? { jl: journal.lines } : {}) })
    return { thread: th, metadata: { ...m, u: now, r: 'u', n: (m.n || 1) + 1, ...(journal ? { j: journal.lines } : {}) } }
  })
  if (out.thread && journal) await saveFeedbackJournal(env, id, journal, at).catch((e) => logCaught('feedback/journal', e))
  if (!out.thread) await dropFeedbackPhotos(env, id, ph, photos, who, net)
  if (out.gone) return jsonError('Retour introuvable', 404)
  if (out.closed) return jsonError('This conversation was closed by the developer', 403, { closed: true })
  if (out.full) return jsonError('Discussion trop longue', 409, { full: true })
  if (out.busy) return jsonError('Réessaie dans un instant', 503)
  const next = out.metadata
  const hook = notifyDiscord(env, ctx, { ...next, m: message, jl: journal?.lines || 0 }, photos, {
    key: id,
    inReplyTo: meta.m,
    waitLink: !next.dt && now - (meta.at || 0) < 120000,
  })
  if (!ctx?.waitUntil) await hook
  return jsonResponse({
    ok: true,
    item: publicFeedback(id, next, out.thread, knowsTestStatus(request)),
    ...(dropped ? { photosDropped: dropped } : {}),
  })
}

async function handleFeedbackPhoto(url, request, env) {
  if (!env.DB) return jsonError("Base D1 'DB' non liée au Worker.", 500)
  const id = String(url.searchParams.get('id') || '')
  const n = Number(url.searchParams.get('n'))
  if (!FEEDBACK_KEY_RE.test(id) || !Number.isInteger(n) || n < 0 || n > 999) return jsonError('Paramètres invalides', 400)
  const token = url.searchParams.get('token')
  let allowed = Boolean(token && (await ownedFeedback(env, id, token)))
  if (!allowed) allowed = !(await requireAdmin(request)).denied
  if (!allowed) return jsonError('Accès refusé', 403)
  const { value, metadata } = await store(env).getWithMetadata(`${FEEDBACK_PHOTO_PREFIX}${id}_${n}`)
  if (!value) return jsonError('Photo introuvable', 404)
  return new Response(b64Bytes(value), {
    headers: {
      ...RESPONSE_HEADERS,
      'Content-Type': ['image/jpeg', 'image/png', 'image/webp'].includes(metadata?.t) ? metadata.t : 'image/jpeg',
      'Cache-Control': 'private, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'",
    },
  })
}

function readableInfo(text) {
  try {
    const o = JSON.parse(text)
    if (o && typeof o === 'object') {
      const lines = Object.entries(o)
        .filter(([, v]) => v !== null && v !== '' && v !== false)
        .map(([k, v]) => `${k} : ${v}`)
      if (lines.length) return lines.join('\n')
    }
  } catch (e) {}
  return text
}

async function postFeedbackToDiscord(webhook, e, photos = [], { inReplyTo = null, test = false } = {}) {
  const KINDS = { bug: '🐞 Bug', idea: '💡 Idea', other: '💬 Other' }
  const COLORS = { bug: 0xeb0400, idea: 0x9147ff, other: 0x6b7280 }
  const kind = e.sg ? '💡 Suggestion' : KINDS[e.k] || KINDS.other
  const PLACES = { ios: 'iOS app', tvos: 'Apple TV app', android: 'Android app', discord: 'Discord', web: 'Website' }
  const fields = [{ name: 'Platform', value: `${PLACES[e.p] || PLACES.web} · ${e.v}`, inline: true }]
  if (e.nm) {
    const name = String(e.nm).replace(/[\\*_~|`>[\]()]/g, '\\$&')
    fields.push({ name: 'Name', value: `${name} (${e.ns === 't' ? 'Twitch' : 'nickname'})`, inline: true })
  }
  if (e.c) fields.push({ name: 'Contact', value: e.c, inline: true })
  if (inReplyTo) fields.push({ name: 'In reply to', value: inReplyTo.slice(0, 300) })
  else if (e.i) fields.push({ name: 'Info', value: readableInfo(e.i).slice(0, 1000) })
  if (!inReplyTo && e.el) fields.push({ name: 'Recent errors', value: `\`\`\`\n${String(e.el).slice(0, 990)}\n\`\`\`` })
  const journalLines = Number(inReplyTo ? e.jl : e.j) || 0
  if (journalLines) fields.push({ name: 'Detailed log', value: `${journalLines} lines attached (developer tool)` })
  const text = String(e.m || '').trim()
  const payload = {
    username: 'Unblock',
    allowed_mentions: { parse: [] },
    // on phones, Discord only copies the message text, never the embed
    ...(text ? { content: discordText(quietLinks(text)) } : {}),
    embeds: [
      {
        title: inReplyTo ? `↩️ Reply · ${kind}` : kind,
        ...(!text ? { description: '📷' } : text.length > 2000 ? { description: text.slice(0, 4000) } : {}),
        color: COLORS[e.k] ?? COLORS.other,
        fields,
        footer: { text: 'Reply from /stats' },
        timestamp: new Date(e.u || e.at).toISOString(),
      },
    ],
  }
  const first = String(inReplyTo ?? (e.sg && e.st ? e.st : e.m) ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  const who = e.nm ? `${e.nm} · ` : ''
  const threadName = test ? 'Webhook test' : `${kind} · ${who}${first || '📷'}`.slice(0, 100)
  return discordHook(webhook, payload, photoFiles(photos), { threadId: e.dt, threadName })
}

function discordText(text, max = 2000) {
  if (text.length <= max) return text
  let cut = text.slice(0, max - 1).replace(/<https?:\/\/[^\s>]*$/i, '')
  if (/[\ud800-\udbff]$/.test(cut)) cut = cut.slice(0, -1)
  return `${cut}…`
}

// no previews, or anyone could make the forum show an image or invite
function quietLinks(text) {
  return String(text)
    .replace(/(^|[^\w/.@-])((?:www\.)?discord(?:app)?\.(?:gg|com\/invite)\/)/gi, '$1https://$2')
    .replace(/<?(https?:\/\/[^\s<>]+)>?/gi, '<$1>')
}

function photoFiles(photos) {
  const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }
  const out = []
  photos.forEach((p, i) => {
    try {
      out.push({ bytes: b64Bytes(p.b64), type: p.type, name: `photo${i + 1}.${ext[p.type] || 'jpg'}` })
    } catch {}
  })
  return out
}

// Discord codes: 220001 needs a post, 220003 has no posts, 10003 the post is gone
async function discordHook(webhook, payload, files = [], { threadId = null, threadName = null } = {}) {
  const hook = String(webhook).trim()
  if (!/^https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks\//.test(hook)) return { ok: false, status: 0, detail: 'invalid' }
  const send = async (extra, thread) => {
    const url = new URL(hook)
    url.searchParams.set('wait', 'true')
    if (thread) url.searchParams.set('thread_id', thread)
    const body = JSON.stringify({ ...payload, ...extra })
    let init
    if (files.length) {
      const form = new FormData()
      form.append('payload_json', body)
      files.forEach((f, i) => form.append(`files[${i}]`, new Blob([f.bytes], { type: f.type }), f.name))
      init = { method: 'POST', body: form }
    } else {
      init = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }
    }
    const res = await fetch(url, init)
    const text = await res.text().catch(() => '')
    let data = null
    try {
      data = JSON.parse(text)
    } catch (err) {}
    return { res, data, text, inThread: Boolean(thread || extra.thread_name) }
  }
  try {
    let r = null
    if (threadId) {
      r = await send({}, threadId)
      if (!r.res.ok && threadName && r.data?.code === 10003) r = null
    }
    if (!r) {
      r = await send(threadName ? { thread_name: threadName } : {})
      if (r.res.status === 400 && r.data?.code === 220003) r = await send({})
      else if (r.res.status === 400 && r.data?.code === 220001) r = await send({ thread_name: (threadName || 'Unblock').slice(0, 100) })
    }
    if (r.res.ok) return { ok: true, status: r.res.status, thread: r.inThread ? r.data?.channel_id || null : null }
    const detail = r.text
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 200)
    return { ok: false, status: r.res.status, detail, retryAfter: Number(r.data?.retry_after) || 0 }
  } catch (err) {
    return { ok: false, status: 0, detail: String(err?.message || err).slice(0, 200) }
  }
}

function echoTeamToDiscord(env, ctx, meta, { message = '', photos = [], status = null, from = '/stats or the app' }) {
  if (!env.FEEDBACK_WEBHOOK || !meta?.dt) return Promise.resolve()
  const content = status
    ? `📌 Status: **${FEEDBACK_STATUS_LABELS[status] || status}** (from ${from})`
    : `💬 **Your reply** (from ${from})${message ? `\n${message}` : ''}`
  const payload = { username: 'Unblock', allowed_mentions: { parse: [] }, content: content.slice(0, 2000) }
  const job = discordHook(env.FEEDBACK_WEBHOOK, payload, photoFiles(photos), { threadId: meta.dt }).catch(() => {})
  if (ctx?.waitUntil) ctx.waitUntil(job)
  return job
}

function echoTeamUpdate(env, ctx, r, update, from) {
  const echo = from ? { ...update, from } : update
  const jobs = []
  if (!r.unchanged) jobs.push(echoTeamToDiscord(env, ctx, r.metadata, echo))
  for (const dt of r.dupThreads || []) jobs.push(echoTeamToDiscord(env, ctx, { dt }, echo))
  return Promise.all(jobs)
}

async function feedbackTeamUpdate(env, key, { message = '', photos = [], status = null, follow = true }) {
  if (status !== null && !FEEDBACK_STATUSES.includes(status)) return { error: 'État inconnu', code: 400 }
  if (status === null && !message && !photos.length) return { error: 'Message vide', code: 400 }
  const now = Date.now()
  let ph = []
  if (status === null && photos.length) {
    const first = await reserveFeedbackPhotos(env, key, photos.length)
    if (first === null) return { error: 'Retour introuvable', code: 404 }
    ph = await saveFeedbackPhotos(env, key, photos, first)
  }
  const out = await updateFeedbackThread(env, key, (thread, metadata) => {
    if (thread.length >= FEEDBACK_MAX_MESSAGES) return { error: 'Discussion trop longue', code: 409 }
    const next = { ...metadata, u: now, r: 'a', sa: now }
    if (status !== null) {
      if (status === (metadata.s || 'new')) return { metadata, thread, unchanged: true }
      thread.push({ f: 'a', s: status, at: now })
      next.s = status
    } else {
      thread.push({ f: 'a', m: message, at: now, ...(ph.length ? { ph } : {}) })
      next.n = (metadata.n || 1) + 1
    }
    return { thread, metadata: next }
  })
  if (ph.length && !out.thread) await dropFeedbackPhotos(env, key, ph, photos)
  if (out.gone) return { error: 'Retour introuvable', code: 404 }
  if (out.busy) return { error: 'Réessaie dans un instant', code: 503 }
  if (out.error) return out
  if (out.unchanged) {
    if (follow && status !== null && Array.isArray(out.metadata?.dups)) {
      const dupThreads = await followDups(env, out.metadata.dups, status)
      if (dupThreads.length) return { ...out, dupThreads }
    }
    return out
  }
  const { thread, metadata: next } = out
  if (next.dt) await linkDiscordThread(env, key, next.dt, false)
  const dupThreads = follow && status !== null && Array.isArray(next.dups) ? await followDups(env, next.dups, status) : []
  return { metadata: next, thread, ...(dupThreads.length ? { dupThreads } : {}) }
}

// 8 at most, D1 allows 50 queries per call and each change makes several
async function followDups(env, dups, status) {
  const threads = []
  let changed = 0
  for (const dup of dups.slice(0, 20)) {
    if (changed >= 8) break
    const d = await feedbackTeamUpdate(env, dup, { status, follow: false })
    if (d.error || d.unchanged) continue
    changed++
    if (d.metadata?.dt) threads.push(d.metadata.dt)
  }
  return threads
}

const SUGGEST_VOTE_PREFIX = 'sgv_'
const SUGGEST_COOLDOWN_PREFIX = 'sgcd_'
const SUGGEST_VOTES_SQL = `(SELECT COUNT(*) FROM kv v WHERE v.key >= 'sgv_' || f.key || '_' AND v.key < 'sgv_' || f.key || '\`'
    AND (v.expires IS NULL OR v.expires > ?1))`
const SUGGEST_META_SQL = 'CASE WHEN json_valid(f.meta) THEN f.meta END'
const RELAY_WATCH_KEY = 'fbmeta_relaywatch'
async function relayWatch(env, now = new Date()) {
  const hook = String(env.ALERT_WEBHOOK || '').trim()
  const relay = String(env.NTFY_RELAY || '')
    .trim()
    .replace(/\/+$/, '')
  if (!hook || !relay || !env.DB || now.getUTCMinutes() % 5) return
  const { metadata: prev } = await store(env).getWithMetadata(RELAY_WATCH_KEY)
  const st = { relayDown: 0, fails: 0, ...(prev || {}) }
  const before = JSON.stringify(st)
  let ok = false
  try {
    ok = (await fetch(`${relay}/health`, { signal: AbortSignal.timeout(10000) })).ok
  } catch (e) {
    logCaught('relay/health', e)
  }
  const t0 = now.getTime()
  const msgs = []
  st.fails = ok ? 0 : st.fails + 1
  if (st.fails >= 2 && !st.relayDown) {
    st.relayDown = t0
    msgs.push(`⚠️ **Relay unreachable** (<${relay}>): the video relay and ntfy notifications are down.`)
  }
  if (ok && st.relayDown) {
    msgs.push(`✅ **Relay is back** after ${Math.max(1, Math.round((t0 - st.relayDown) / 60000))} min.`)
    st.relayDown = 0
  }
  for (const content of msgs) await discordHook(hook, { username: 'Unblock', allowed_mentions: { parse: [] }, content })
  if (JSON.stringify(st) !== before) await store(env).put(RELAY_WATCH_KEY, '', { metadata: st })
}

async function handleAdminFeedback(request, env, ctx) {
  const { denied } = await requireAdmin(request)
  if (denied) return denied
  const listAll = (prefix) => listStoreKeys(env, prefix)
  const summary = (key, m) => ({
    key,
    kind: m.k || 'other',
    message: m.m || '',
    contact: m.c || null,
    platform: m.p || '?',
    name: m.nm || null,
    nameSource: m.nm ? (m.ns === 't' ? 'twitch' : 'pseudo') : null,
    version: m.v || '?',
    info: m.i || null,
    errors: m.el || null,
    at: m.at || 0,
    status: m.s || 'new',
    updatedAt: m.u || m.at || 0,
    lastFrom: m.r || 'u',
    count: m.n || 1,
    photos: m.ph || 0,
    seenAt: m.sa || 0,
  })
  const noStore = { ...RESPONSE_HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }

  if (request.method === 'POST') {
    let body
    if (!(body = await readJsonObject(request))) return jsonError('JSON invalide', 400)

    if (typeof body.seen?.key === 'string') {
      const key = body.seen.key
      if (!FEEDBACK_KEY_RE.test(key)) return jsonError('Clé invalide', 400)
      const now = Date.now()
      let before = 'new'
      const out = await updateFeedbackThread(env, key, (thread, metadata) => {
        before = metadata.s || 'new'
        const next = { ...metadata, sa: now }
        if (before === 'new' && thread.length < FEEDBACK_MAX_MESSAGES) {
          thread.push({ f: 'a', s: 'seen', at: now })
          Object.assign(next, { s: 'seen', u: now, r: 'a' })
        }
        return { thread, metadata: next }
      })
      if (out.gone) return jsonError('Retour introuvable', 404)
      if (out.busy) return jsonError('Réessaie dans un instant', 503)
      const { thread, metadata: next } = out
      if (next.s !== before) echoTeamToDiscord(env, ctx, next, { status: next.s })
      return jsonResponse({ ok: true, item: summary(key, next), thread })
    }

    const target = body.reply?.key ?? body.status?.key
    if (typeof target === 'string') {
      if (!FEEDBACK_KEY_RE.test(target)) return jsonError('Clé invalide', 400)
      const update = body.reply
        ? { message: cleanText(body.reply.message, 2000), photos: cleanPhotos(body.reply.photos) }
        : { status: String(body.status.status || '') }
      const r = await feedbackTeamUpdate(env, target, update)
      if (r.error) return jsonError(r.error, r.code)
      echoTeamUpdate(env, ctx, r, update)
      return jsonResponse({ ok: true, item: summary(target, r.metadata), thread: r.thread })
    }

    if (body.testWebhook === true) {
      const r = await notifyDiscord(
        env,
        null,
        { k: 'other', m: '✅ Webhook test from /stats: reports arrive here.', p: 'web', v: 'test', at: Date.now() },
        [],
        { test: true },
      )
      const { metadata } = await store(env).getWithMetadata(FEEDBACK_HOOK_KEY)
      return jsonResponse({ ok: Boolean(metadata?.ok), webhook: { configured: Boolean(env.FEEDBACK_WEBHOOK), last: metadata || null } })
    }
    if (typeof body.delete === 'string' && FEEDBACK_KEY_RE.test(body.delete)) {
      const { metadata } = await store(env).getWithMetadata(body.delete)
      await store(env).delete(body.delete)
      if (metadata?.dt) await store(env).delete(`${FEEDBACK_DISCORD_PREFIX}${metadata.dt}`)
      await store(env).deletePrefix(`${FEEDBACK_PHOTO_PREFIX}${body.delete}_`)
      await store(env).delete(`${FEEDBACK_JOURNAL_PREFIX}${body.delete}`)
      await store(env).deletePrefix(`${SUGGEST_VOTE_PREFIX}${body.delete}_`)
      return jsonResponse({ ok: true, deleted: 1 })
    }
    if (body.clear === true) {
      const all = await listAll(FEEDBACK_PREFIX)
      for (const p of [FEEDBACK_PREFIX, FEEDBACK_PHOTO_PREFIX, FEEDBACK_JOURNAL_PREFIX, FEEDBACK_DISCORD_PREFIX, SUGGEST_VOTE_PREFIX])
        await store(env).deletePrefix(p)
      return jsonResponse({ ok: true, deleted: all.length })
    }
    return jsonError('Action inconnue', 400)
  }

  const one = new URL(request.url).searchParams.get('key')
  if (one) {
    if (!FEEDBACK_KEY_RE.test(one)) return jsonError('Clé invalide', 400)
    const { value, metadata } = await store(env).getWithMetadata(one)
    if (!metadata) return jsonError('Retour introuvable', 404)
    return new Response(JSON.stringify({ item: summary(one, metadata), thread: feedbackThread(value, metadata) }), { headers: noStore })
  }
  const items = (await listAll(FEEDBACK_PREFIX))
    .map(({ name, metadata }) => summary(name, metadata || {}))
    .sort((a, b) => b.updatedAt - a.updatedAt)
  const { metadata: hook } = await store(env).getWithMetadata(FEEDBACK_HOOK_KEY)
  return new Response(
    JSON.stringify({
      items,
      webhook: { configured: Boolean(env.FEEDBACK_WEBHOOK), last: hook || null },
      serverErrors: await readServerErrors(env),
    }),
    { headers: noStore },
  )
}

// reports read with a key by tools/reports.mjs
const REPORTS_FAILS = 10
const REPORTS_LIST_DEFAULT = 50
const REPORTS_LIST_MAX = 200
const REPORTS_LIST_REPLIES = 5
const REPORTS_LIST_TEXT = 600
const reportsFailHits = new Map()
// only these fields go out, a modified client could add personal data
const REPORT_INFO_KEYS = [
  'app',
  'build',
  'device',
  'ios',
  'tvos',
  'android',
  'os',
  'browser',
  'screen',
  'lang',
  'page',
  'watching',
  'player',
  'account',
  'host',
]

// compares hashes in full, without stopping at the first difference
async function sameSecret(a, b) {
  const hash = async (s) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(s))))
  const [x, y] = await Promise.all([hash(a), hash(b)])
  let diff = 0
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i]
  return diff === 0
}

function reportsSince(v, now) {
  if (!v) return null
  const d = /^(\d{1,4})([mhdw])$/i.exec(v)
  if (d) return now - Number(d[1]) * { m: 60000, h: 3600000, d: 86400000, w: 604800000 }[d[2].toLowerCase()]
  if (!/^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/i.test(v)) return NaN
  const t = Date.parse(v)
  return Number.isFinite(t) ? t : NaN
}

const isoDate = (ms) => (Number(ms) > 0 ? new Date(Number(ms)).toISOString() : null)

function reportInfo(text) {
  if (!text) return null
  let o = null
  try {
    o = JSON.parse(text)
  } catch (e) {}
  const out = {}
  if (o && typeof o === 'object' && !Array.isArray(o)) {
    for (const k of REPORT_INFO_KEYS) {
      const v = o[k]
      if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) out[k] = v
      else if (typeof v === 'string' && v.trim()) out[k] = cleanText(v, 200)
    }
  } else {
    for (const [, k, v] of String(text).matchAll(/"([a-z]+)"\s*:\s*"((?:[^"\\]|\\.)*)"/g)) {
      if (!REPORT_INFO_KEYS.includes(k) || k in out) continue
      try {
        out[k] = cleanText(JSON.parse(`"${v}"`), 200)
      } catch (e) {}
    }
  }
  if (typeof out.page === 'string') out.page = out.page.split(/[?#]/)[0]
  return Object.keys(out).length ? out : null
}

function reportView(key, m, value, votes, full) {
  const thread = feedbackThread(value, m)
  const status = FEEDBACK_STATUSES.includes(m.s) ? m.s : 'new'
  const info = reportInfo(m.i)
  const cut = (s) => {
    const t = String(s ?? '')
    return full || t.length <= REPORTS_LIST_TEXT ? t : `${t.slice(0, REPORTS_LIST_TEXT - 1)}…`
  }
  const pics = (x) => (Array.isArray(x?.ph) ? x.ph.length : 0)
  const picNumbers = (x) => x.ph.filter((v) => Number.isInteger(v) && v >= 0 && v <= REPORT_PHOTO_MAX_N)
  const entries = thread.map((x, n) => ({
    n,
    from: x?.f === 'a' ? 'developer' : 'user',
    at: isoDate(x?.at),
    ...(x?.s ? { status: String(x.s), statusLabel: FEEDBACK_STATUS_LABELS[x.s] || String(x.s) } : { text: cut(x?.m) }),
    ...(pics(x) ? { photos: pics(x), photoNumbers: picNumbers(x) } : {}),
    ...(Number(x?.jl) > 0 ? { journalLines: Number(x.jl) } : {}),
  }))
  return {
    key,
    kind: FEEDBACK_KINDS.includes(m.k) ? m.k : 'other',
    suggestion: Boolean(m.sg),
    name: m.nm ? String(m.nm) : null,
    nameSource: m.nm ? (m.ns === 't' ? 'twitch' : 'pseudo') : null,
    ...(m.tu ? { nameVerified: true } : {}),
    platform: cleanText(m.p, 20) || 'web',
    version: cleanText(m.v, 60) || '?',
    build: typeof info?.build === 'string' ? info.build : null,
    createdAt: isoDate(m.at),
    updatedAt: isoDate(m.u || m.at),
    status,
    statusLabel: FEEDBACK_STATUS_LABELS[status],
    open: status !== 'done' && status !== 'refused' && !m.mg,
    lastFrom: m.r === 'a' ? 'developer' : 'user',
    closed: Boolean(m.bl),
    mergedInto: FEEDBACK_KEY_RE.test(String(m.mg || '')) ? m.mg : null,
    title: auditExcerpt(m.sg && m.st ? m.st : m.m, 100),
    message: String(m.m ?? ''),
    ...(m.sg ? { votes: Number(votes) || 0 } : {}),
    photos: thread.reduce((n, x) => n + pics(x), 0),
    info,
    errors: m.el ? String(m.el) : null,
    journalLines: Number(m.j) || 0,
    threadLength: thread.length,
    thread: full ? entries : entries.slice(-REPORTS_LIST_REPLIES),
  }
}

async function noteReportsRead(env, ctx, detail, what = 'reports.read') {
  const note = writeAudit(env, { who: 'REPORTS_KEY', from: 'key', what, detail }).catch((e) => logCaught('audit', e))
  if (ctx?.waitUntil) ctx.waitUntil(note)
  else await note
}

const REPORT_PHOTO_MAX_N = 999
const REPORT_PHOTO_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }

function imageTypeOf(bytes) {
  const at = (i, ...v) => bytes.length >= i + v.length && v.every((x, k) => bytes[i + k] === x)
  if (at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg'
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png'
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp'
  return null
}

async function reportsPhoto(env, ctx, url, reply) {
  const id = String(url.searchParams.get('id') || '').trim()
  if (!FEEDBACK_KEY_RE.test(id)) return reply({ error: 'Clé de retour invalide' }, 400)
  const raw = String(url.searchParams.get('n') ?? '').trim()
  if (!/^\d{1,3}$/.test(raw)) return reply({ error: `n : numéro de photo, 0 à ${REPORT_PHOTO_MAX_N}` }, 400)
  const n = Number(raw)
  const { value } = await store(env).getWithMetadata(`${FEEDBACK_PHOTO_PREFIX}${id}_${n}`)
  let bytes = null
  if (value) {
    try {
      bytes = b64Bytes(value)
    } catch (e) {}
  }
  const type = bytes ? imageTypeOf(bytes) : null
  await noteReportsRead(env, ctx, `${id} #${n}${!value ? ' — not found' : !type ? ' — refused' : ''}`, 'reports.photo')
  if (!value) return reply({ error: 'Photo introuvable' }, 404)
  if (!type) return reply({ error: 'Type refusé : seulement JPEG, PNG ou WebP' }, 415)
  return new Response(bytes, {
    headers: {
      'Content-Type': type,
      'Content-Disposition': `attachment; filename="${id}_${n}.${REPORT_PHOTO_EXT[type]}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    },
  })
}

const REPORTS_SET_STATUSES = ['done', 'refused', 'accepted', 'progress', 'test', 'seen']
const REPORTS_REPLY_MAX = 2000
const REPORTS_TOOL = "the developer's tool"

async function reportsAction(request, env, ctx, reply) {
  const body = await readJsonObject(request)
  if (!body) return reply({ error: 'JSON invalide' }, 400)

  if (body.action === 'reply') {
    const key = String(body.key ?? '').trim()
    if (!FEEDBACK_KEY_RE.test(key)) return reply({ error: 'Clé de retour invalide' }, 400)
    if (typeof body.message !== 'string') return reply({ error: 'message : du texte' }, 400)
    const message = cleanText(body.message, REPORTS_REPLY_MAX + 1)
    if (!message) return reply({ error: 'Message vide' }, 400)
    if (message.length > REPORTS_REPLY_MAX) return reply({ error: `Message trop long : ${REPORTS_REPLY_MAX} caractères au plus` }, 400)
    const status = body.status === undefined || body.status === null || body.status === '' ? null : String(body.status).trim()
    if (status !== null && !REPORTS_SET_STATUSES.includes(status))
      return reply({ error: `status : ${REPORTS_SET_STATUSES.join(', ')}` }, 400)
    const { metadata: m } = await store(env).getWithMetadata(key)
    if (!m) return reply({ error: 'Retour introuvable' }, 404)
    const update = { message, photos: [] }
    const r = await feedbackTeamUpdate(env, key, update)
    if (r.error) return reply({ error: r.error }, r.code)
    const echoed = echoTeamUpdate(env, ctx, r, update, REPORTS_TOOL)
    await noteReportsRead(env, ctx, `${key} — ${auditExcerpt(message)}`, 'report.reply')
    const previous = FEEDBACK_STATUSES.includes(m.s) ? m.s : 'new'
    const out = {
      ok: true,
      key,
      replied: true,
      n: Array.isArray(r.thread) ? r.thread.length - 1 : null,
      status: previous,
      previous,
      unchanged: true,
      dups: 0,
      kind: FEEDBACK_KINDS.includes(m.k) ? m.k : 'other',
      suggestion: Boolean(m.sg),
      title: auditExcerpt(m.sg && m.st ? m.st : m.m, 100),
    }
    if (status !== null) {
      await echoed
      const s = await feedbackTeamUpdate(env, key, { status })
      if (s.error) out.statusError = s.error
      else {
        echoTeamUpdate(env, ctx, s, { status }, REPORTS_TOOL)
        await noteReportsRead(env, ctx, `${key} → ${status}${s.unchanged ? ' (unchanged)' : ''}`, 'report.status')
        Object.assign(out, {
          status,
          unchanged: Boolean(s.unchanged),
          dups: !s.unchanged && Array.isArray(m.dups) ? Math.min(m.dups.length, 20) : 0,
        })
      }
    }
    return reply(out)
  }

  if (body.action === 'status') {
    const key = String(body.key ?? '').trim()
    const status = String(body.status ?? '').trim()
    if (!FEEDBACK_KEY_RE.test(key)) return reply({ error: 'Clé de retour invalide' }, 400)
    if (!REPORTS_SET_STATUSES.includes(status)) return reply({ error: `status : ${REPORTS_SET_STATUSES.join(', ')}` }, 400)
    const { metadata: m } = await store(env).getWithMetadata(key)
    if (!m) return reply({ error: 'Retour introuvable' }, 404)
    const update = { status }
    const r = await feedbackTeamUpdate(env, key, update)
    if (r.error) return reply({ error: r.error }, r.code)
    echoTeamUpdate(env, ctx, r, update, REPORTS_TOOL)
    await noteReportsRead(env, ctx, `${key} → ${status}${r.unchanged ? ' (unchanged)' : ''}`, 'report.status')
    return reply({
      ok: true,
      key,
      status,
      previous: FEEDBACK_STATUSES.includes(m.s) ? m.s : 'new',
      unchanged: Boolean(r.unchanged),
      kind: FEEDBACK_KINDS.includes(m.k) ? m.k : 'other',
      suggestion: Boolean(m.sg),
      title: auditExcerpt(m.sg && m.st ? m.st : m.m, 100),
      dups: !r.unchanged && Array.isArray(m.dups) ? Math.min(m.dups.length, 20) : 0,
    })
  }

  return reply({ error: 'action : reply ou status' }, 400)
}

async function handleAdminReports(request, env, ctx) {
  const secret = String(env.REPORTS_KEY || '').trim()
  if (secret.length < 32 || !env.DB) return new Response('Not Found', { status: 404, headers: RESPONSE_HEADERS })
  // no CORS headers, so no web page can read this
  const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
  const reply = (obj, status = 200, extra = {}) => new Response(JSON.stringify(obj), { status, headers: { ...headers, ...extra } })
  if (request.method !== 'GET' && request.method !== 'POST') return reply({ error: 'Method Not Allowed' }, 405)
  const who = clientKey(request)
  const fails = reportsFailHits.get(who)
  if (fails && fails.until >= Date.now() && fails.n >= REPORTS_FAILS) {
    return reply({ error: 'Trop d\x27essais, réessaie dans une heure' }, 429, {
      'Retry-After': String(Math.max(1, Math.ceil((fails.until - Date.now()) / 1000))),
    })
  }
  const given = /^Bearer\s+(\S+)\s*$/i.exec(request.headers.get('Authorization') || '')?.[1] || ''
  if (!(await sameSecret(given, secret))) {
    overLimit(reportsFailHits, who, REPORTS_FAILS)
    console.warn('[reports] clé refusée')
    return reply({ error: 'Clé refusée' }, 401)
  }

  await ensureSchema(env)
  if (request.method === 'POST') return reportsAction(request, env, ctx, reply)
  const url = new URL(request.url)
  const view = String(url.searchParams.get('view') || 'reports')
    .trim()
    .toLowerCase()
  if (view === 'photo') return reportsPhoto(env, ctx, url, reply)
  if (view !== 'reports') return reply({ error: 'view : reports (défaut) ou photo' }, 400)
  const now = Date.now()
  const select = (where) => `SELECT f.key AS key, f.value AS value, f.meta AS meta,
        CASE WHEN json_extract(${SUGGEST_META_SQL}, '$.sg') = 1 THEN ${SUGGEST_VOTES_SQL} END AS votes
        FROM kv f WHERE ${where}`

  const id = String(url.searchParams.get('id') || '').trim()
  if (id) {
    if (!FEEDBACK_KEY_RE.test(id)) return reply({ error: 'Clé de retour invalide' }, 400)
    const row = await env.DB.prepare(select('f.key = ?2 AND (f.expires IS NULL OR f.expires > ?1)')).bind(now, id).first()
    const m = parseMeta(row?.meta)
    await noteReportsRead(env, ctx, m ? id : `${id} — not found`)
    if (!m) return reply({ error: 'Retour introuvable' }, 404)
    let journals = []
    if (m.j) {
      try {
        const list = JSON.parse((await store(env).get(`${FEEDBACK_JOURNAL_PREFIX}${id}`)) || '[]')
        journals = (Array.isArray(list) ? list : []).map((x) => ({
          n: Number.isInteger(x?.n) ? x.n : null,
          at: isoDate(x?.at),
          lines: Number(x?.l) || 0,
          text: String(x?.t ?? ''),
        }))
      } catch (e) {
        logCaught('reports/journal', e)
      }
    }
    return reply({ generatedAt: isoDate(now), item: { ...reportView(id, m, row.value, row.votes, true), journals } })
  }

  const param = (k) =>
    String(url.searchParams.get(k) || '')
      .trim()
      .toLowerCase()
  const kind = param('kind') || 'all'
  if (!['bug', 'idea', 'suggestion', 'other', 'all'].includes(kind))
    return reply({ error: 'kind : bug, idea, suggestion, other ou all' }, 400)
  const status = param('status') || 'open'
  if (!['open', 'all', ...FEEDBACK_STATUSES].includes(status))
    return reply({ error: `status : open, all, ${FEEDBACK_STATUSES.join(', ')}` }, 400)
  const platform = param('platform') || 'all'
  if (!['all', 'discord', ...PLATFORMS].includes(platform)) return reply({ error: `platform : all, discord, ${PLATFORMS.join(', ')}` }, 400)
  const since = reportsSince(String(url.searchParams.get('since') || '').trim(), now)
  if (Number.isNaN(since)) return reply({ error: 'since : date ISO (2026-10-13) ou durée (30m, 24h, 7d, 2w)' }, 400)
  const asked = param('limit')
  const limit = asked ? Number(asked) : REPORTS_LIST_DEFAULT
  if (!Number.isInteger(limit) || limit < 1) return reply({ error: `limit : 1 à ${REPORTS_LIST_MAX}` }, 400)
  const n = Math.min(limit, REPORTS_LIST_MAX)

  const meta = (path) => `json_extract(${SUGGEST_META_SQL}, '$.${path}')`
  const binds = [now]
  const arg = (v) => {
    binds.push(v)
    return `?${binds.length}`
  }
  const where = [`f.key >= 'fb_' AND f.key < 'fb\`'`, '(f.expires IS NULL OR f.expires > ?1)']
  if (kind === 'bug' || kind === 'idea') where.push(`${meta('k')} = ${arg(kind)}`)
  else if (kind === 'suggestion') where.push(`${meta('sg')} = 1`)
  else if (kind === 'other') where.push(`COALESCE(${meta('k')}, 'other') NOT IN ('bug', 'idea')`)
  if (status === 'open') where.push(`COALESCE(${meta('s')}, 'new') NOT IN ('done', 'refused') AND ${meta('mg')} IS NULL`)
  else if (status !== 'all') where.push(`COALESCE(${meta('s')}, 'new') = ${arg(status)}`)
  if (platform !== 'all') where.push(`COALESCE(${meta('p')}, 'web') = ${arg(platform)}`)
  if (since !== null) where.push(`COALESCE(${meta('u')}, ${meta('at')}, 0) >= ${arg(since)}`)
  const sql = `${select(where.join(' AND '))} ORDER BY f.key DESC LIMIT ${arg(n + 1)}`
  const { results } = await env.DB.prepare(sql)
    .bind(...binds)
    .all()
  const rows = (results || []).filter((r) => FEEDBACK_KEY_RE.test(String(r.key)))
  const items = rows.slice(0, n).map((r) => reportView(r.key, parseMeta(r.meta) || {}, r.value, r.votes, false))
  await noteReportsRead(
    env,
    ctx,
    `${kind} · ${status}${platform !== 'all' ? ` · ${platform}` : ''}` +
      `${since !== null ? ` · since ${isoDate(since) || 'start'}` : ''} — ${items.length} report(s)`,
  )
  return reply({
    generatedAt: isoDate(now),
    filters: { kind, status, platform, since: since === null ? null : isoDate(since), limit: n },
    count: items.length,
    more: rows.length > n,
    items,
  })
}

const REACTIONS = ['👍', '❤️', '🔥', '😂', '👎']
const REACTION_PREFIX = 'annr_'
const reactHits = new Map()

// device ids are easy to make up, so new ones are limited per address
const NEW_DEVICES_PER_PERSON = 8
const NEW_DEVICES_PER_NETWORK = 40
const DEVICE_WRITES_PER_DAY = 2000
async function takeDeviceWrite(env, request, scope, key, known) {
  known ??= await store(env)
    .getWithMetadata(key)
    .then((r) => r.metadata != null)
    .catch(() => true)
  const limits = [[`ndw_${scope}`, DEVICE_WRITES_PER_DAY]]
  if (!known) {
    limits.push(
      [`nd_${scope}_${(await sha256hex(`${scope}|${clientKey(request)}`)).slice(0, 6)}`, NEW_DEVICES_PER_PERSON],
      [`ndn_${scope}_${(await sha256hex(`${scope}|net|${clientKey48(request)}`)).slice(0, 6)}`, NEW_DEVICES_PER_NETWORK],
    )
  }
  return takeNtfyLimits(env, limits).catch((e) => {
    logCaught('newDevice', e)
    return true
  })
}

async function handleAnnouncementReact(request, env) {
  if (request.method !== 'POST') return jsonError('Method Not Allowed', 405)
  if (!env.DB) return jsonError("Base D1 'DB' non liée au Worker.", 500)
  const ua = request.headers.get('User-Agent') || ''
  if (BOT_UA.test(ua)) return jsonResponse({ ok: true, ignored: true })
  if (overLimit(reactHits, clientKey(request), 30)) return jsonError('Trop de requêtes', 429)
  const now = Date.now()

  let body
  if (!(body = await readJsonObject(request))) return jsonError('JSON invalide', 400)
  const device = String(body.id || '')
  if (!/^[0-9a-fA-F-]{36}$/.test(device)) return jsonError('ID invalide', 400)
  const current = await readAnnouncement(env)
  if (!current || current.id !== String(body.announcementId || '')) return jsonError('Annonce terminée', 410)
  const emoji = body.emoji == null ? null : String(body.emoji)
  if (emoji !== null && !REACTIONS.includes(emoji)) return jsonError('Réaction inconnue', 400)

  const key = `${REACTION_PREFIX}${current.id}_${device.toLowerCase()}`
  if (emoji === null) await store(env).delete(key)
  else if (!(await takeDeviceWrite(env, request, `a${current.id}`, key))) {
    return jsonError('Trop de réactions depuis cette adresse', 429)
  } else {
    const ttl = Math.max(60, Math.round((current.until - now) / 1000) + 7 * 86400)
    await store(env).put(key, '', { expirationTtl: ttl, metadata: { e: emoji } })
  }
  return jsonResponse({ ok: true, emoji })
}

async function countReactions(env, announcementId) {
  const counts = Object.fromEntries(REACTIONS.map((e) => [e, 0]))
  let cursor,
    total = 0
  do {
    const page = await store(env).list({ prefix: `${REACTION_PREFIX}${announcementId}_`, limit: 1000, cursor })
    for (const k of page.keys) {
      const e = k.metadata?.e
      if (e in counts) {
        counts[e]++
        total++
      }
    }
    cursor = page.list_complete ? undefined : page.cursor
  } while (cursor)
  return { counts, total }
}

// polls
const POLL_KEY = 'poll'
const POLL_VOTE_PREFIX = 'pollv_'
const POLL_SHOW_AFTER = 24 * 3600 * 1000
const POLL_DEVICE_RE = /^[0-9a-fA-F-]{36}$/
const pollHits = new Map()
let pollCache = null
const POLL_COUNT_PREFIX = 'pollc_'

async function readPoll(env) {
  if (pollCache && pollCache.until > Date.now()) return pollCache.value
  let value = null
  try {
    value = await store(env).get(POLL_KEY, 'json')
  } catch (e) {
    logCaught('poll/read', e)
  }
  if (value && !(value.until + POLL_SHOW_AFTER > Date.now())) value = null
  pollCache = { value, until: Date.now() + 30 * 1000 }
  return value
}

const pollKeepUntil = (poll) => poll.until + POLL_SHOW_AFTER + 86400 * 1000

function pollTallySql(poll) {
  const has = (i) => `EXISTS (SELECT 1 FROM json_each(m.o) WHERE value = ${i})`
  return `SELECT json_object('c', json_array(${poll.options.map((_, i) => `COALESCE(SUM(${has(i)}), 0)`).join(', ')}),
            'n', COALESCE(SUM(json_array_length(m.o) > 0), 0))
        FROM (SELECT CASE WHEN json_valid(meta) THEN json_extract(meta, '$.o') END AS o FROM kv
              WHERE key >= ?1 AND key < ?2 AND (expires IS NULL OR expires > ?3)) AS m`
}

async function pollResults(env, poll, repair = false) {
  await ensureSchema(env)
  const db = env.DB
  const now = Date.now()
  const key = `${POLL_COUNT_PREFIX}${poll.id}`
  const range = [`${POLL_VOTE_PREFIX}${poll.id}_`, `${POLL_VOTE_PREFIX}${poll.id}\``]
  const read = db.prepare(`SELECT value FROM kv WHERE key = ?1 AND ${alive(now)}`).bind(key)
  let raw = repair ? null : await read.first('value')
  if (raw == null) {
    const [, got] = await db.batch([
      db
        .prepare(
          `INSERT INTO kv (key, value, expires) SELECT ?4, (${pollTallySql(poll)}), ?5 WHERE true
                ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires = excluded.expires
                ${repair ? '' : 'WHERE kv.expires IS NOT NULL AND kv.expires <= ?3'}`,
        )
        .bind(...range, now, key, pollKeepUntil(poll)),
      read,
    ])
    raw = got?.results?.[0]?.value
  }
  let v = null
  try {
    v = JSON.parse(raw)
  } catch (e) {}
  const c = Array.isArray(v?.c) ? v.c : []
  return { counts: poll.options.map((_, i) => Math.max(0, Number(c[i]) || 0)), voters: Math.max(0, Number(v?.n) || 0) }
}

function pollVoteCount(env, poll, voteKey, picks) {
  const has = (i) => `EXISTS (SELECT 1 FROM json_each((SELECT o FROM old)) WHERE value = ${i})`
  const sets = poll.options.map(
    (_, i) => `'$.c[${i}]', COALESCE(json_extract(value, '$.c[${i}]'), 0) + ${picks.includes(i) ? 1 : 0} - ${has(i)}`,
  )
  sets.push(
    `'$.n', COALESCE(json_extract(value, '$.n'), 0) + ${picks.length ? 1 : 0} - COALESCE((SELECT json_array_length(o) > 0 FROM old), 0)`,
  )
  return env.DB.prepare(
    `WITH old(o) AS (SELECT CASE WHEN json_valid(meta) THEN json_extract(meta, '$.o') END FROM kv
            WHERE key = ?2 AND (expires IS NULL OR expires > ?3))
        UPDATE kv SET value = json_set(value, ${sets.join(', ')})
        WHERE key = ?1 AND json_valid(value) AND (expires IS NULL OR expires > ?3)`,
  ).bind(`${POLL_COUNT_PREFIX}${poll.id}`, voteKey, Date.now())
}

async function pollState(env, poll, device, fresh = false) {
  if (!poll) return { poll: null, mine: null, results: null }
  const ended = Date.now() >= poll.until
  let mine = null
  if (device) {
    const { metadata } = await store(env).getWithMetadata(`${POLL_VOTE_PREFIX}${poll.id}_${device}`)
    if (Array.isArray(metadata?.o) && metadata.o.length) mine = metadata.o
  }
  return {
    poll: { id: poll.id, question: poll.question, options: poll.options, multi: Boolean(poll.multi), until: poll.until, ended },
    mine,
    results: ended || mine ? await pollResults(env, poll, fresh) : null,
  }
}

async function handlePollState(request, env) {
  if (!env.DB) return jsonResponse({ poll: null, mine: null, results: null })
  let device = null
  if (request.method === 'POST') {
    const body = (await readJsonObject(request)) || {}
    if (POLL_DEVICE_RE.test(String(body.device || ''))) device = String(body.device).toLowerCase()
  } else if (request.method !== 'GET') return jsonError('Method Not Allowed', 405)
  return new Response(JSON.stringify(await pollState(env, await readPoll(env), device)), {
    headers: { ...RESPONSE_HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  })
}

// one simple GET, without a preflight that would count against the quota
async function handleNotices(request, env) {
  if (request.method !== 'GET') return jsonError('Method Not Allowed', 405)
  if (!env.DB) return jsonResponse({ announcement: null, poll: { poll: null, mine: null, results: null } })
  const raw = new URL(request.url).searchParams.get('device') || ''
  const device = POLL_DEVICE_RE.test(raw) ? raw.toLowerCase() : null
  const [announcement, poll] = await Promise.all([readAnnouncement(env), readPoll(env)])
  return new Response(JSON.stringify({ announcement: announcementFor(announcement, request), poll: await pollState(env, poll, device) }), {
    headers: { ...RESPONSE_HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  })
}

async function handlePollVote(request, env) {
  if (request.method !== 'POST') return jsonError('Method Not Allowed', 405)
  if (!env.DB) return jsonError("Base D1 'DB' non liée au Worker.", 500)
  if (BOT_UA.test(request.headers.get('User-Agent') || '')) return jsonResponse({ ok: true, ignored: true })
  if (overLimit(pollHits, clientKey(request), 30)) return jsonError('Trop de requêtes', 429)
  let body
  if (!(body = await readJsonObject(request))) return jsonError('JSON invalide', 400)
  const device = String(body.device || '').toLowerCase()
  if (!POLL_DEVICE_RE.test(device)) return jsonError('ID invalide', 400)
  pollCache = null
  const poll = await readPoll(env)
  if (!poll || poll.id !== String(body.pollId || '') || Date.now() >= poll.until) return jsonError('Sondage terminé', 410)
  const picks = [...new Set((Array.isArray(body.choices) ? body.choices : []).map(Number))]
    .filter((i) => Number.isInteger(i) && i >= 0 && i < poll.options.length)
    .sort((a, b) => a - b)
  if (!poll.multi && picks.length > 1) return jsonError('Un seul choix', 400)
  const key = `${POLL_VOTE_PREFIX}${poll.id}_${device}`
  const before = await store(env)
    .getWithMetadata(key)
    .then(
      (r) => r.metadata,
      (e) => {
        logCaught('poll/vote', e)
        return undefined
      },
    )
  let write
  if (!picks.length) write = env.DB.prepare(`DELETE FROM kv WHERE key = ?1`).bind(key)
  else if (!(await takeDeviceWrite(env, request, `p${poll.id}`, key, before !== null))) {
    return jsonError('Trop de votes depuis cette adresse', 429)
  } else {
    const ttl = Math.max(60, Math.round((poll.until + POLL_SHOW_AFTER - Date.now()) / 1000) + 86400)
    write = store(env).putStatement(key, '', { expirationTtl: ttl, metadata: { o: picks } })
  }
  await env.DB.batch([pollVoteCount(env, poll, key, picks), write])
  return jsonResponse({ ok: true, ...(await pollState(env, poll, device)) })
}

async function createPoll(env, body) {
  const question = cleanText(body.question, 140)
  const raw = Array.isArray(body.options) ? body.options : String(body.options || '').split('\n')
  const options = [...new Set(raw.map((o) => cleanText(o, 60)).filter(Boolean))]
  if (!question) return { error: 'A question is needed' }
  if (options.length < 2 || options.length > 20) return { error: 'Between 2 and 20 different choices' }
  const hours = Math.min(24 * 30, Math.max(1 / 60, Number(body.hours) || 24))
  const now = Date.now()
  const poll = {
    id: now.toString(36),
    question,
    options,
    multi: body.multi === true,
    until: now + Math.round(hours * 3600) * 1000,
    createdAt: now,
  }
  await env.DB.batch([
    store(env).putStatement(`${POLL_COUNT_PREFIX}${poll.id}`, JSON.stringify({ c: options.map(() => 0), n: 0 }), {
      expirationTtl: Math.max(60, Math.round((pollKeepUntil(poll) - now) / 1000)),
    }),
    store(env).putStatement(POLL_KEY, JSON.stringify(poll), {
      expirationTtl: Math.max(60, Math.round((poll.until + POLL_SHOW_AFTER - now) / 1000)),
    }),
  ])
  pollCache = null
  return { poll }
}

async function endPoll(env) {
  let poll = null
  try {
    poll = await store(env).get(POLL_KEY, 'json')
  } catch (e) {
    logCaught('poll/admin', e)
  }
  if (!poll) return null
  if (Date.now() < poll.until) {
    poll.until = Date.now()
    await store(env).put(POLL_KEY, JSON.stringify(poll), { expirationTtl: Math.round(POLL_SHOW_AFTER / 1000) })
  }
  pollCache = null
  return poll
}

async function pollAdminView(env) {
  pollCache = null
  const poll = await readPoll(env)
  return { poll: poll ? { ...poll, ended: Date.now() >= poll.until } : null, results: poll ? await pollResults(env, poll, true) : null }
}

async function handleAdminPoll(request, env) {
  const { denied } = await requireAdmin(request)
  if (denied) return denied
  if (request.method === 'GET') return jsonResponse(await pollAdminView(env))
  if (request.method !== 'POST') return jsonError('Method Not Allowed', 405)
  let body
  if (!(body = await readJsonObject(request))) return jsonError('JSON invalide', 400)
  if (body.clear === true) {
    await store(env).delete(POLL_KEY)
    pollCache = null
    return jsonResponse({ ok: true, poll: null, results: null })
  }
  if (body.end === true) {
    if (!(await endPoll(env))) return jsonError('Aucun sondage en cours', 404)
    return jsonResponse({ ok: true, ...(await pollAdminView(env)) })
  }
  const r = await createPoll(env, body)
  if (r.error) return jsonError(r.error, 400)
  return jsonResponse({ ok: true, ...(await pollAdminView(env)) })
}

// Moobot only accepts its own site, so the browser can't call it
const moobotCache = new Map()
const moobotHits = new Map()
async function handleMoobotCommands(url, request) {
  const channel = String(url.searchParams.get('channel') || '').toLowerCase()
  if (!/^[a-z0-9_]{1,25}$/.test(channel)) return jsonError('Chaîne invalide', 400)
  const hit = moobotCache.get(channel)
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) {
    return new Response(hit.body, { headers: { ...RESPONSE_HEADERS, 'Content-Type': 'application/json' } })
  }
  if (request && overLimit(moobotHits, clientKey(request), 60)) return jsonError('Trop de requêtes', 429)
  let commands = []
  const moo = async (u) => {
    const res = await fetch(u, { signal: AbortSignal.timeout(8000) })
    if (!res.ok) throw new Error(`Moobot ${res.status}`)
    return res.json()
  }
  try {
    const meta = await moo(`https://api.moo.bot/1/channel/meta?name=${channel}`)
    const id = meta?.channel?.userid
    if (id) {
      const list = await moo(`https://api.moo.bot/1/channel/public/commands/list?channel=${encodeURIComponent(id)}`)
      commands = (list?.list ?? [])
        .filter((c) => c?.identifier)
        .map((c) => ({
          name: String(c.identifier).startsWith('!') ? String(c.identifier) : `!${c.identifier}`,
          response: String(c.response ?? ''),
        }))
        .slice(0, 500)
    }
  } catch (e) {
    return new Response(JSON.stringify({ commands: [], unavailable: true }), {
      headers: { ...RESPONSE_HEADERS, 'Content-Type': 'application/json' },
    })
  }
  const body = JSON.stringify({ commands })
  if (moobotCache.size > 500) moobotCache.clear()
  moobotCache.set(channel, { at: Date.now(), body })
  return new Response(body, { headers: { ...RESPONSE_HEADERS, 'Content-Type': 'application/json' } })
}

// storage in D1
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS kv (
        key     TEXT PRIMARY KEY,
        value   TEXT NOT NULL DEFAULT '',
        meta    TEXT,
        expires INTEGER
    )`,
  `CREATE INDEX IF NOT EXISTS kv_expires ON kv (expires)`,
  `CREATE TABLE IF NOT EXISTS stats_day (
        day    TEXT NOT NULL,
        metric TEXT NOT NULL,
        n      INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (day, metric)
    )`,
  `CREATE TABLE IF NOT EXISTS stats_minute (
        src TEXT NOT NULL,
        h   TEXT NOT NULL,
        v   TEXT NOT NULL,
        a   TEXT NOT NULL,
        PRIMARY KEY (src, h)
    )`,
  `CREATE TABLE IF NOT EXISTS stats_hour (
        h      TEXT NOT NULL,
        metric TEXT NOT NULL,
        n      INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (h, metric)
    )`,
  `CREATE TABLE IF NOT EXISTS stats_clients (
        src TEXT NOT NULL,
        h   TEXT NOT NULL,
        v   TEXT NOT NULL,
        PRIMARY KEY (src, h)
    )`,
  `CREATE TABLE IF NOT EXISTS youtube (
        id     TEXT PRIMARY KEY,
        handle TEXT NOT NULL,
        name   TEXT NOT NULL,
        at     INTEGER NOT NULL,
        value  TEXT NOT NULL
    )`,
  `CREATE INDEX IF NOT EXISTS youtube_handle ON youtube (handle)`,
  `CREATE TABLE IF NOT EXISTS push_subs (
        id       TEXT PRIMARY KEY,
        kind     TEXT NOT NULL DEFAULT 'web',
        endpoint TEXT NOT NULL,
        p256dh   TEXT NOT NULL,
        auth     TEXT NOT NULL,
        lang     TEXT,
        hash     TEXT,
        created  INTEGER,
        updated  INTEGER
    )`,
  `CREATE TABLE IF NOT EXISTS push_follow (
        login TEXT NOT NULL,
        sub   TEXT NOT NULL,
        PRIMARY KEY (login, sub)
    )`,
  `CREATE INDEX IF NOT EXISTS push_follow_sub ON push_follow (sub)`,
  `CREATE TABLE IF NOT EXISTS push_live (
        login  TEXT PRIMARY KEY,
        stream TEXT
    )`,
  `CREATE TABLE IF NOT EXISTS push_queue (
        id   INTEGER PRIMARY KEY AUTOINCREMENT,
        sub  TEXT NOT NULL,
        body TEXT NOT NULL,
        at   INTEGER NOT NULL,
        kind TEXT
    )`,
]
let schemaReady = null
function ensureSchema(env) {
  schemaReady ??= (async () => {
    await env.DB.batch(SCHEMA.map((q) => env.DB.prepare(q)))
    // a refused migration only affects notifications, not the whole database
    await migrateSchema(env).catch((e) => logCaught('schema/migrate', e))
    await env.DB.batch(FEEDBACK_ACCOUNT_INDEXES.map((q) => env.DB.prepare(q))).catch((e) => logCaught('schema/feedback-index', e))
  })().catch((e) => {
    schemaReady = null
    throw e
  })
  return schemaReady
}

const FEEDBACK_ACCOUNT_INDEXES = [
  `CREATE INDEX IF NOT EXISTS kv_fb_account ON kv (json_extract(meta, '$.tu'))
        WHERE json_extract(meta, '$.tu') IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS kv_fb_login ON kv (lower(json_extract(meta, '$.nm')))
        WHERE json_extract(meta, '$.ns') = 't'`,
]

const PUSH_QUEUE_KIND_FILL = `UPDATE push_queue SET kind = CASE WHEN
    (SELECT s.kind FROM push_subs s WHERE s.id = push_queue.sub) = 'ntfy' THEN 'ntfy' ELSE 'web' END
    WHERE kind IS NULL`

async function migrateSchema(env) {
  await addColumn(env, 'push_queue', 'kind', 'TEXT')
  await env.DB.batch([
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS push_queue_kind_at ON push_queue (kind, at)`),
    env.DB.prepare(PUSH_QUEUE_KIND_FILL),
  ])
}

async function addColumn(env, table, column, type) {
  let has = null
  try {
    has = (await env.DB.prepare(`SELECT COUNT(*) AS n FROM pragma_table_info(?1) WHERE name = ?2`).bind(table, column).first('n')) > 0
  } catch (e) {
    logCaught('schema/pragma', e)
  }
  if (has) return false
  try {
    await env.DB.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`).run()
    return true
  } catch (e) {
    if (/duplicate column name/i.test(String(e?.message || e))) return false
    throw e
  }
}

const parseMeta = (m) => {
  if (!m) return null
  try {
    return JSON.parse(m)
  } catch (e) {
    return null
  }
}

async function bumpDaily(env, day, counts) {
  const entries = Object.entries(counts).filter(([, n]) => n > 0)
  if (!entries.length) return
  await ensureSchema(env)
  await env.DB.batch(
    entries.map(([metric, n]) =>
      env.DB.prepare(
        `INSERT INTO stats_day (day, metric, n) VALUES (?1, ?2, ?3)
         ON CONFLICT(day, metric) DO UPDATE SET n = n + excluded.n`,
      ).bind(day, metric, n),
    ),
  )
  if (Math.random() < 0.01) {
    const old = new Date(Date.now() - 120 * 86400000).toISOString().slice(0, 10)
    await env.DB.prepare(`DELETE FROM stats_day WHERE day < ?1`).bind(old).run()
  }
}
async function bumpHour(env, platform, counts) {
  const sum = (re) => Object.entries(counts).reduce((n, [k, v]) => n + (re.test(k) ? v : 0), 0)
  const add = {
    [`p_${platform}`]: 1,
    [`l_${platform}`]: sum(/^ev_[a-z]+_live_(?!fail|play_fail|ad_break)/),
    [`o_${platform}`]: sum(/^ev_[a-z]+_vod$/),
    [`x_${platform}`]: sum(/^ev_[a-z]+_(live|vod)(_play)?_fail$/),
  }
  await ensureSchema(env)
  const h = new Date().toISOString().slice(0, 13)
  await env.DB.batch(
    Object.entries(add)
      .filter(([, n]) => n > 0)
      .map(([metric, n]) =>
        env.DB.prepare(
          `INSERT INTO stats_hour (h, metric, n) VALUES (?1, ?2, ?3)
         ON CONFLICT(h, metric) DO UPDATE SET n = n + excluded.n`,
        ).bind(h, metric, n),
      ),
  )
}
const alive = (now) => `(expires IS NULL OR expires > ${Number(now)})`

function prefixEnd(prefix) {
  if (!prefix || !/^[\x20-\x7e]+$/.test(prefix)) return null
  return prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1)
}

function store(env) {
  const db = env.DB
  const api = {
    putStatement(key, value, opts = {}) {
      const ttl = Number(opts.expirationTtl) || 0
      const expires = ttl > 0 ? Date.now() + ttl * 1000 : null
      const meta = opts.metadata == null ? null : JSON.stringify(opts.metadata)
      return db
        .prepare(
          `INSERT INTO kv (key, value, meta, expires) VALUES (?1, ?2, ?3, ?4)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value, meta = excluded.meta, expires = excluded.expires`,
        )
        .bind(key, String(value ?? ''), meta, expires)
    },
    async getWithMetadata(key, type) {
      await ensureSchema(env)
      const row = await db
        .prepare(`SELECT value, meta FROM kv WHERE key = ?1 AND ${alive(Date.now())}`)
        .bind(key)
        .first()
      if (row) {
        const json = type === 'json' || type?.type === 'json'
        let value = row.value
        if (json) {
          try {
            value = JSON.parse(row.value)
          } catch (e) {
            value = null
          }
        }
        return { value, metadata: parseMeta(row.meta), rawMeta: row.meta }
      }
      return { value: null, metadata: null }
    },
    async get(key, type) {
      return (await api.getWithMetadata(key, type)).value
    },
    async put(key, value, opts = {}) {
      await ensureSchema(env)
      await api.putStatement(key, value, opts).run()
      if (Math.random() < 0.02) await db.prepare(`DELETE FROM kv WHERE expires IS NOT NULL AND expires <= ?1`).bind(Date.now()).run()
    },
    async delete(key) {
      await ensureSchema(env)
      await db.prepare(`DELETE FROM kv WHERE key = ?1`).bind(key).run()
    },
    async deletePrefix(prefix) {
      if (!prefix) return
      await ensureSchema(env)
      // substr alone would read the whole table
      const end = prefixEnd(prefix)
      await db
        .prepare(`DELETE FROM kv WHERE key >= ?2${end ? ' AND key < ?3' : ''} AND substr(key, 1, ?1) = ?2`)
        .bind(prefix.length, prefix, ...(end ? [end] : []))
        .run()
    },
    // D1 binds at most 100 values per query
    async deleteKeys(keys) {
      const list = [...new Set(keys)].filter(Boolean)
      if (!list.length) return
      await ensureSchema(env)
      const statements = []
      for (let i = 0; i < list.length; i += 100) {
        const part = list.slice(i, i + 100)
        statements.push(db.prepare(`DELETE FROM kv WHERE key IN (${part.map((_, j) => `?${j + 1}`).join(', ')})`).bind(...part))
      }
      await db.batch(statements)
    },
    async putIf(key, value, opts = {}, prev = {}) {
      await ensureSchema(env)
      const ttl = Number(opts.expirationTtl) || 0
      const expires = ttl > 0 ? Date.now() + ttl * 1000 : null
      const meta = opts.metadata == null ? null : JSON.stringify(opts.metadata)
      const r = await db
        .prepare(
          `UPDATE kv SET value = ?2, meta = ?3, expires = ?4
                WHERE key = ?1 AND value = ?5 AND meta IS ?6 AND ${alive(Date.now())}`,
        )
        .bind(key, String(value ?? ''), meta, expires, String(prev.value ?? ''), prev.rawMeta ?? null)
        .run()
      return (r?.meta?.changes || 0) > 0
    },
    async patchMeta(key, field, val) {
      await ensureSchema(env)
      const r = await db
        .prepare(`UPDATE kv SET meta = json_set(COALESCE(meta, '{}'), ?2, json(?3)) WHERE key = ?1 AND ${alive(Date.now())}`)
        .bind(key, `$.${field}`, JSON.stringify(val))
        .run()
      return (r?.meta?.changes || 0) > 0
    },
    async list({ prefix = '', limit = 1000, cursor } = {}) {
      await ensureSchema(env)
      const n = Math.min(1000, Math.max(1, Number(limit) || 1000))
      // only one lower bound, SQLite uses just one
      const binds = []
      const arg = (v) => {
        binds.push(v)
        return `?${binds.length}`
      }
      const after = cursor && String(cursor) >= prefix ? String(cursor) : null
      const where = [after !== null || !prefix ? `key > ${arg(after ?? '')}` : `key >= ${arg(prefix)}`]
      const end = prefixEnd(prefix)
      if (end) where.push(`key < ${arg(end)}`)
      if (prefix) where.push(`substr(key, 1, ${arg(prefix.length)}) = ${arg(prefix)}`)
      const { results } = await db
        .prepare(
          `SELECT key, meta, expires FROM kv
                 WHERE ${where.join(' AND ')} AND ${alive(Date.now())}
                 ORDER BY key LIMIT ${arg(n + 1)}`,
        )
        .bind(...binds)
        .all()
      const rows = results || []
      const page = rows.slice(0, n)
      return {
        keys: page.map((r) => ({
          name: r.key,
          metadata: parseMeta(r.meta),
          expiration: r.expires ? Math.floor(r.expires / 1000) : undefined,
        })),
        list_complete: rows.length <= n,
        cursor: rows.length > n ? page[page.length - 1].key : undefined,
      }
    },
  }
  return api
}

// settings from environment variables, for self-hosted servers
let envApplied = false
function applyEnvConfig(env) {
  if (envApplied) return
  envApplied = true
  const list = (v) =>
    String(v || '')
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean)
  const admins = list(env?.ADMIN_TWITCH_IDS)
  if (admins.length) ADMIN_IDS = admins.filter((x) => /^\d{1,20}$/.test(x))
  if (list(env?.SITE_ORIGINS).length) USAGE_ORIGINS = list(env.SITE_ORIGINS)
  if (list(env?.TWITCH_CLIENT_ID).length) ADMIN_CLIENT_IDS = [...new Set([...ADMIN_CLIENT_IDS, ...list(env.TWITCH_CLIENT_ID)])]
}

const dockerCron = (env) => String(env?.CRON_SECRET || '').length >= 16

async function handleCron(request, env) {
  const secret = String(env.CRON_SECRET || '')
  if (!dockerCron(env)) return new Response('Not Found', { status: 404, headers: RESPONSE_HEADERS })
  if (request.method !== 'POST') return jsonError('Method Not Allowed', 405)
  if ((await sha256hex(request.headers.get('Authorization') || '')) !== (await sha256hex(`Bearer ${secret}`))) {
    return jsonError('Accès refusé', 403)
  }
  const runs = await Promise.allSettled([
    pushIdle(env)
      .catch(() => false)
      .then((idle) => (idle ? null : pushTick(env))),
    relayWatch(env, new Date()),
  ])
  for (const r of runs) if (r.status === 'rejected') console.error(r.reason)
  return jsonResponse({ ok: true })
}

async function pushIdle(env) {
  if (!env.DB) return true
  await ensureSchema(env)
  const row = await env.DB.prepare(
    `SELECT
            EXISTS (SELECT 1 FROM push_follow) OR EXISTS (SELECT 1 FROM push_queue)
            OR EXISTS (SELECT 1 FROM push_live) OR EXISTS (SELECT 1 FROM push_subs WHERE kind = 'ntfy') AS busy,
            (SELECT meta FROM kv WHERE key = ?1) AS snap`,
  )
    .bind(PUSH_CURSOR_KEY)
    .first()
  const snap = parseMeta(row?.snap) || {}
  return !row?.busy && !['n', 'live', 'f', 'rn', 'rl'].some((k) => Number(snap[k]) > 0)
}

// live notifications, sent with Web Push or ntfy
const PUSH_HOSTS =
  /(^|\.)(push\.apple\.com|fcm\.googleapis\.com|android\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/
const PUSH_MAX_CHANNELS = 500
const PUSH_GQL_PER_RUN = 12
// the free plan allows about 10 ms per run, and each send costs about 0.7 ms
const PUSH_SENDS_PER_RUN = 12
const PUSH_SENDS_WITH_CHECK = 4
const PUSH_NTFY_PER_RUN = 12
const NTFY_URL = 'https://ntfy.sh'
// error 42908 means the daily quota is used up, it resets at midnight UTC
const NTFY_PAUSE = 5 * 60 * 1000
const NTFY_DAILY_QUOTA = 42908
const NTFY_FREE_DAILY = 250
const NTFY_IDLE = 60 * 86400000
const PUSH_QUEUE_TTL = 30 * 60 * 1000
const NTFY_NEW_PER_PERSON = 5
const NTFY_NEW_PER_NETWORK = 10
const NTFY_NEW_PER_DAY = 40
const NTFY_TESTS_PER_TOPIC = 5
const NTFY_TESTS_PER_DAY = 40
const NTFY_SWITCH_PER_TOPIC = 1
// kept under the ntfy.sh quota, or made-up topics would block everyone
const NTFY_LIVES_PER_DAY = NTFY_FREE_DAILY - NTFY_TESTS_PER_DAY - 10
const NTFY_YOUNG_PER_DAY = 100
const NTFY_YOUNG_AGE = 3 * 86400000
// only the difference is written, and capped, to protect the daily D1 quota
const PUSH_CHANGES_PER_SUB = 2000
const PUSH_CHANGES_PER_NETWORK = 3000
const PUSH_CHANGES_PER_DAY = 20000
const PUSH_NEW_LOGINS_PER_DAY = 3000
const PUSH_TEXT = {
  fr: { live: (n) => `${n} est en live`, test: 'Les notifications de live fonctionnent.' },
  en: { live: (n) => `${n} is live`, test: 'Live notifications are working.' },
  es: { live: (n) => `${n} está en directo`, test: 'Las notificaciones de directos funcionan.' },
  it: { live: (n) => `${n} è in diretta`, test: 'Le notifiche delle dirette funzionano.' },
  ru: { live: (n) => `${n} в эфире`, test: 'Уведомления о трансляциях работают.' },
  'zh-Hant': { live: (n) => `${n} 開台了`, test: '直播通知運作正常。' },
}
const pushHits = new Map()

const b64u = {
  enc: (buf) => {
    const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf)
    let s = ''
    for (const b of bytes) s += String.fromCharCode(b)
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  },
  dec: (str) => {
    const s = String(str).replace(/-/g, '+').replace(/_/g, '/')
    return Uint8Array.from(atob(s + '==='.slice((s.length + 3) % 4)), (c) => c.charCodeAt(0))
  },
}
const concatBytes = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

let vapidCache = null
async function vapidKeys(env) {
  if (vapidCache) return vapidCache
  await ensureSchema(env)
  const read = async () => {
    const v = await env.DB.prepare(`SELECT value FROM kv WHERE key = 'push_vapid'`).first('value')
    return v ? JSON.parse(v) : null
  }
  let keys = await read()
  if (!keys) {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
    const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey)
    const pub = b64u.enc(await crypto.subtle.exportKey('raw', pair.publicKey))
    await env.DB.prepare(`INSERT OR IGNORE INTO kv (key, value) VALUES ('push_vapid', ?1)`).bind(JSON.stringify({ jwk, pub })).run()
    keys = await read()
  }
  vapidCache = keys
  return keys
}

const vapidJwts = new Map()
async function vapidAuthorization(endpoint, keys) {
  const aud = new URL(endpoint).origin
  const hit = vapidJwts.get(aud)
  if (hit && hit.until > Date.now() && hit.pub === keys.pub) return hit.value
  const jwt = await vapidJwt(keys, {
    aud,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: 'https://unblock.emilioaguirre.dev',
  })
  const value = `vapid t=${jwt}, k=${keys.pub}`
  vapidJwts.set(aud, { value, pub: keys.pub, until: Date.now() + 11 * 3600 * 1000 })
  return value
}

async function vapidJwt(keys, claims) {
  const enc = new TextEncoder()
  const header = b64u.enc(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })))
  const body = b64u.enc(enc.encode(JSON.stringify(claims)))
  const key = await crypto.subtle.importKey('jwk', keys.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(`${header}.${body}`))
  return `${header}.${body}.${b64u.enc(sig)}`
}

async function hkdf(salt, ikm, info, length) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits'])
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8))
}

async function encryptPush(sub, text, local = null, salt = null) {
  const enc = new TextEncoder()
  const uaPublic = b64u.dec(sub.p256dh)
  const authSecret = b64u.dec(sub.auth)
  local ??= await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', local.publicKey))
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, [])
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, local.privateKey, 256))
  const ikm = await hkdf(authSecret, ecdh, concatBytes(enc.encode('WebPush: info\0'), uaPublic, asPublic), 32)
  salt ??= crypto.getRandomValues(new Uint8Array(16))
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16)
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12)
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt'])
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concatBytes(enc.encode(text), new Uint8Array([2]))),
  )
  const head = new Uint8Array(21)
  head.set(salt, 0)
  new DataView(head.buffer).setUint32(16, 4096)
  head[20] = asPublic.length
  return concatBytes(head, asPublic, cipher)
}

async function sendPush(env, sub, payload) {
  try {
    const keys = await vapidKeys(env)
    const res = await fetch(sub.endpoint, {
      method: 'POST',
      headers: {
        Authorization: await vapidAuthorization(sub.endpoint, keys),
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        TTL: '1800',
        Urgency: 'high',
      },
      body: await encryptPush(sub, JSON.stringify(payload)),
      signal: AbortSignal.timeout(10000),
    })
    return res.status
  } catch (e) {
    return 0
  }
}

const pushIdOf = async (text) => {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(d)]
    .slice(0, 16)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

function readPushSubscription(body) {
  const s = body?.subscription
  const endpoint = String(s?.endpoint || '')
  const p256dh = String(s?.keys?.p256dh || '')
  const auth = String(s?.keys?.auth || '')
  let host = ''
  try {
    const u = new URL(endpoint)
    if (u.protocol === 'https:') host = u.hostname
  } catch (e) {}
  if (!host || !PUSH_HOSTS.test(host) || endpoint.length > 1000) return null
  if (!/^[A-Za-z0-9_-]{80,100}$/.test(p256dh) || !/^[A-Za-z0-9_-]{16,32}$/.test(auth)) return null
  return { endpoint, p256dh, auth }
}

// TU Test has its own scheme, or iOS could open the wrong app
const APP_SCHEMES = new Set(['twitchunblock', 'twitchunblock-test'])

function readNtfySubscription(body) {
  const topic = String(body?.ntfy || '')
  if (!/^tu-[a-z0-9]{20,40}$/.test(topic)) return null
  const scheme = String(body?.scheme || '')
  return {
    kind: 'ntfy',
    endpoint: `${NTFY_URL}/${topic}`,
    p256dh: '',
    auth: scheme !== 'twitchunblock' && APP_SCHEMES.has(scheme) ? scheme : '',
  }
}

const ntfyTopic = (sub) => sub.endpoint.slice(NTFY_URL.length + 1)

const ntfyRoute = (env) => (env.NTFY_RELAY && !env.NTFY_TOKEN ? 'relay' : 'direct')

// no direct send when the relay is down, ntfy.sh refuses Cloudflare's addresses
async function sendNtfy(env, msgs) {
  msgs = msgs.map((m) => ({ priority: 4, ...m }))
  if (ntfyRoute(env) === 'relay') return ntfyViaRelay(env, msgs)
  const out = []
  for (const msg of msgs) {
    if (out.at(-1)?.status === 429) {
      out.push(out.at(-1))
      continue
    }
    try {
      const res = await fetch(NTFY_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(env.NTFY_TOKEN ? { Authorization: `Bearer ${env.NTFY_TOKEN}` } : {}) },
        body: JSON.stringify(msg),
        signal: AbortSignal.timeout(15000),
      })
      const err = res.status === 429 ? await res.json().catch(() => null) : null
      out.push({ status: res.status, code: Number(err?.code) || 0 })
    } catch (e) {
      out.push({ status: 0, code: 0 })
    }
  }
  return out
}

async function ntfyViaRelay(env, msgs) {
  let failure
  try {
    const body = JSON.stringify({ messages: msgs })
    const sha = b64u.enc(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body)))
    // jti keeps two identical batches in the same second from looking replayed
    const jwt = await vapidJwt(await vapidKeys(env), { exp: Math.floor(Date.now() / 1000) + 300, sha, jti: crypto.randomUUID() })
    const res = await fetch(`${String(env.NTFY_RELAY).trim().replace(/\/+$/, '')}/ntfy`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}` },
      body,
      signal: AbortSignal.timeout(55000),
    })
    const out = res.ok ? (await res.json().catch(() => null))?.results : null
    if (Array.isArray(out) && out.length === msgs.length && out.every((r) => Number.isInteger(r?.status))) return out
    failure = res.ok ? 'réponse inattendue' : `HTTP ${res.status}`
  } catch (e) {
    failure = 'injoignable'
  }
  console.warn('ntfy : relais en échec,', failure)
  return msgs.map(() => ({ status: 503, code: 0, relay: failure }))
}

async function ntfyPause(env, code) {
  const now = Date.now()
  const until = code === NTFY_DAILY_QUOTA ? (Math.floor(now / 86400000) + 1) * 86400000 + 60000 : now + NTFY_PAUSE
  await env.DB.prepare(
    `INSERT INTO kv (key, value) VALUES ('push_ntfy_pause', ?1)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  )
    .bind(JSON.stringify({ until, via: ntfyRoute(env), code: code || 0 }))
    .run()
}

function pushCount(counts, kind, r) {
  const issue =
    r.status >= 200 && r.status < 300
      ? 'ok'
      : r.relay
        ? 'relay'
        : r.status === 429
          ? 'limit'
          : kind === 'web' && (r.status === 404 || r.status === 410)
            ? 'gone'
            : 'fail'
  counts[`pu_${issue}_${kind}`] = (counts[`pu_${issue}_${kind}`] || 0) + 1
  return counts
}

async function pushStats(env, counts) {
  try {
    await bumpDaily(env, new Date().toISOString().slice(0, 10), counts)
  } catch (e) {
    console.warn('stats_day :', e.message)
  }
}

async function ntfyPausedUntil(env) {
  const raw = await env.DB.prepare(`SELECT value FROM kv WHERE key = 'push_ntfy_pause'`).first('value')
  let p = null
  try {
    p = JSON.parse(raw)
  } catch (e) {}
  return p?.via === ntfyRoute(env) && p.until > Date.now() ? p.until : 0
}

const ntfyLimitKey = (name, now = Date.now()) => `lim:${name}:${new Date(now).toISOString().slice(0, 10)}`

async function bumpNtfyLimits(env, entries) {
  const expires = (Math.floor(Date.now() / 86400000) + 1) * 86400000
  const res = await env.DB.batch(
    entries.map(([name, n]) =>
      env.DB.prepare(
        `INSERT INTO kv (key, value, expires) VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + ?2 RETURNING value`,
      ).bind(ntfyLimitKey(name), n, expires),
    ),
  )
  return res.map((r) => Number(r?.results?.[0]?.value) || 0)
}

async function takeNtfyLimits(env, limits) {
  const amount = (l) => l[2] ?? 1
  await ensureSchema(env)
  const now = await readNtfyLimits(
    env,
    limits.map(([name]) => name),
  )
  if (limits.some((l) => (now.get(l[0]) || 0) + amount(l) > l[1])) return false
  const after = await bumpNtfyLimits(
    env,
    limits.map((l) => [l[0], amount(l)]),
  )
  if (after.every((v, i) => v <= limits[i][1])) return true
  await bumpNtfyLimits(
    env,
    limits.map((l) => [l[0], -amount(l)]),
  ).catch(() => {})
  return false
}

const NTFY_LIVES_ALL = 'ntl'
const NTFY_LIVES_YOUNG = 'ntly'
const ntfyPartsSum = (
  young,
) => `SELECT COALESCE(SUM(${young ? 'CASE WHEN s.created > ?2 THEN CAST(k.value AS INTEGER) ELSE 0 END' : 'CAST(k.value AS INTEGER)'}), 0) AS n
    FROM kv k ${young ? 'LEFT JOIN push_subs s ON s.id = substr(k.key, 9, length(k.key) - 19)' : ''}
    WHERE k.key >= 'lim:ntl_' AND k.key < 'lim:ntl\`' AND substr(k.key, -10) = ?1`

async function ntfyDayTotals(env, now = Date.now()) {
  const [all, young] = [ntfyLimitKey(NTFY_LIVES_ALL, now), ntfyLimitKey(NTFY_LIVES_YOUNG, now)]
  const rows = (await env.DB.prepare(`SELECT key, value FROM kv WHERE key IN (?1, ?2)`).bind(all, young).all()).results || []
  const value = new Map(rows.map((r) => [r.key, Number(r.value) || 0]))
  if (value.has(all)) return { total: value.get(all), young: value.get(young) || 0 }
  const row = await env.DB.prepare(
    `SELECT COALESCE(SUM(CAST(k.value AS INTEGER)), 0) AS total,
            COALESCE(SUM(CASE WHEN s.created > ?2 THEN CAST(k.value AS INTEGER) ELSE 0 END), 0) AS young
        FROM kv k LEFT JOIN push_subs s ON s.id = substr(k.key, 9, length(k.key) - 19)
        WHERE k.key >= 'lim:ntl_' AND k.key < 'lim:ntl\`' AND substr(k.key, -10) = ?1`,
  )
    .bind(new Date(now).toISOString().slice(0, 10), now - NTFY_YOUNG_AGE)
    .first()
  return { total: Number(row?.total) || 0, young: Number(row?.young) || 0 }
}

async function countNtfyLives(env, sent, young, now = Date.now()) {
  const db = env.DB
  const day = new Date(now).toISOString().slice(0, 10)
  const expires = (Math.floor(now / 86400000) + 1) * 86400000
  const total = [...sent.values()].reduce((a, n) => a + n, 0)
  const keyAll = ntfyLimitKey(NTFY_LIVES_ALL, now),
    keyYoung = ntfyLimitKey(NTFY_LIVES_YOUNG, now)
  const ops = [
    db
      .prepare(
        `INSERT INTO kv (key, value, expires) SELECT 'lim:ntl_' || j.key || ':' || ?2, j.value, ?3 FROM json_each(?1) AS j WHERE true
            ON CONFLICT(key) DO UPDATE SET value = CAST(kv.value AS INTEGER) + excluded.value`,
      )
      .bind(JSON.stringify(Object.fromEntries(sent)), day, expires),
  ]
  ops.push(
    db.prepare(`UPDATE kv SET value = CAST(value AS INTEGER) + ?2 WHERE key = ?1`).bind(keyAll, total),
    db
      .prepare(
        `INSERT INTO kv (key, value, expires) SELECT ?2, (${ntfyPartsSum(false)}), ?3
            WHERE NOT EXISTS (SELECT 1 FROM kv WHERE key = ?2)`,
      )
      .bind(day, keyAll, expires),
    db.prepare(`UPDATE kv SET value = CAST(value AS INTEGER) + ?2 WHERE key = ?1`).bind(keyYoung, young),
    db
      .prepare(
        `INSERT INTO kv (key, value, expires) SELECT ?3, (${ntfyPartsSum(true)}), ?4
            WHERE NOT EXISTS (SELECT 1 FROM kv WHERE key = ?3)`,
      )
      .bind(day, now - NTFY_YOUNG_AGE, keyYoung, expires),
  )
  await db.batch(ops)
}

async function readNtfyLimits(env, names) {
  const keys = names.map((name) => ntfyLimitKey(name))
  const rows =
    (await env.DB.prepare(`SELECT key, value FROM kv WHERE key IN (SELECT value FROM json_each(?1))`).bind(JSON.stringify(keys)).all())
      .results || []
  const byKey = new Map(rows.map((r) => [r.key, Number(r.value) || 0]))
  return new Map(names.map((name, i) => [name, byKey.get(keys[i]) || 0]))
}

// own keys only, `constructor` would pass otherwise
const pushLang = (l) => (typeof l === 'string' && Object.prototype.hasOwnProperty.call(PUSH_TEXT, l) ? l : 'en')

async function handlePushKey(env) {
  if (!env.DB) return jsonError('Indisponible', 503)
  return jsonResponse({ key: (await vapidKeys(env)).pub })
}

// a new channel is marked `?`, so a live already running doesn't notify
async function handlePushSubscribe(request, env) {
  if (request.method !== 'POST' || !env.DB) return jsonError('Méthode non autorisée', 405)
  if (overLimit(pushHits, clientKey(request), 60)) return jsonError('Trop de requêtes', 429)
  const body = await request.json().catch(() => null)
  const sub = readPushSubscription(body) ?? readNtfySubscription(body)
  if (!sub) return jsonError('Abonnement invalide', 400)
  await ensureSchema(env)
  // the service worker doesn't know the channels, so copy those of the old subscription
  const replaces = sub.kind === 'ntfy' ? '' : String(body.replaces || '')
  let oldId = null
  if (replaces && replaces !== sub.endpoint && replaces.length <= 1000) {
    try {
      if (new URL(replaces).protocol === 'https:' && PUSH_HOSTS.test(new URL(replaces).hostname)) oldId = await pushIdOf(replaces)
    } catch (e) {}
  }
  let given = Array.isArray(body.channels) ? body.channels : []
  let langAsked = body.lang
  if (oldId && !Array.isArray(body.channels)) {
    given = ((await env.DB.prepare('SELECT login FROM push_follow WHERE sub = ?1').bind(oldId).all()).results || []).map((r) => r.login)
    langAsked = await env.DB.prepare('SELECT lang FROM push_subs WHERE id = ?1').bind(oldId).first('lang')
  }
  const channels = [...new Set(given.map((c) => String(c).toLowerCase()).filter((c) => LOGIN_RE.test(c)))].slice(0, PUSH_MAX_CHANNELS)
  const lang = pushLang(langAsked)
  const id = await pushIdOf(sub.endpoint)
  const hash = await pushIdOf(channels.slice().sort().join(','))
  const known = await env.DB.prepare('SELECT hash FROM push_subs WHERE id = ?1').bind(id).first()
  const old = known?.hash ?? null
  const day = new Date().toISOString().slice(0, 10)
  let topicLimits = null
  if (sub.kind === 'ntfy' && !known) {
    const mine = `ntn_${(await sha256hex(`ntfy|${day}|${clientKey(request)}`)).slice(0, 4)}`
    const net = `ntnn_${(await sha256hex(`ntfy|${day}|net|${clientKey48(request)}`)).slice(0, 4)}`
    topicLimits = [
      [mine, NTFY_NEW_PER_PERSON],
      [net, NTFY_NEW_PER_NETWORK],
      ['ntn', NTFY_NEW_PER_DAY],
    ]
    if (!(await takeNtfyLimits(env, topicLimits))) {
      return jsonError("Trop de nouveaux sujets ntfy aujourd'hui", 429)
    }
  }
  const now = Date.now()
  const ops = [
    env.DB.prepare(
      `INSERT INTO push_subs (id, kind, endpoint, p256dh, auth, lang, hash, created, updated)
         VALUES (?1, ?8, ?2, ?3, ?4, ?5, ?6, ?7, ?7)
         ON CONFLICT(id) DO UPDATE SET endpoint = excluded.endpoint, p256dh = excluded.p256dh,
           auth = excluded.auth, lang = excluded.lang, hash = excluded.hash, updated = excluded.updated`,
    ).bind(id, sub.endpoint, sub.p256dh, sub.auth, lang, hash, now, sub.kind || 'web'),
  ]
  if (old !== hash) {
    const current = known
      ? ((await env.DB.prepare('SELECT login FROM push_follow WHERE sub = ?1').bind(id).all()).results || []).map((r) => r.login)
      : []
    const wanted = new Set(channels),
      had = new Set(current)
    const added = channels.filter((c) => !had.has(c))
    const removed = current.filter((c) => !wanted.has(c))
    const changes = added.length + removed.length
    if (changes) {
      const fresh = added.length
        ? Number(
            await env.DB.prepare(
              `SELECT COUNT(*) AS n FROM json_each(?1) AS j
                WHERE NOT EXISTS (SELECT 1 FROM push_live l WHERE l.login = j.value)`,
            )
              .bind(JSON.stringify(added))
              .first('n'),
          ) || 0
        : 0
      const net = `pfn_${(await sha256hex(`follow|${day}|${clientKey48(request)}`)).slice(0, 4)}`
      const limits = [
        [`pfs_${id}`, PUSH_CHANGES_PER_SUB, changes],
        [net, PUSH_CHANGES_PER_NETWORK, changes],
        ['pfc', PUSH_CHANGES_PER_DAY, changes],
      ]
      if (fresh) limits.push(['pfl', PUSH_NEW_LOGINS_PER_DAY, fresh])
      if (!(await takeNtfyLimits(env, limits))) {
        if (topicLimits)
          await bumpNtfyLimits(
            env,
            topicLimits.map(([name]) => [name, -1]),
          ).catch(() => {})
        return jsonError("Trop de changements de chaînes aujourd'hui, réessaie demain", 429)
      }
    }
    if (removed.length) {
      const list = JSON.stringify(removed)
      ops.push(env.DB.prepare('DELETE FROM push_follow WHERE sub = ?1 AND login IN (SELECT value FROM json_each(?2))').bind(id, list))
      ops.push(
        env.DB.prepare(
          `DELETE FROM push_live WHERE login IN (SELECT value FROM json_each(?1))
                AND NOT EXISTS (SELECT 1 FROM push_follow f WHERE f.login = push_live.login)`,
        ).bind(list),
      )
    }
    if (added.length) {
      const list = JSON.stringify(added)
      ops.push(env.DB.prepare('INSERT OR IGNORE INTO push_follow (login, sub) SELECT value, ?1 FROM json_each(?2)').bind(id, list))
      ops.push(env.DB.prepare(`INSERT OR IGNORE INTO push_live (login, stream) SELECT value, '?' FROM json_each(?1)`).bind(list))
    }
  }
  if (oldId && oldId !== id) {
    ops.push(env.DB.prepare('UPDATE push_queue SET sub = ?1 WHERE sub = ?2').bind(id, oldId))
    ops.push(
      env.DB.prepare(
        `DELETE FROM push_live WHERE login IN (SELECT login FROM push_follow WHERE sub = ?1)
            AND NOT EXISTS (SELECT 1 FROM push_follow f WHERE f.login = push_live.login AND f.sub != ?1)`,
      ).bind(oldId),
    )
    ops.push(env.DB.prepare('DELETE FROM push_follow WHERE sub = ?1').bind(oldId))
    ops.push(env.DB.prepare('DELETE FROM push_subs WHERE id = ?1').bind(oldId))
  }
  await env.DB.batch(ops)
  return jsonResponse({ ok: true, channels: channels.length })
}

async function handlePushUnsubscribe(request, env) {
  if (request.method !== 'POST' || !env.DB) return jsonError('Méthode non autorisée', 405)
  if (overLimit(pushHits, clientKey(request), 60)) return jsonError('Trop de requêtes', 429)
  const body = await request.json().catch(() => null)
  const endpoint = String(body?.subscription?.endpoint || readNtfySubscription(body)?.endpoint || '')
  if (!endpoint) return jsonError('Abonnement invalide', 400)
  await ensureSchema(env)
  const id = await pushIdOf(endpoint)
  await env.DB.batch([
    env.DB.prepare(
      `DELETE FROM push_live WHERE login IN (SELECT login FROM push_follow WHERE sub = ?1)
            AND NOT EXISTS (SELECT 1 FROM push_follow f WHERE f.login = push_live.login AND f.sub != ?1)`,
    ).bind(id),
    env.DB.prepare('DELETE FROM push_subs WHERE id = ?1').bind(id),
    env.DB.prepare('DELETE FROM push_follow WHERE sub = ?1').bind(id),
    env.DB.prepare('DELETE FROM push_queue WHERE sub = ?1').bind(id),
  ])
  return jsonResponse({ ok: true })
}

async function handlePushTest(request, env) {
  if (request.method !== 'POST' || !env.DB) return jsonError('Méthode non autorisée', 405)
  if (overLimit(pushHits, clientKey(request), 60)) return jsonError('Trop de requêtes', 429)
  const body = await request.json().catch(() => null)
  const sub = readPushSubscription(body) ?? readNtfySubscription(body)
  if (!sub) return jsonError('Abonnement invalide', 400)
  const text = PUSH_TEXT[pushLang(body.lang)]
  if (sub.kind === 'ntfy') {
    const via = ntfyRoute(env)
    const refused = (detail, status = 502) =>
      new Response(JSON.stringify({ error: `ntfy.sh : ${detail}`, limit: true, via }), {
        status,
        headers: { ...RESPONSE_HEADERS, 'Content-Type': 'application/json' },
      })
    await ensureSchema(env)
    const id = await pushIdOf(sub.endpoint)
    const known = await env.DB.prepare(`SELECT 1 AS ok FROM push_subs WHERE id = ?1 AND kind = 'ntfy'`).bind(id).first('ok')
    if (!known) return jsonError("Sujet ntfy inconnu : active d'abord les notifications", 404)
    const paused = await ntfyPausedUntil(env)
    if (paused) return refused(`pause jusqu'à ${new Date(paused).toISOString().slice(11, 16)} UTC après un refus (429)`)
    if (
      !(await takeNtfyLimits(env, [
        [`ntt_${id}`, NTFY_TESTS_PER_TOPIC],
        ['ntt', NTFY_TESTS_PER_DAY],
      ]))
    ) {
      return refused("trop de tests aujourd'hui", 429)
    }
    const [r] = await sendNtfy(env, [ntfySwitchMessage(sub, body.lang)])
    await pushStats(env, pushCount({ pu_test: 1 }, 'ntfy', r))
    if (r.status >= 200 && r.status < 300) return jsonResponse({ ok: true, via })
    if (r.relay) return jsonError(`Relais ntfy : ${r.relay}`, 502)
    if (r.status !== 429) return jsonError(`ntfy.sh : ${r.status}`, 502)
    // one refused test must not pause everyone's notifications
    if (r.code === NTFY_DAILY_QUOTA) await ntfyPause(env, r.code)
    return refused(`429${r.code ? ` (${r.code})` : ''}`)
  }
  const status = await sendPush(env, sub, { title: 'Unblock', body: text.test, tag: 'test', url: '/' })
  await pushStats(env, pushCount({ pu_test: 1 }, 'web', { status }))
  return status >= 200 && status < 300 ? jsonResponse({ ok: true }) : jsonError(`Service de push : ${status}`, 502)
}

async function pushTick(env) {
  if (!env.DB) return
  await ensureSchema(env)
  const now = Date.now()
  const check = Math.floor(now / 60000) % 2 === 0
  const counts = {}
  if (check) await pushCheckLives(env, now, counts)
  await pushSend(env, check ? PUSH_SENDS_WITH_CHECK : PUSH_SENDS_PER_RUN, counts)
  await pushStats(env, counts)
}

const PUSH_CHECK_WINDOW = PUSH_GQL_PER_RUN * 100
const PUSH_CURSOR_KEY = 'push_live_cursor'
const PUSH_TIDY_EVERY = 180

async function pushCheckLives(env, now, counts = {}) {
  const db = env.DB
  const W = PUSH_CHECK_WINDOW

  const [cur, head] = await db.batch([
    db.prepare(`SELECT value, meta FROM kv WHERE key = ?1`).bind(PUSH_CURSOR_KEY),
    db
      .prepare(
        `SELECT login, stream FROM push_live
            WHERE login > COALESCE((SELECT value FROM kv WHERE key = ?1), '') ORDER BY login LIMIT ?2`,
      )
      .bind(PUSH_CURSOR_KEY, W),
  ])
  const cursor = String(cur?.results?.[0]?.value || '')
  const state = parseMeta(cur?.results?.[0]?.meta) || {}
  const first = head?.results || []
  const more =
    first.length < W && cursor
      ? (
          await db
            .prepare(`SELECT login, stream FROM push_live WHERE login <= ?1 ORDER BY login LIMIT ?2`)
            .bind(cursor, W - first.length)
            .all()
        ).results || []
      : []
  const rows = first.concat(more)
  const known = new Map(rows.map((r) => [r.login, r.stream]))
  const logins = rows.map((r) => r.login)
  const changes = []
  const started = []
  for (let k = 0; k < logins.length; k += 100) {
    const slice = logins.slice(k, k + 100)
    let users = []
    try {
      const data = await twitchGQL(
        `query($logins: [String!]) { users(logins: $logins) {
                login displayName profileImageURL(width: 70) stream { id title game { displayName } } } }`,
        { logins: slice },
      )
      users = data?.data?.users || []
    } catch (e) {
      continue
    }
    for (const u of users) {
      if (!u?.login) continue
      const login = u.login.toLowerCase()
      const stream = u.stream?.id ? String(u.stream.id) : null
      const before = known.get(login)
      if (stream === before) continue
      changes.push([login, stream])
      if (stream && before !== '?') {
        started.push({
          login,
          name: u.displayName || login,
          title: u.stream.title || '',
          game: u.stream.game?.displayName || '',
          icon: u.profileImageURL || '',
          stream,
        })
      }
    }
  }
  const after = new Map(known)
  for (const [login, stream] of changes) after.set(login, stream)
  const liveIn = (list) => list.reduce((n, r) => n + (after.get(r.login) && after.get(r.login) !== '?' ? 1 : 0), 0)
  const snap = { ...state }
  let next = rows.length ? rows[rows.length - 1].login : ''
  if (rows.length < W) {
    next = ''
    Object.assign(snap, { n: rows.length, live: liveIn(rows), at: now, rn: 0, rl: 0 })
  } else if (first.length < W) {
    Object.assign(snap, {
      n: (state.rn || 0) + first.length,
      live: (state.rl || 0) + liveIn(first),
      at: now,
      rn: more.length,
      rl: liveIn(more),
    })
  } else {
    Object.assign(snap, { rn: (state.rn || 0) + first.length, rl: (state.rl || 0) + liveIn(first) })
  }
  const tidy = Math.floor(now / 120000) % PUSH_TIDY_EVERY === 0 || !Number.isFinite(state.f)

  const writes = [db.prepare(PUSH_QUEUE_KIND_FILL)]
  const queuedAt = writes.length
  if (started.length) {
    // written before push_live, so two checks at once can't queue a live twice
    writes.push(
      db
        .prepare(
          `INSERT INTO push_queue (sub, body, at, kind)
            SELECT f.sub, j.value, ?2, CASE WHEN s.kind = 'ntfy' THEN 'ntfy' ELSE 'web' END FROM json_each(?1) j
            JOIN push_live l ON l.login = json_extract(j.value, '$.login')
                AND l.stream IS NOT json_extract(j.value, '$.stream') AND l.stream IS NOT '?'
            JOIN push_follow f ON f.login = l.login
            LEFT JOIN push_subs s ON s.id = f.sub`,
        )
        .bind(JSON.stringify(started), now),
    )
  }
  if (changes.length) {
    writes.push(
      db
        .prepare(
          `INSERT INTO push_live (login, stream)
            SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?1) WHERE true
            ON CONFLICT(login) DO UPDATE SET stream = excluded.stream`,
        )
        .bind(JSON.stringify(changes)),
    )
  }
  writes.push(db.prepare(`DELETE FROM push_queue WHERE kind IN ('web', 'ntfy') AND at < ?1`).bind(now - PUSH_QUEUE_TTL))
  if (tidy) {
    const idle = now - NTFY_IDLE
    const idleSubs = `SELECT id FROM push_subs WHERE kind = 'ntfy' AND updated < ?1`
    writes.push(
      db.prepare(`DELETE FROM push_queue WHERE sub IN (${idleSubs})`).bind(idle),
      db.prepare(`DELETE FROM push_follow WHERE sub IN (${idleSubs})`).bind(idle),
      db.prepare(`DELETE FROM push_subs WHERE kind = 'ntfy' AND updated < ?1`).bind(idle),
      db.prepare('DELETE FROM push_live WHERE NOT EXISTS (SELECT 1 FROM push_follow f WHERE f.login = push_live.login)'),
    )
  }
  const same = next === cursor && ['n', 'live', 'rn', 'rl'].every((k) => snap[k] === state[k])
  if (!same || tidy) {
    writes.push(
      db
        .prepare(
          `INSERT INTO kv (key, value, meta) VALUES (?1, ?2, ?3)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value, meta = excluded.meta`,
        )
        .bind(PUSH_CURSOR_KEY, next, JSON.stringify(snap)),
    )
  }
  if (tidy) {
    writes.push(
      db
        .prepare(
          `UPDATE kv SET meta = json_set(meta, '$.f', (SELECT COUNT(*) FROM push_follow), '$.fAt', ?2)
            WHERE key = ?1`,
        )
        .bind(PUSH_CURSOR_KEY, now),
    )
  }
  const res = await db.batch(writes)
  if (started.length) {
    counts.pu_lives = started.length
    counts.pu_queued = Number(res?.[queuedAt]?.meta?.changes) || 0
  }
}

async function pushSend(env, room, counts = {}) {
  const db = env.DB
  const ntfyOn = !(await ntfyPausedUntil(env))
  // one query per kind, so one queue can't block the other
  const pick = (kind, n) =>
    db
      .prepare(
        `SELECT q.id, q.body, s.id AS sid, s.kind, s.endpoint, s.p256dh, s.auth, s.lang, s.created
        FROM push_queue q JOIN push_subs s ON s.id = q.sub WHERE q.kind = ?2
        ORDER BY q.at, q.id LIMIT ?1`,
      )
      .bind(n, kind)
  const lanes = await db.batch([pick('web', room), ...(ntfyOn ? [pick('ntfy', PUSH_NTFY_PER_RUN)] : [])])
  const queue = lanes.flatMap((r) => r?.results || [])
  if (!queue.length) return
  const done = []
  const gone = []
  const notice = (q) => {
    let live = {}
    try {
      live = JSON.parse(q.body)
    } catch (e) {}
    const title = PUSH_TEXT[pushLang(q.lang)].live(live.name || live.login)
    return { live, title, body: [live.title, live.game].filter(Boolean).join(' · ') }
  }
  const sendNtfyRows = async () => {
    let ntfyRows = queue.filter((q) => q.kind === 'ntfy')
    if (!ntfyRows.length) return
    const sids = [...new Set(ntfyRows.map((q) => q.sid))]
    const used = await readNtfyLimits(
      env,
      sids.map((sid) => `ntl_${sid}`),
    ).catch(() => new Map())
    const day = env.NTFY_TOKEN ? { total: 0, young: 0 } : await ntfyDayTotals(env).catch(() => ({ total: 0, young: 0 }))
    const [budget, youngBudget] = env.NTFY_TOKEN ? [Infinity, Infinity] : [NTFY_LIVES_PER_DAY, NTFY_YOUNG_PER_DAY]
    const young = (q) => Date.now() - (Number(q.created) || 0) < NTFY_YOUNG_AGE
    let all = day.total,
      recent = day.young
    const taken = new Map()
    ntfyRows = ntfyRows.filter((q) => {
      const n = (taken.get(q.sid) ?? used.get(`ntl_${q.sid}`) ?? 0) + 1
      taken.set(q.sid, n)
      if (n <= NTFY_SWITCH_PER_TOPIC && all < budget && !(young(q) && recent >= youngBudget)) {
        all++
        if (young(q)) recent++
        return true
      }
      done.push(q.id)
      return false
    })
    if (!ntfyRows.length) return
    const results = await sendNtfy(
      env,
      ntfyRows.map((q) => ntfySwitchMessage(q, q.lang)),
    )
    if (results.length && results.every((r) => r.relay)) pushCount(counts, 'ntfy', results[0])
    const sent = new Map()
    let sentYoung = 0
    results.forEach((r, i) => {
      if (!r.relay) pushCount(counts, 'ntfy', r)
      if (r.status !== 429 && r.status !== 503) done.push(ntfyRows[i].id)
      if (r.status >= 200 && r.status < 300) {
        sent.set(ntfyRows[i].sid, (sent.get(ntfyRows[i].sid) || 0) + 1)
        if (young(ntfyRows[i])) sentYoung++
      }
    })
    if (sent.size) {
      await countNtfyLives(env, sent, sentYoung).catch((e) => console.warn('ntfy : part des sujets non comptée,', e.message))
    }
    const refused = results.find((r) => r.status === 429)
    if (refused) await ntfyPause(env, refused.code)
  }
  await Promise.all([
    sendNtfyRows(),
    ...queue
      .filter((q) => q.kind !== 'ntfy')
      .map(async (q) => {
        const n = notice(q)
        const status = await sendPush(env, q, {
          title: n.title,
          body: n.body,
          icon: n.live.icon || '',
          tag: `live-${n.live.login}`,
          url: `/${n.live.login}`,
        })
        pushCount(counts, 'web', { status })
        if (status === 404 || status === 410) gone.push(q.sid)
        if (status !== 429) done.push(q.id)
      }),
  ])
  const cleanup = [db.prepare('DELETE FROM push_queue WHERE id IN (SELECT value FROM json_each(?1))').bind(JSON.stringify(done))]
  if (gone.length) {
    const list = JSON.stringify(gone)
    cleanup.push(db.prepare('DELETE FROM push_subs WHERE id IN (SELECT value FROM json_each(?1))').bind(list))
    cleanup.push(db.prepare('DELETE FROM push_follow WHERE sub IN (SELECT value FROM json_each(?1))').bind(list))
    cleanup.push(db.prepare('DELETE FROM push_queue WHERE sub IN (SELECT value FROM json_each(?1))').bind(list))
  }
  await db.batch(cleanup)
}

// audit log and erasing a person's data
const AUDIT_PREFIX = 'audit_'
const AUDIT_TTL = 90 * 86400
const AUDIT_FROM = ['stats', 'app', 'key']
const auditExcerpt = (v, max = 60) => {
  const s = cleanText(v, 400).replace(/\s+/g, ' ')
  return s.length > max ? `${s.slice(0, max - 1)}…` : s
}

async function writeAudit(env, { who, by = null, from, what, detail = '' }) {
  if (!env.DB) return
  const at = Date.now()
  const meta = {
    at,
    who: cleanText(who, 60) || '?',
    from: AUDIT_FROM.includes(from) ? from : 'stats',
    what: cleanText(what, 40),
    ...(detail ? { detail: cleanText(detail, 300) } : {}),
    ...(by ? { by: cleanText(by, 40) } : {}),
  }
  await store(env).put(`${AUDIT_PREFIX}${at.toString(36)}_${crypto.randomUUID().slice(0, 6)}`, '', {
    metadata: meta,
    expirationTtl: AUDIT_TTL,
  })
}

async function adminActor(request) {
  const who = await tokenIdentity(request).catch(() => null)
  return {
    who: who?.login || (who?.userId ? `#${who.userId}` : '?'),
    by: who?.userId ? `twitch:${who.userId}` : null,
    from: request.headers.get('Origin') ? 'stats' : 'app',
  }
}

async function audited(request, env, ctx, run) {
  const res = await run(request)
  const body = parsedBodies.get(request)
  if (request.method !== 'POST' || !res.ok || !body || !env.DB) return res
  const path = new URL(request.url).pathname
  const describe = (answer) => describeAdminAction(path, body, answer)
  if (!describe({})) return res
  const out = res.clone()
  const note = (async () => {
    const act = describe((await out.json().catch(() => null)) || {})
    if (act) await writeAudit(env, { ...(await adminActor(request)), ...act })
  })().catch((e) => logCaught('audit', e))
  if (ctx?.waitUntil) ctx.waitUntil(note)
  else await note
  return res
}

function describeAdminAction(path, b, out) {
  switch (path) {
    case '/api/admin/usage/delete': {
      const key = String(b.key || '')
      const target = b.target !== 'key' ? cleanText(b.target, 12) : key.startsWith(USAGE_ACCOUNT_PREFIX) ? 'one account' : 'one install'
      return { what: 'usage.delete', detail: `${target} — ${Number(out.deleted) || 0} deleted` }
    }
    case '/api/admin/sync/delete':
      return { what: 'sync.delete', detail: forgetCounts(out.found) }
    case '/api/admin/announcement':
      if (Array.isArray(b.templates)) return { what: 'announce.templates', detail: `${(out.templates || []).length} template(s)` }
      if (b.clear === true) return { what: 'announce.clear' }
      return {
        what: b.edit === true ? 'announce.edit' : 'announce.publish',
        detail: auditExcerpt(out.announcement?.title || out.announcement?.message),
      }
    case '/api/admin/sources':
      return {
        what: b.reset === true ? 'sources.reset' : 'sources.save',
        detail: (out.sources || []).map((s) => `${s.id}${s.on ? '' : ' (off)'}`).join(', '),
      }
    case '/api/admin/proxy-token':
      return { what: 'proxy.mode', detail: cleanText(out.mode, 10) }
    case '/api/admin/poll':
      if (b.clear === true) return { what: 'poll.clear' }
      return { what: b.end === true ? 'poll.end' : 'poll.start', detail: auditExcerpt(out.poll?.question) }
    case '/api/admin/feedback':
      if (b.seen) return null
      if (typeof b.reply?.key === 'string')
        return { what: 'report.reply', detail: `${b.reply.key} — ${auditExcerpt(b.reply.message) || 'pictures'}` }
      if (typeof b.status?.key === 'string') return { what: 'report.status', detail: `${b.status.key} → ${cleanText(b.status.status, 12)}` }
      if (b.testWebhook === true) return { what: 'webhook.test' }
      if (typeof b.delete === 'string') return { what: 'report.delete', detail: b.delete }
      if (b.clear === true) return { what: 'report.clear', detail: `${Number(out.deleted) || 0} report(s)` }
      return null
  }
  return null
}

async function handleAdminAudit(request, env) {
  const { denied } = await requireAdmin(request)
  if (denied) return denied
  if (!env.DB) return jsonError("Base D1 'DB' non liée au Worker.", 500)
  await ensureSchema(env)
  const { results } = await env.DB.prepare(
    `SELECT meta FROM kv WHERE key >= ?1 AND key < ?2 AND ${alive(Date.now())}
        ORDER BY key DESC LIMIT 300`,
  )
    .bind(AUDIT_PREFIX, 'audit`')
    .all()
  const entries = (results || []).map((r) => parseMeta(r.meta)).filter(Boolean)
  return new Response(JSON.stringify({ entries, days: AUDIT_TTL / 86400 }), {
    headers: { ...RESPONSE_HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  })
}

const FORGET_MAX = 10
const FORGET_FOUND = ['sync', 'settings', 'usage', 'votes', 'reactions', 'reports', 'pictures', 'posts', 'subscriptions', 'channels']
const forgetCounts = (found) =>
  FORGET_FOUND.filter((k) => Number(found?.[k]) > 0)
    .map((k) => `${k} ${Number(found[k])}`)
    .join(', ') || 'nothing stored'
const FORGET_PHOTOS = `key >= 'fbimg_' AND key < 'fbimg\`'
    AND EXISTS (SELECT 1 FROM json_each(?1) AS j WHERE substr(kv.key, 7, length(j.value) + 1) = j.value || '_')`

const pushEndpointOk = (s) => {
  try {
    const u = new URL(s)
    return u.protocol === 'https:' && PUSH_HOSTS.test(u.hostname) && s.length <= 1000
  } catch (e) {
    return false
  }
}

function parseForgetTargets(raw) {
  const t = { twitch: [], logins: [], installs: [], reports: [], posts: [], discord: [], snowflakes: [], subs: [], unknown: [], kept: [] }
  const tokens = [
    ...new Set(
      String(raw ?? '')
        .split(/[\s,;]+/)
        .filter(Boolean),
    ),
  ]
  for (const tok of tokens.slice(0, FORGET_MAX)) {
    let m
    if ((m = /^<@!?(\d{5,25})>$/.exec(tok))) t.discord.push(m[1])
    else if ((m = /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/channels\/\d+\/(\d{5,25})(?:\/\d+)?\/?$/.exec(tok)))
      t.posts.push(m[1])
    else if (FEEDBACK_KEY_RE.test(tok)) t.reports.push(tok)
    else if (/^[0-9a-fA-F-]{36}$/.test(tok)) t.installs.push(tok)
    else if ((m = /^(?:https:\/\/ntfy\.sh\/)?(tu-[a-z0-9]{20,40})$/.exec(tok)))
      t.subs.push({ endpoint: `${NTFY_URL}/${m[1]}`, label: `ntfy topic ${m[1].slice(0, 7)}…` })
    else if (pushEndpointOk(tok)) t.subs.push({ endpoint: tok, label: `Web Push (${new URL(tok).hostname})` })
    else if (/^\d{15,25}$/.test(tok)) t.snowflakes.push(tok)
    else if (/^\d{1,14}$/.test(tok)) {
      t.twitch.push(tok)
      continue
    } else if ((m = /^@?([A-Za-z0-9_]{1,25})$/.exec(tok))) {
      t.logins.push(m[1].toLowerCase())
      continue
    } else {
      t.unknown.push(tok.slice(0, 40))
      continue
    }
    t.kept.push(tok)
  }
  if (tokens.length > FORGET_MAX) t.unknown.push(`+${tokens.length - FORGET_MAX} more (${FORGET_MAX} at most)`)
  return t
}

async function forgetAccounts(ids, logins) {
  const asks = [...ids.map((v) => ['id', 'ID', v]), ...logins.map((v) => ['login', 'String', v])]
  const out = new Map()
  if (!asks.length) return out
  let data = null
  try {
    data = (
      await twitchGQL(
        `query(${asks.map(([, type], i) => `$v${i}: ${type}!`).join(', ')}) {
            ${asks.map(([by], i) => `a${i}: user(${by}: $v${i}) { id login }`).join(' ')} }`,
        Object.fromEntries(asks.map(([, , v], i) => [`v${i}`, v])),
      )
    )?.data
  } catch (e) {
    logCaught('forget/twitch', e)
  }
  if (!data) return null
  asks.forEach(([by, , v], i) => {
    const u = data[`a${i}`]
    if (/^\d{1,14}$/.test(String(u?.id || '')) && LOGIN_RE.test(String(u.login || ''))) {
      out.set(`${by}:${v}`, { id: String(u.id), login: String(u.login).toLowerCase() })
    }
  })
  return out
}

// erases by account id, a login may have changed hands since the preview
async function forgetPerson(env, ctx, raw, { dry = true, actor = null } = {}) {
  await ensureSchema(env)
  const db = env.DB
  const live = alive(Date.now())
  const t = parseForgetTargets(raw)
  const targets = []
  const unknown = [...t.unknown]
  const found = Object.fromEntries(FORGET_FOUND.map((k) => [k, 0]))
  const logins = dry ? [...new Set(t.logins)] : []
  if (!dry) for (const l of t.logins) unknown.push(`@${l} (erasing needs the Twitch ID: preview first)`)
  const twitch = await forgetAccounts(t.twitch, logins)
  const accounts = new Map(t.twitch.map((id) => [id, twitch ? twitch.get(`id:${id}`)?.login || '' : null]))
  for (const l of logins) {
    const u = twitch?.get(`login:${l}`)
    if (u) accounts.set(u.id, u.login)
    else unknown.push(twitch ? `@${l} (no such Twitch account)` : `@${l} (Twitch didn’t answer: try again)`)
  }
  for (const [id, login] of accounts) {
    targets.push({ kind: 'twitch', label: `Twitch #${id}${login ? ` (@${login})` : login === '' ? ' (no Twitch account now)' : ''}` })
  }
  for (const d of t.installs) targets.push({ kind: 'install', label: `install ${d.slice(0, 8)}…` })
  for (const k of t.reports) targets.push({ kind: 'report', label: k })
  for (const p of t.posts) targets.push({ kind: 'post', label: `Discord post ${p}` })
  for (const d of t.discord) targets.push({ kind: 'discord', label: `Discord user ${d}` })
  for (const s of t.snowflakes) targets.push({ kind: 'discord', label: `Discord ${s}` })
  for (const s of t.subs) targets.push({ kind: 'subscription', label: s.label })

  const kinds = new Map()
  for (const id of accounts.keys()) {
    kinds.set(`user_${id}`, 'sync')
    kinds.set(`prefs_${id}`, 'settings')
    kinds.set(`${USAGE_ACCOUNT_PREFIX}${id}`, 'usage')
  }
  // the iPhone app sends its id in uppercase, the site in lowercase
  for (const d of t.installs) for (const v of [d, d.toLowerCase(), d.toUpperCase()]) kinds.set(`${USAGE_PREFIX}${v}`, 'usage')
  for (const p of [...t.posts, ...t.snowflakes]) kinds.set(`${FEEDBACK_DISCORD_PREFIX}${p}`, 'link')
  const devices = [...new Set(t.installs.map((d) => d.toLowerCase()))]
  const people = [...new Set([...t.discord, ...t.snowflakes])]
  const reads = []
  if (kinds.size)
    reads.push([
      'have',
      db
        .prepare(`SELECT key, value FROM kv WHERE key IN (SELECT value FROM json_each(?1)) AND ${live}`)
        .bind(JSON.stringify([...kinds.keys()])),
    ])
  if (devices.length) {
    reads.push([
      'votes',
      db
        .prepare(
          `SELECT key FROM kv WHERE ((key >= 'pollv_' AND key < 'pollv\`') OR (key >= 'annr_' AND key < 'annr\`'))
            AND lower(substr(key, -36)) IN (SELECT value FROM json_each(?1)) AND ${live}`,
        )
        .bind(JSON.stringify(devices)),
    ])
  }
  if (people.length) {
    reads.push([
      'discord',
      db
        .prepare(
          `SELECT key FROM kv WHERE key >= 'fb_' AND key < 'fb\`'
            AND (CASE WHEN json_valid(meta) THEN json_extract(meta, '$.du') END) IN (SELECT value FROM json_each(?1)) AND ${live}`,
        )
        .bind(JSON.stringify(people)),
    ])
    reads.push([
      'sgvotes',
      db
        .prepare(
          `SELECT key FROM kv WHERE key >= 'sgv_' AND key < 'sgv\`'
            AND EXISTS (SELECT 1 FROM json_each(?1) AS j WHERE substr(kv.key, -length(j.value) - 1) = '_' || j.value) AND ${live}`,
        )
        .bind(JSON.stringify(people)),
    ])
  }
  const got = reads.length ? await db.batch(reads.map(([, q]) => q)) : []
  const rows = Object.fromEntries(reads.map(([name], i) => [name, got[i]?.results || []]))
  const doomed = new Set()
  const reportKeys = new Set(t.reports)
  const posts = new Set()
  for (const r of rows.have || []) {
    const kind = kinds.get(r.key)
    if (kind === 'link') {
      if (FEEDBACK_KEY_RE.test(String(r.value))) reportKeys.add(String(r.value))
      doomed.add(r.key)
      posts.add(r.key.slice(FEEDBACK_DISCORD_PREFIX.length))
      continue
    }
    found[kind]++
    doomed.add(r.key)
  }
  for (const r of rows.votes || []) {
    doomed.add(r.key)
    found[r.key.startsWith(POLL_VOTE_PREFIX) ? 'votes' : 'reactions']++
  }
  for (const r of rows.discord || []) reportKeys.add(r.key)
  for (const r of rows.sgvotes || []) {
    doomed.add(r.key)
    found.votes++
  }

  const reportList = JSON.stringify([...reportKeys])
  if (reportKeys.size) {
    const [metas, pics] = (
      await db.batch([
        db.prepare(`SELECT key, meta FROM kv WHERE key IN (SELECT value FROM json_each(?1)) AND ${live}`).bind(reportList),
        db.prepare(`SELECT COUNT(*) AS n FROM kv WHERE ${FORGET_PHOTOS}`).bind(reportList),
      ])
    ).map((r) => r?.results || [])
    for (const r of metas) {
      const m = parseMeta(r.meta) || {}
      found.reports++
      doomed.add(r.key)
      if (/^\d{5,25}$/.test(String(m.dt || ''))) {
        posts.add(String(m.dt))
        doomed.add(`${FEEDBACK_DISCORD_PREFIX}${m.dt}`)
      }
    }
    found.pictures = Number(pics[0]?.n) || 0
  }
  found.posts = posts.size

  const subIds = [...new Set(await Promise.all(t.subs.map((s) => pushIdOf(s.endpoint))))]
  const subList = JSON.stringify(subIds)
  if (subIds.length) {
    const [subs, follows] = (
      await db.batch([
        db.prepare(`SELECT id FROM push_subs WHERE id IN (SELECT value FROM json_each(?1))`).bind(subList),
        db.prepare(`SELECT COUNT(*) AS n FROM push_follow WHERE sub IN (SELECT value FROM json_each(?1))`).bind(subList),
      ])
    ).map((r) => r?.results || [])
    found.subscriptions = subs.length
    found.channels = Number(follows[0]?.n) || 0
  }

  if (!dry) {
    const ops = []
    for (const k of [...doomed]) {
      if (k.startsWith(POLL_VOTE_PREFIX)) doomed.add(`${POLL_COUNT_PREFIX}${k.slice(POLL_VOTE_PREFIX.length, k.lastIndexOf('_'))}`)
    }
    if (doomed.size) ops.push(db.prepare(`DELETE FROM kv WHERE key IN (SELECT value FROM json_each(?1))`).bind(JSON.stringify([...doomed])))
    if (people.length) {
      ops.push(
        db
          .prepare(`DELETE FROM kv WHERE key IN (SELECT ?2 || value FROM json_each(?1))`)
          .bind(JSON.stringify(people), SUGGEST_COOLDOWN_PREFIX),
      )
      ops.push(
        db
          .prepare(
            `DELETE FROM kv WHERE key >= 'lim:sgp_' AND key < 'lim:sgp\`'
                AND EXISTS (SELECT 1 FROM json_each(?1) AS j WHERE substr(kv.key, 9, length(j.value) + 1) = j.value || ':')`,
          )
          .bind(JSON.stringify(people)),
      )
    }
    if (reportKeys.size) {
      ops.push(db.prepare(`DELETE FROM kv WHERE ${FORGET_PHOTOS}`).bind(reportList))
      ops.push(
        db
          .prepare(
            `DELETE FROM kv WHERE key >= 'sgv_' AND key < 'sgv\`'
                AND EXISTS (SELECT 1 FROM json_each(?1) AS j WHERE substr(kv.key, 5, length(j.value) + 1) = j.value || '_')`,
          )
          .bind(reportList),
      )
    }
    if (subIds.length) {
      ops.push(
        db
          .prepare(
            `DELETE FROM push_live WHERE login IN (SELECT login FROM push_follow WHERE sub IN (SELECT value FROM json_each(?1)))
                    AND NOT EXISTS (SELECT 1 FROM push_follow f WHERE f.login = push_live.login AND f.sub NOT IN (SELECT value FROM json_each(?1)))`,
          )
          .bind(subList),
        db.prepare(`DELETE FROM push_subs WHERE id IN (SELECT value FROM json_each(?1))`).bind(subList),
        db.prepare(`DELETE FROM push_follow WHERE sub IN (SELECT value FROM json_each(?1))`).bind(subList),
        db.prepare(`DELETE FROM push_queue WHERE sub IN (SELECT value FROM json_each(?1))`).bind(subList),
      )
    }
    if (ops.length) await db.batch(ops)
    await dropStatsCache(env)
    await writeAudit(env, { ...(actor || { who: '?', from: 'stats' }), what: 'forget', detail: forgetCounts(found) })
  }
  return { ok: true, dry, targets, unknown, found, who: [...accounts.keys(), ...t.kept].join(' ') }
}

async function handleAdminForget(request, env, ctx) {
  if (request.method !== 'POST') return jsonError('Method Not Allowed', 405)
  const { denied } = await requireAdmin(request)
  if (denied) return denied
  if (!env.DB) return jsonError("Base D1 'DB' non liée au Worker.", 500)
  let body
  if (!(body = await readJsonObject(request))) return jsonError('JSON invalide', 400)
  const r = await forgetPerson(env, ctx, body.who, { dry: body.dry !== false, actor: await adminActor(request) })
  return new Response(JSON.stringify(r), {
    headers: { ...RESPONSE_HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  })
}

// older relays only accept app links, so the address is also in the text
const NTFY_SWITCH_TEXT = {
  fr: {
    title: 'Notifications de live : passe au site',
    message: (u) =>
      `ntfy ne te prévient plus des lives. Ajoute le site Unblock à ton écran d'accueil et active ses notifications (Réglages → Notifications → Lives des chaînes suivies) : ${u}`,
    button: 'Voir comment',
  },
  en: {
    title: 'Live notifications: switch to the website',
    message: (u) =>
      `ntfy no longer tells you when channels go live. Add the Unblock website to your home screen and turn on its notifications (Settings → Notifications → Followed channels going live): ${u}`,
    button: 'Show me how',
  },
  es: {
    title: 'Notificaciones de directos: pásate al sitio',
    message: (u) =>
      `ntfy ya no te avisa de los directos. Añade el sitio de Unblock a tu pantalla de inicio y activa sus notificaciones (Ajustes → Notificaciones → Directos de los canales seguidos): ${u}`,
    button: 'Ver cómo',
  },
  it: {
    title: 'Notifiche delle dirette: passa al sito',
    message: (u) =>
      `ntfy non ti avvisa più delle dirette. Aggiungi il sito di Unblock alla schermata Home e attiva le sue notifiche (Impostazioni → Notifiche → Dirette dei canali seguiti): ${u}`,
    button: 'Scopri come',
  },
  ru: {
    title: 'Уведомления о трансляциях: перейдите на сайт',
    message: (u) =>
      `ntfy больше не сообщает о трансляциях. Добавьте сайт Unblock на главный экран и включите его уведомления (Настройки → Уведомления → Трансляции отслеживаемых каналов): ${u}`,
    button: 'Как это сделать',
  },
  'zh-Hant': {
    title: '開台通知：請改用網站',
    message: (u) => `ntfy 不再通知開台。請把 Unblock 網站加到主畫面並開啟它的通知（設定 → 通知 → 追隨的頻道開台）：${u}`,
    button: '查看做法',
  },
}

const ntfySwitchUrl = () => `${USAGE_ORIGINS[0]}/?install=notifications`

function ntfySwitchMessage(sub, lang) {
  const text = NTFY_SWITCH_TEXT[pushLang(lang)] || NTFY_SWITCH_TEXT.en
  const url = ntfySwitchUrl()
  return {
    topic: ntfyTopic(sub),
    title: text.title,
    message: text.message(url),
    click: url,
    tags: ['bell'],
    actions: [{ action: 'view', label: text.button, url, clear: true }],
  }
}
