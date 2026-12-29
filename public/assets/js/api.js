import { store } from './store.js'
import { cleanStart, fetchPlaylist } from './adbackup.js'
import { logError } from './errlog.js'
import { browserCodecs, videoFamily } from './hq.js'
import { setSourceNames } from './i18n.js'
import { cleanSources, completeOrder, orderToSave, storeSources, storedSources } from './sources.js'
import { createProxyTokens, tokenInit } from './proxytoken.js'

const CFG = window.TU_CONFIG ?? {}

export function normalizeWorker(raw) {
  let s = String(raw || '').trim()
  if (!s) return null
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`
  try {
    const u = new URL(s)
    if (!/^https?:$/.test(u.protocol) || !u.hostname || u.search) return null
    return `${u.origin}${u.pathname.replace(/\/+$/, '').replace(/\/api$/i, '')}`
  } catch {
    return null
  }
}

const CUSTOM = normalizeWorker(store.prefs.customWorker)
const CUSTOM_ALL = Boolean(CUSTOM && store.prefs.customWorkerAll)
export const CUSTOM_WORKER = CUSTOM

export const OFFICIAL_URL = CFG.apiUrl === 'same-origin' ? location.origin : CFG.apiUrl || 'https://unblock.emilioaguirre.dev'
export const API_URL = CUSTOM_ALL ? CUSTOM : OFFICIAL_URL

const FALLBACK_URLS = CFG.fallbackApiUrls ?? []
const originOf = (u) => {
  try {
    return new URL(u).origin
  } catch {
    return null
  }
}
export const WORKER_BASES = [
  ...new Set([API_URL, OFFICIAL_URL, ...FALLBACK_URLS.map(originOf).filter(Boolean), ...(CUSTOM ? [CUSTOM] : [])]),
]
const OWN_BASES = CUSTOM ? [CUSTOM, ...WORKER_BASES.filter((b) => b !== CUSTOM)] : [...WORKER_BASES.slice(1), WORKER_BASES[0]]
// run by others: asked last, for public video only, never with an account's token
const BACKUP_BASES = (CFG.backupApiUrls ?? []).map(originOf).filter((b) => b && !WORKER_BASES.includes(b))
const LOOKUP_BASES = [...OWN_BASES, ...BACKUP_BASES]
export const isWorker = (base) => LOOKUP_BASES.includes(base)

// run by the same people as the first source, so only this one falls back to it
const PARTNER_RELAY = 'https://relais.mxfia19.duckdns.org'
export const RELAY_BASE = CUSTOM ? null : originOf(CFG.relayUrl)
let sourceList = storedSources().list
const relayOf = (id) => sourceList.find((s) => s.id === id)?.url ?? null
export const isRelaySource = (id) => Boolean(relayOf(id))
const seenRelays = new Set(sourceList.map((s) => s.url).filter(Boolean))
const backupRelay = () => (RELAY_BASE && RELAY_BASE === PARTNER_RELAY ? (sourceList.find((s) => s.url)?.url ?? null) : null)
export let SOFIA_BASE = backupRelay()
const isSofia = (base) => Boolean(SOFIA_BASE) && seenRelays.has(base)

// a group's token must never be sent to another group's servers
function proxyTokenGroup(url) {
  let u
  try {
    u = new URL(url)
  } catch {
    return null
  }
  const base = u.origin + u.pathname.replace(/\/api\/proxy$/, '').replace(/\/+$/, '')
  if (CUSTOM && base === CUSTOM) return { group: `custom ${CUSTOM}`, base }
  if (base !== u.origin) return null
  // each operator signs its own tokens, so ours never reach the others
  if (seenRelays.has(base) || base === PARTNER_RELAY || BACKUP_BASES.includes(base)) return { group: 'partner', base }
  if (base === RELAY_BASE || WORKER_BASES.includes(base)) return { group: `own ${OFFICIAL_URL}`, base }
  return null
}
let tokenStorage = null
try {
  tokenStorage = typeof localStorage === 'undefined' ? null : localStorage
} catch {}
const proxyTokens = createProxyTokens({ groupOf: proxyTokenGroup, storage: tokenStorage })
const noteProxyToken = (base, data, from) => proxyTokens.note(base, data, from)
// no redirects may be followed with a token in the address
export { tokenInit }
export const withProxyToken = (url) => proxyTokens.add(url)
export const proxyLink = (base, target, isVod = false) => proxyTokens.link(base, target, isVod)
export const proxyTokenReady = (base) => proxyTokens.ready(base)
export const proxyTokenRefused = (url) => proxyTokens.refused(url)

// a Worker over quota sends no cors headers, so it looks like a network failure
const DOWN_KEY = 'tu_worker_down'
const DOWN_MS = 30 * 60_000
const RELAY_DOWN_MS = 2 * 60_000
// in memory too, since private browsing may refuse storage
const downMem = {}
function downStored() {
  try {
    return JSON.parse(localStorage.getItem(DOWN_KEY) || '{}') || {}
  } catch {
    return {}
  }
}
let blocked = false
const isDown = (base) =>
  (blocked && Boolean(base) && (base === RELAY_BASE || isSofia(base))) || Math.max(downStored()[base] || 0, downMem[base] || 0) > Date.now()

// the Worker counts refused requests too, so automatic sends must pause here
const QUOTA_PAUSE_KEY = 'tu_quota_pause'
let quotaPauseMem = 0
export function noteQuotaHint(res) {
  if (res?.headers?.get?.('X-TU-Quota') !== 'reserve') return
  const s = Number(res.headers.get('Retry-After'))
  const until = Date.now() + Math.min(s > 0 ? s : 3600, 86400) * 1000
  quotaPauseMem = Math.max(quotaPauseMem, until)
  try {
    localStorage.setItem(QUOTA_PAUSE_KEY, String(quotaPauseMem))
  } catch {}
}
export function quotaPaused() {
  let stored = 0
  try {
    stored = Number(localStorage.getItem(QUOTA_PAUSE_KEY)) || 0
  } catch {}
  return Math.max(stored, quotaPauseMem) > Date.now()
}

export const hasOtherWorker = (base) => LOOKUP_BASES.length > 1 && isWorker(base)

export function markWorkerDown(base) {
  const relay = Boolean(base) && (base === RELAY_BASE || isSofia(base))
  if (!relay && !hasOtherWorker(base)) return false
  const until = Date.now() + (relay ? RELAY_DOWN_MS : DOWN_MS)
  downMem[base] = until
  const m = downStored()
  m[base] = until
  try {
    localStorage.setItem(DOWN_KEY, JSON.stringify(m))
  } catch {}
  if (base === RELAY_BASE) watchRelayBack()
  return true
}

function clearWorkerDown(base) {
  delete downMem[base]
  const m = downStored()
  if (!(base in m)) return
  delete m[base]
  try {
    localStorage.setItem(DOWN_KEY, JSON.stringify(m))
  } catch {}
}

let relayWatch = null
function watchRelayBack() {
  if (!RELAY_BASE || relayWatch) return
  let tries = 0
  const tick = async () => {
    if (++tries > 60) {
      relayWatch = null
      return
    }
    if (navigator.onLine === false || !(await answers(`${RELAY_BASE}/health`))) {
      relayWatch = setTimeout(tick, 30_000)
      return
    }
    relayWatch = null
    clearWorkerDown(RELAY_BASE)
    if (blocked) {
      blocked = false
      clearWorkerDown(SOFIA_BASE)
    }
    console.info('[Unblock] Relais vidéo revenu')
    window.dispatchEvent(new Event('tu-relay-back'))
  }
  relayWatch = setTimeout(tick, 30_000)
}

export function proxyBaseOf(url) {
  const o = originOf(url)
  return o && (o === RELAY_BASE || isWorker(o)) ? o : null
}

function moveLinks(links, from, to) {
  const out = {}
  for (const [q, link] of Object.entries(links ?? {})) {
    let moved = link
    try {
      const u = new URL(link)
      if (from(u.origin) && u.pathname === '/api/proxy') moved = proxyTokens.add(`${to}${u.pathname}${u.search}`)
    } catch {}
    out[q] = moved
  }
  return out
}
const firstWorker = () => LOOKUP_BASES.find((b) => !isDown(b)) ?? LOOKUP_BASES[0]
const firstOwnWorker = () => OWN_BASES.find((b) => !isDown(b)) ?? OWN_BASES[0]
const sofiaUp = () => (SOFIA_BASE && !isDown(SOFIA_BASE) ? SOFIA_BASE : null)

const viaRelay = (data) => {
  if (!RELAY_BASE || !data?.links) return data
  const to = isDown(RELAY_BASE) ? sofiaUp() : RELAY_BASE
  return to ? { ...data, links: moveLinks(data.links, isWorker, to) } : data
}

export const relayFallback = () => sofiaUp() ?? firstWorker()
export const withoutRelay = (links, { own = false } = {}) =>
  moveLinks(links, (o) => o === RELAY_BASE, own ? (sofiaUp() ?? firstOwnWorker()) : relayFallback())

export const playbackBase = () => (RELAY_BASE && !isDown(RELAY_BASE) ? RELAY_BASE : relayFallback())

// an account's stream carries its token, so it stays on our own servers
export const accountBase = () => (RELAY_BASE && !isDown(RELAY_BASE) ? RELAY_BASE : (sofiaUp() ?? firstOwnWorker()))

export const backToRelay = (links, { keepSofia = false } = {}) => {
  if (!RELAY_BASE) return links
  return moveLinks(links, (o) => isWorker(o) || (!keepSofia && isSofia(o)), RELAY_BASE)
}

export function linksAvoiding(links, base, { own = false } = {}) {
  const others = (own ? OWN_BASES : LOOKUP_BASES).filter((b) => b !== base)
  const to = others.find((b) => !isDown(b)) ?? others[0]
  return to ? moveLinks(links, (o) => o === base, to) : null
}

try {
  localStorage.removeItem('tu_relay_slow')
} catch {}

export const withoutSofia = (links, { own = false } = {}) =>
  SOFIA_BASE ? moveLinks(links, isSofia, own ? firstOwnWorker() : firstWorker()) : links

export const linkMoved = (url, from, to) => moveLinks({ u: url }, (o) => o === from, to).u

export function vpsRelayOf(url) {
  const o = originOf(url)
  return o && (o === RELAY_BASE || isSofia(o)) ? o : null
}

async function reach(url) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 8000)
  try {
    return (await fetch(url, { cache: 'no-store', signal: ctrl.signal })).ok ? 'ok' : 'http'
  } catch (e) {
    return e?.name === 'AbortError' ? 'timeout' : 'neterr'
  } finally {
    clearTimeout(timer)
  }
}
const answers = async (url) => (await reach(url)) === 'ok'

// filter lists block dynamic dns names: if only a Worker answers, relays are blocked
export const relaysBlocked = () => blocked
export const relayHosts = () => [RELAY_BASE, SOFIA_BASE].filter(Boolean).map((b) => new URL(b).hostname)

async function checkRelay(again = true) {
  if (!RELAY_BASE || isDown(RELAY_BASE)) return
  const main = await reach(`${RELAY_BASE}/health`)
  if (main === 'ok') return
  const worker = LOOKUP_BASES.find((b) => !isDown(b)) ?? LOOKUP_BASES[0]
  if (navigator.onLine !== false && (await answers(`${worker}/`))) {
    markWorkerDown(RELAY_BASE)
    if (main === 'neterr' && SOFIA_BASE && (await reach(`${SOFIA_BASE}/health`)) === 'neterr') {
      markWorkerDown(SOFIA_BASE)
      blocked = true
      console.info('[Unblock] Relais bloqués sur cet appareil (bloqueur ou filtre DNS) : lecture par les Workers.')
      window.dispatchEvent(new Event('tu-relays-blocked'))
    }
  } else if (again) setTimeout(() => checkRelay(false), 120_000)
}
checkRelay()

// a Worker is down only on network failure, 429 or non-json 5xx: its json errors are answers
export async function workerJson(path, { timeout = 0, avoid = null, own = false } = {}) {
  const all = own ? OWN_BASES : LOOKUP_BASES
  const bases = all.filter((b) => !isDown(b) && b !== avoid)
  const failed = []
  for (const base of [...bases, ...all.filter((b) => !bases.includes(b))]) {
    const ctrl = timeout ? new AbortController() : null
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeout) : null
    let res
    try {
      res = await fetch(base + path, ctrl ? { signal: ctrl.signal } : undefined)
    } catch (e) {
      if (e?.name === 'AbortError') throw e
      failed.push(base)
      continue
    } finally {
      clearTimeout(timer)
    }
    if (res.status === 429 || (res.status >= 500 && !/json/i.test(res.headers.get('content-type') || ''))) {
      failed.push(base)
      continue
    }
    for (const b of failed) markWorkerDown(b)
    if (avoid && base !== avoid) markWorkerDown(avoid)
    if (!res.ok) {
      if (res.status !== 404) logError('worker', `${path.split('?')[0]} → HTTP ${res.status}`)
      const err = new Error(`HTTP ${res.status}`)
      err.status = res.status
      err.code = await res.json().then(
        (j) => (typeof j?.code === 'string' ? j.code : null),
        () => null,
      )
      throw err
    }
    const data = await res.json()
    noteProxyToken(base, data, res.url)
    return data
  }
  logError('worker', `${path.split('?')[0]} : aucun Worker joignable (${failed.length} essayés)`)
  throw new Error('Worker injoignable')
}
export const HELIX_CLIENT_ID = CFG.twitchClientId || 'uyvqdqrz614y5wx5l4kev6c4ln7u9a'
export const GQL_CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko'
// from page 2 of a list, Twitch wants an integrity token with the web client id, not this one
const GQL_NEXT_CLIENT_ID = 'kd1unb4b3q4t58fwlpcbzcbnm76a8fp'
// each address must be declared as is in the Twitch app's redirect urls
export const REDIRECT_URI =
  CFG.redirectUri ||
  (typeof location !== 'undefined' && /^https?:$/.test(location.protocol) ? `${location.origin}/` : 'https://unblock.emilioaguirre.dev/')
export const SCOPES = ['user:read:follows', 'chat:read', 'chat:edit']
export const MOD_SCOPES = ['moderator:read:chatters', 'moderator:manage:banned_users', 'moderator:manage:chat_messages']
export const MOD_TOOLS_KEY = 'tu_mod_tools'
export const hasModScopes = (scopes) => MOD_SCOPES.every((s) => scopes?.includes(s))

const LOGIN_RE = /^[a-z0-9_]{1,25}$/

export function cleanLogin(raw) {
  const login = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/^@/, '')
  return LOGIN_RE.test(login) ? login : null
}

const where = (url) => {
  try {
    const u = new URL(url)
    return u.host + u.pathname
  } catch {
    return '?'
  }
}

async function json(url, init) {
  let res
  try {
    res = await fetch(url, init)
  } catch (e) {
    if (e?.name !== 'AbortError') logError('réseau', `${where(url)} : ${e?.message || e}`)
    throw e
  }
  if (!res.ok) {
    logError('réseau', `${where(url)} → HTTP ${res.status}`)
    const err = new Error(`HTTP ${res.status}`)
    err.status = res.status
    throw err
  }
  return res.json()
}

export async function gql(query, variables = {}) {
  const data = await gqlRaw(query, variables)
  return data?.data ?? null
}

// Twitch reports errors with http 200, in `errors`, with null fields in `data`
export async function gqlRaw(query, variables = {}) {
  return json('https://gql.twitch.tv/gql', {
    method: 'POST',
    headers: { 'Client-ID': GQL_CLIENT_ID, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  })
}

export async function activePrediction(login) {
  const res = await json('https://gql.twitch.tv/gql', {
    method: 'POST',
    headers: { 'Client-ID': GQL_CLIENT_ID, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      operationName: 'ChannelPointsPredictionContext',
      variables: { count: 1, channelLogin: String(login).toLowerCase() },
      extensions: { persistedQuery: { version: 1, sha256Hash: 'beb846598256b75bd7c1fe54a80431335996153e358ca9c7837ce7bb83d7d383' } },
    }),
  }).catch(() => null)
  const chan = res?.data?.community?.channel
  const open = chan?.activePredictionEvents?.[0]
  const ev = open ?? chan?.lockedPredictionEvents?.[0]
  if (!ev?.id) return null
  return {
    id: ev.id,
    title: ev.title ?? '',
    status: ev.status ?? (open ? 'ACTIVE' : 'LOCKED'),
    created_at: ev.createdAt,
    prediction_window_seconds: ev.predictionWindowSeconds,
    winning_outcome_id: ev.winningOutcome?.id ?? null,
    outcomes: (ev.outcomes ?? []).map((o) => ({
      id: o.id,
      title: o.title,
      color: o.color,
      total_points: o.totalPoints,
      total_users: o.totalUsers,
    })),
  }
}

async function gqlNext(query, variables = {}) {
  let res
  try {
    res = await json('https://gql.twitch.tv/gql', {
      method: 'POST',
      headers: { 'Client-ID': GQL_NEXT_CLIENT_ID, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables }),
    })
  } catch (e) {
    if (e?.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429) return { data: null, refused: true }
    throw e
  }
  const refused = (res?.errors ?? []).some(
    (e) => e?.extensions?.code === 'IntegrityCheckFailed' || /failed integrity check/i.test(e?.message ?? ''),
  )
  return { data: res?.data ?? null, refused }
}

// clip cursors are null on the last page, and a null `after` would return page 1 again
const nextCursor = (conn) => (conn?.pageInfo?.hasNextPage && conn.edges?.at(-1)?.cursor) || null

export async function getChannelInfo(login) {
  const data = await gql(
    `query($l: String!) {
    user(login: $l) {
      id login displayName profileImageURL(width: 150) lastBroadcast { startedAt } roles { isPartner isAffiliate }
      stream { id title viewersCount createdAt game { id displayName name slug } previewImageURL(width: 640, height: 360) freeformTags { name } archiveVideo { id } }
      broadcastSettings { title game { id displayName } }
    }
  }`,
    { l: login },
  )
  return data?.user ?? null
}

export async function getStreamFormat(login) {
  const data = await gql(`query($l: String!) { user(login: $l) { stream { width height averageFPS codec } } }`, { l: login })
  const s = data?.user?.stream
  return s
    ? {
        width: Number(s.width) || 0,
        height: Number(s.height) || 0,
        fps: Number(s.averageFPS) || 0,
        codec: typeof s.codec === 'string' ? s.codec : '',
      }
    : null
}

export async function searchChannels(query) {
  const data = await gql(
    `query($q: String!) {
    searchUsers(userQuery: $q, first: 6) {
      edges { node { login displayName profileImageURL(width: 70) stream { viewersCount } } }
    }
  }`,
    { q: query },
  )
  return (data?.searchUsers?.edges ?? []).map((e) => e.node).filter(Boolean)
}

function streamFromGQL(n) {
  return {
    login: n?.broadcaster?.login ?? '',
    name: n?.broadcaster?.displayName ?? n?.broadcaster?.login ?? '',
    avatar: n?.broadcaster?.profileImageURL ?? '',
    title: n?.title ?? '',
    game: n?.game?.displayName ?? '',
    gameId: n?.game?.id ?? '',
    viewers: n?.viewersCount ?? 0,
    thumb: n?.previewImageURL ?? '',
    startedAt: n?.createdAt ?? null,
    tags: (n?.freeformTags ?? []).map((x) => x?.name).filter(Boolean),
  }
}

export async function getChannelsByLogins(logins) {
  const out = []
  const asked = []
  for (let i = 0; i < logins.length; i += 100) {
    asked.push(
      gql(
        `query($l: [String!]) { users(logins: $l) { login displayName profileImageURL(width: 70)
      lastBroadcast { startedAt }
      videos(first: 1, type: ARCHIVE, sort: TIME) { edges { node { publishedAt lengthSeconds } } }
      stream { title viewersCount createdAt previewImageURL(width: 440, height: 248) game { id displayName } freeformTags { name } } } }`,
        { l: logins.slice(i, i + 100) },
      ),
    )
  }
  for (const data of await Promise.all(asked)) {
    for (const u of data?.users ?? []) {
      if (!u?.login) continue
      const v = u.videos?.edges?.[0]?.node
      const vodEnd = v ? Date.parse(v.publishedAt) + (v.lengthSeconds || 0) * 1000 : NaN
      const started = Date.parse(u.lastBroadcast?.startedAt)
      const best = Math.max(Number.isFinite(vodEnd) ? vodEnd : 0, Number.isFinite(started) ? started : 0)
      out.push({
        login: u.login,
        name: u.displayName || u.login,
        avatar: u.profileImageURL || '',
        lastEnd: best ? new Date(best).toISOString() : null,
        stream: u.stream ? streamFromGQL({ ...u.stream, broadcaster: u }) : null,
      })
    }
  }
  return out
}

export async function getFollowedLogins(userId) {
  const logins = []
  let after = ''
  do {
    const data = await helix(
      `channels/followed?user_id=${encodeURIComponent(userId)}&first=100${after ? `&after=${encodeURIComponent(after)}` : ''}`,
    )
    for (const f of data?.data ?? []) if (f.broadcaster_login) logins.push(f.broadcaster_login.toLowerCase())
    after = data?.pagination?.cursor ?? ''
  } while (after && logins.length < 1000)
  return logins
}

const CAT_FIELDS = 'id name displayName slug boxArtURL(width: 285, height: 380) viewersCount'
const catFrom = (n) => ({
  id: n.id,
  name: n.displayName || n.name,
  slug: n.slug || '',
  box: n.boxArtURL || '',
  viewers: n.viewersCount ?? null,
})

export async function getCategoryBySlug(slug) {
  const data = await gql(`query($s: String!) { game(slug: $s) { ${CAT_FIELDS} } }`, { s: slug })
  return data?.game ? catFrom(data.game) : null
}

function servePage(c, step) {
  const items = c.rest.slice(0, step)
  const rest = c.rest.slice(step)
  const canGql = Boolean(c.next && !c.blocked)
  const helixOk = c.broadcasterId !== null
  const later = c.more && (canGql || (Boolean(store.token) && helixOk))
  return {
    items,
    cursor: rest.length || later ? { ...c, rest } : null,
    locked: !rest.length && c.more && !canGql && !store.token && helixOk,
  }
}

async function gqlMore(c, fetchNext, keyOf, step, helixFrom = null) {
  let next = c.next
  let refused = false
  const fresh = []
  try {
    for (let i = 0; i < 3 && fresh.length < step && next; i++) {
      const r = await fetchNext(next)
      if (r.refused) {
        refused = true
        break
      }
      next = r.next
      for (const x of r.items) {
        const k = keyOf(x)
        if (k && !c.seen.has(k)) {
          c.seen.add(k)
          fresh.push(x)
        }
      }
    }
  } catch {}
  if (refused) {
    const blocked = { ...c, rest: fresh, next: null, blocked: true }
    return !fresh.length && store.token && helixFrom ? helixFrom(blocked) : servePage(blocked, step)
  }
  return servePage({ ...c, rest: fresh, next, more: Boolean(next) }, step)
}

async function helixMore(c, path, convert, keyOf, step) {
  let after = c.after
  const fresh = []
  try {
    for (let i = 0; i < 3 && fresh.length < step; i++) {
      const data = await helix(`${path}${path.includes('?') ? '&' : '?'}first=100${after ? `&after=${encodeURIComponent(after)}` : ''}`)
      after = data?.pagination?.cursor ?? null
      for (const x of (data?.data ?? []).map(convert)) {
        const k = keyOf(x)
        if (k && !c.seen.has(k)) {
          c.seen.add(k)
          fresh.push(x)
        }
      }
      if (!after) break
    }
  } catch {
    after = null
  }
  return servePage({ ...c, rest: fresh, more: Boolean(after), after }, step)
}

const catFromHelix = (g) => ({
  id: g.id,
  name: g.name,
  box: String(g.box_art_url ?? '')
    .replace('{width}', '285')
    .replace('{height}', '380'),
  viewers: null,
})

const TOP_CATS_Q = `query($after: Cursor) { games(first: 100, after: $after) { edges { cursor node { ${CAT_FIELDS} } } pageInfo { hasNextPage } } }`
const topCatsFrom = (data) => ({
  items: (data?.games?.edges ?? []).filter((e) => e?.node).map((e) => catFrom(e.node)),
  next: nextCursor(data?.games),
})

export async function getTopCategories(cursor = null) {
  const helixFrom = (c) => helixMore(c, 'games/top', catFromHelix, (x) => x.id, 40)
  let page
  if (cursor?.rest?.length) page = servePage(cursor, 40)
  else if (cursor?.next && !cursor.blocked) {
    page = await gqlMore(
      cursor,
      async (after) => {
        const r = await gqlNext(TOP_CATS_Q, { after })
        return { ...topCatsFrom(r.data), refused: r.refused }
      },
      (x) => x.id,
      40,
      helixFrom,
    )
  } else if (cursor) page = await helixFrom(cursor)
  else {
    const data = await gql(TOP_CATS_Q, { after: null })
    const { items, next } = topCatsFrom(data)
    page = servePage(
      { rest: items, seen: new Set(items.map((x) => x.id)), more: Boolean(data?.games?.pageInfo?.hasNextPage), next, after: null },
      40,
    )
  }
  const missing = page.items.filter((x) => x.viewers == null).map((x) => x.id)
  if (missing.length) {
    const byId = Object.fromEntries((await getCategoriesByIds(missing).catch(() => [])).map((x) => [x.id, x]))
    page.items = page.items.map((x) => byId[x.id] ?? x)
  }
  return page
}

export async function searchCategories(q) {
  const data = await gql(`query($q: String!) { searchCategories(query: $q, first: 30) { edges { node { ${CAT_FIELDS} } } } }`, { q })
  return (data?.searchCategories?.edges ?? []).map((e) => catFrom(e.node))
}

// Twitch refuses more than 15 root aliases per request
export async function getCategoriesByIds(ids) {
  ids = ids.slice(0, 60)
  if (!ids.length) return []
  const chunks = []
  for (let i = 0; i < ids.length; i += 15) chunks.push(ids.slice(i, i + 15))
  const parts = await Promise.allSettled(
    chunks.map(async (part) => {
      const vars = Object.fromEntries(part.map((id, i) => [`i${i}`, String(id)]))
      const q = `query(${part.map((_, i) => `$i${i}: ID`).join(', ')}) { ${part.map((_, i) => `g${i}: game(id: $i${i}) { ${CAT_FIELDS} }`).join(' ')} }`
      const data = await gql(q, vars)
      return part
        .map((_, i) => data?.[`g${i}`])
        .filter(Boolean)
        .map(catFrom)
    }),
  )
  if (parts.every((p) => p.status === 'rejected')) throw parts[0].reason
  return parts.flatMap((p) => (p.status === 'fulfilled' ? p.value : []))
}

export async function getUserFollowedCategories(login) {
  const l = String(login || '').toLowerCase()
  if (!/^[a-z0-9_]{1,25}$/.test(l)) return []
  const data = await gql(`query($l: String!) { user(login: $l) { followedGames(first: 100, type: ALL) { nodes { ${CAT_FIELDS} } } } }`, {
    l,
  })
  return (data?.user?.followedGames?.nodes ?? []).filter((n) => n?.id).map(catFrom)
}

export async function getCategoryStreams(id, cursor = null, language = null, tags = []) {
  const tagList = (tags ?? []).filter(Boolean)
  const helixLang = language ? `&language=${encodeURIComponent(language.toLowerCase().replace('_', '-'))}` : ''
  const hasTags = (s) => tagList.every((x) => (s.tags ?? []).some((y) => String(y).toLowerCase() === x.toLowerCase()))
  const helixFrom = (c) =>
    helixMore(c, `streams?game_id=${encodeURIComponent(id)}${helixLang}`, streamFromHelix, (s) => (hasTags(s) ? s.login : null), 30)
  const q = `query($id: ID!, $langs: [Language!], $tags: [String!], $after: Cursor) { game(id: $id) { streams(first: 100, after: $after, options: { broadcasterLanguages: $langs, freeformTags: $tags }) {
      edges { cursor node { title viewersCount createdAt previewImageURL(width: 440, height: 248) game { id displayName } freeformTags { name }
        broadcaster { login displayName profileImageURL(width: 50) } } } pageInfo { hasNextPage } } } }`
  const vars = (after) => ({
    id,
    langs: language ? [language.toUpperCase().replace('-', '_')] : null,
    tags: tagList.length ? tagList : null,
    after,
  })
  const from = (data) => ({
    items: (data?.game?.streams?.edges ?? []).map((e) => streamFromGQL(e?.node)).filter((s) => s.login),
    next: nextCursor(data?.game?.streams),
  })
  let page
  if (cursor?.rest?.length) page = servePage(cursor, 30)
  else if (cursor?.next && !cursor.blocked) {
    page = await gqlMore(
      cursor,
      async (after) => {
        const r = await gqlNext(q, vars(after))
        return { ...from(r.data), refused: r.refused }
      },
      (s) => s.login,
      30,
      helixFrom,
    )
  } else if (cursor) page = await helixFrom(cursor)
  else {
    const data = await gql(q, vars(null))
    const { items, next } = from(data)
    page = servePage(
      {
        rest: items,
        seen: new Set(items.map((s) => s.login)),
        more: Boolean(data?.game?.streams?.pageInfo?.hasNextPage),
        next,
        after: null,
      },
      30,
    )
  }
  const missing = page.items.filter((s) => !s.avatar).map((s) => s.login)
  if (missing.length) {
    const avatars = await getAvatars(missing)
    for (const s of page.items) if (!s.avatar) s.avatar = avatars[s.login] ?? ''
  }
  return page
}

export async function getLiveByLogins(logins) {
  const out = []
  for (let i = 0; i < logins.length; i += 100) {
    const data = await gql(
      `query($l: [String!]) { users(logins: $l) { login displayName profileImageURL(width: 50)
      stream { title viewersCount createdAt previewImageURL(width: 440, height: 248) game { id displayName } freeformTags { name } } } }`,
      { l: logins.slice(i, i + 100) },
    )
    for (const u of data?.users ?? []) {
      if (u?.stream) out.push(streamFromGQL({ ...u.stream, broadcaster: u }))
    }
  }
  return out.sort((a, b) => b.viewers - a.viewers)
}

export function streamFromHelix(s) {
  return {
    login: s.user_login,
    name: s.user_name || s.user_login,
    avatar: '',
    title: s.title ?? '',
    game: s.game_name ?? '',
    gameId: s.game_id ?? '',
    viewers: s.viewer_count ?? 0,
    thumb: String(s.thumbnail_url ?? '')
      .replace('{width}', '440')
      .replace('{height}', '248'),
    startedAt: s.started_at ?? null,
    tags: Array.isArray(s.tags) ? s.tags : [],
  }
}

const TOP_STREAMS_Q = `query($n: Int!, $langs: [Language!], $tags: [String!], $sort: StreamSort, $after: Cursor) {
    streams(first: $n, after: $after, options: { broadcasterLanguages: $langs, freeformTags: $tags, sort: $sort }) {
      edges { cursor node {
        title viewersCount createdAt previewImageURL(width: 440, height: 248) freeformTags { name }
        broadcaster { login displayName profileImageURL(width: 50) }
        game { id displayName }
      } }
      pageInfo { hasNextPage }
    }
  }`
const topStreamsFrom = (data) => ({
  items: (data?.streams?.edges ?? []).map((e) => streamFromGQL(e?.node)).filter((s) => s.login),
  next: nextCursor(data?.streams),
})

export async function getTopStreamsAfter(language, after, tags = [], sort = 'VIEWER_COUNT') {
  const r = await gqlNext(TOP_STREAMS_Q, {
    n: 30,
    langs: language ? [language.toUpperCase()] : null,
    tags: tags?.length ? tags : null,
    sort,
    after,
  })
  return { ...topStreamsFrom(r.data), refused: r.refused }
}

export async function getTopStreams(language, cursor = null, tags = [], sort = 'VIEWER_COUNT') {
  const tagList = (tags ?? []).filter(Boolean)
  const helixLang = language ? `?language=${encodeURIComponent(language.toLowerCase().replace('_', '-'))}` : ''
  const hasTags = (s) => tagList.every((x) => (s.tags ?? []).some((y) => String(y).toLowerCase() === x.toLowerCase()))
  const helixFrom = (c) =>
    sort === 'VIEWER_COUNT'
      ? helixMore(c, `streams${helixLang}`, streamFromHelix, (s) => (hasTags(s) ? s.login : null), 30)
      : servePage({ ...c, more: false }, 30)
  let page
  if (cursor?.rest?.length) page = servePage(cursor, 30)
  else if (cursor?.next && !cursor.blocked)
    page = await gqlMore(
      cursor,
      (after) => getTopStreamsAfter(language, after, tagList, sort),
      (s) => s.login,
      30,
      helixFrom,
    )
  else if (cursor) page = await helixFrom(cursor)
  else {
    const data = await gql(TOP_STREAMS_Q, {
      n: 24,
      langs: language ? [language.toUpperCase()] : null,
      tags: tagList.length ? tagList : null,
      sort,
      after: null,
    })
    const { items, next } = topStreamsFrom(data)
    page = servePage(
      { rest: items, seen: new Set(items.map((s) => s.login)), more: Boolean(data?.streams?.pageInfo?.hasNextPage), next, after: null },
      24,
    )
  }
  const missing = page.items.filter((s) => !s.avatar).map((s) => s.login)
  if (missing.length) {
    const avatars = await getAvatars(missing)
    for (const s of page.items) if (!s.avatar) s.avatar = avatars[s.login] ?? ''
  }
  return page
}

export async function getAvatars(logins) {
  if (!logins.length) return {}
  try {
    const data = await gql('query($l: [String!]) { users(logins: $l) { login profileImageURL(width: 50) } }', { l: logins.slice(0, 100) })
    const out = {}
    for (const u of data?.users ?? []) if (u?.login) out[u.login] = u.profileImageURL
    return out
  } catch {
    return {}
  }
}

const vodMetaPending = new Map()

export function getVodMeta(id) {
  const key = String(id)
  let pending = vodMetaPending.get(key)
  if (!pending) {
    pending = readVodMeta(key).finally(() => vodMetaPending.delete(key))
    vodMetaPending.set(key, pending)
  }
  return pending
}

async function readVodMeta(id) {
  const data = await gql(
    `query($id: ID!) {
    video(id: $id) {
      id title lengthSeconds createdAt
      previewThumbnailURL(width: 320, height: 180)
      owner { id login displayName profileImageURL(width: 70) }
      game { id displayName }
    }
  }`,
    { id },
  )
  return data?.video ?? null
}

const LIVE_TIMEOUT = 45_000
export async function getLive(login, { avoid = null } = {}) {
  let order = liveSourceOrder().filter((id) => !isProxySource(id))
  let bgGeo = false
  while (isRelaySource(order[0])) {
    const got = isDown(relayOf(order[0])) ? null : await relayLive(order[0], login)
    if (got?.links) return got
    bgGeo ||= got?.geo === true
    order = order.length > 1 ? order.slice(1) : ['twitch']
  }
  const custom = order
    .filter(isCustomSource)
    .map((id) => `&${id}=${encodeURIComponent(customSourceFor(id))}`)
    .join('')
  try {
    return viaRelay(
      await workerJson(`/api/get-live?name=${encodeURIComponent(login)}&proxy=true&source=${order[0]}&order=${order.join(',')}${custom}`, {
        avoid,
        timeout: LIVE_TIMEOUT,
        own: Boolean(custom),
      }),
    )
  } catch (e) {
    if (bgGeo && e?.status === 404 && !e.code) e.code = 'geo_blocked'
    throw e
  }
}

export async function openLive(login, options) {
  const first = await getLive(login, options)
  if (store.prefs.adBackup === false || !Object.keys(first?.links ?? {}).length) return first
  return cleanStart(first, {
    fetchAlternate: (tried) => alternateLive(login, first.source, tried),
    playlist: (url, ms) => fetchPlaylist(withProxyToken(url), ms),
  })
}

export async function liveCountryRules(login) {
  try {
    const data = await gql(
      'query($login: String!) { streamPlaybackAccessToken(channelName: $login, params: {platform: "web", playerBackend: "mediaplayer", playerType: "embed"}) { value } }',
      { login },
    )
    const v = JSON.parse(data?.streamPlaybackAccessToken?.value || '{}')
    return Boolean(v.geoblock_reason) || v.ci_gb === true
  } catch {
    return false
  }
}

// no AbortSignal.timeout here: 2023 LG TVs lack it
async function relayLive(id, login) {
  const relay = relayOf(id)
  if (!relay) return null
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 8000)
  try {
    const r = await fetch(`${relay}/api/get-live?name=${encodeURIComponent(login)}`, { cache: 'no-store', signal: ctrl.signal })
    if (!r.ok) {
      const j = r.status === 404 ? await r.json().catch(() => null) : null
      return j?.code === 'geo_blocked' ? { geo: true } : null
    }
    const data = await r.json()
    noteProxyToken(relay, data, r.url)
    return data?.links && typeof data.links === 'object' && Object.keys(data.links).length ? { ...data, source: id } : null
  } catch {
    refreshSources({ force: true })
    return null
  } finally {
    clearTimeout(timer)
  }
}

// the other relays first: Twitch goes through the Worker, which has a daily limit
export async function alternateLive(login, current, tried = []) {
  const skip = [current, ...tried]
  for (const id of liveSourceOrder().filter((x) => isRelaySource(x) && !isDown(relayOf(x)) && !skip.includes(x))) {
    const got = await relayLive(id, login)
    if (got?.links) return got
  }
  if (skip.includes('twitch')) return null
  try {
    const data = viaRelay(
      await workerJson(`/api/get-live?name=${encodeURIComponent(login)}&proxy=true&source=twitch&order=twitch`, { timeout: 8000 }),
    )
    return data?.links && Object.keys(data.links).length ? { ...data, source: data.source || 'twitch' } : null
  } catch {
    return null
  }
}

// usher goes through the relay: read from a Worker, this stream often opens with an ad
export async function autoplayLive(login) {
  const proxyReady = proxyTokenReady(playbackBase())
  let tok = null
  try {
    const data = await gqlRaw(
      'query($login: String!) { streamPlaybackAccessToken(channelName: $login, params: {platform: "android", playerBackend: "mediaplayer", playerType: "autoplay"}) { value signature } }',
      { login },
    )
    tok = data?.data?.streamPlaybackAccessToken
  } catch {
    return null
  }
  if (!tok?.value || !tok?.signature) return null
  await proxyReady
  const q = new URLSearchParams({
    allow_source: 'true',
    allow_audio_only: 'true',
    allow_spectre: 'true',
    fast_bread: 'true',
    player: 'twitchweb',
    playlist_include_framerate: 'true',
    segment_preference: '4',
    sig: tok.signature,
    token: tok.value,
  })
  const usher = `https://usher.ttvnw.net/api/channel/hls/${encodeURIComponent(login)}.m3u8?${q}`
  const auto = viaRelay({ links: { Auto: proxyLink(firstWorker(), usher) } }).links.Auto
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 5000)
  let text = ''
  try {
    const r = await fetch(auto, tokenInit(auto, { cache: 'no-store', signal: ctrl.signal }))
    if (!r.ok) return null
    text = await r.text()
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
  const set = masterLinks(text)
  if (!Object.values(set.variants).some((v) => v.h > 0)) return null
  return { links: { Auto: auto, ...set.links }, variants: set.variants }
}

export function masterLinks(text) {
  const links = {}
  const variants = {}
  let inf = null
  for (const raw of String(text || '').split('\n')) {
    const l = raw.trim()
    if (l.startsWith('#EXT-X-STREAM-INF')) inf = l
    else if (inf && l && !l.startsWith('#')) {
      const attr = (name) => (inf.match(new RegExp(`[:,]${name}="([^"]+)"`)) || [])[1]
      const group = attr('VIDEO') || attr('STABLE-VARIANT-ID') || attr('IVS-NAME') || ''
      const name = group === 'chunked' ? 'Source' : group
      if (name && !links[name]) {
        const num = (re) => Number((inf.match(re) || [])[1]) || 0
        links[name] = l
        variants[name] = {
          h: num(/[:,]RESOLUTION=\d+x(\d+)/),
          fps: Math.round(num(/[:,]FRAME-RATE=([\d.]+)/)),
          bw: num(/[:,]BANDWIDTH=(\d+)/),
        }
      }
      inf = null
    }
  }
  return { links, variants }
}

export function customSourceBase(v) {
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

export const CUSTOM_SOURCE_IDS = ['custom', 'custom2', 'custom3', 'custom4', 'custom5']
export const isCustomSource = (id) => CUSTOM_SOURCE_IDS.includes(id)

export function customSourceFor(id, prefs = store.prefs) {
  const i = CUSTOM_SOURCE_IDS.indexOf(id)
  if (i < 0) return null
  return customSourceBase(i === 0 ? prefs.customSource : Array.isArray(prefs.customSources) ? prefs.customSources[i - 1] : null)
}

export const PROXY_SOURCE_IDS = ['proxy', 'proxy2', 'proxy3', 'proxy4', 'proxy5']
export const isProxySource = (id) => PROXY_SOURCE_IDS.includes(id)
export const proxySlotOf = (id) => (isProxySource(id) ? PROXY_SOURCE_IDS.indexOf(id) + 1 : null)
let extProxies = []
export function setExtProxies(slots) {
  const ids = (Array.isArray(slots) ? slots : []).map((n) => PROXY_SOURCE_IDS[n - 1]).filter(Boolean)
  if (ids.join() === extProxies.join()) return false
  extProxies = ids
  return true
}
export const extProxyIds = () => [...extProxies]

export let LIVE_SOURCES = sourceList.map((s) => s.id)
setSourceNames(sourceList)

const SOURCES_EVERY = 60 * 60_000
let sourcesAsked = 0
export async function refreshSources({ force = false } = {}) {
  const now = Date.now()
  if (quotaPaused() || now - sourcesAsked < 2 * 60_000 || (!force && now - storedSources().at < SOURCES_EVERY)) return
  sourcesAsked = now
  try {
    const res = await fetch(`${API_URL}/api/sources`, { cache: 'no-cache' })
    const list = res.ok ? cleanSources((await res.json())?.sources) : null
    if (!list) return
    storeSources(list)
    if (JSON.stringify(list) === JSON.stringify(sourceList)) return
    sourceList = list
    for (const s of list) if (s.url) seenRelays.add(s.url)
    LIVE_SOURCES = list.map((s) => s.id)
    SOFIA_BASE = backupRelay()
    setSourceNames(list)
    window.dispatchEvent(new Event('tu-sources'))
  } catch {}
}
const RETIRED_SOURCES = new Set(['as', 'pp', 'al', 'al2', 'eu', 'eu2'])
export function liveSourceOrder(prefs = store.prefs) {
  let saved = Array.isArray(prefs.liveSourceOrder)
    ? prefs.liveSourceOrder
    : LIVE_SOURCES.includes(prefs.liveSource)
      ? [prefs.liveSource]
      : []
  if (saved.some((id) => RETIRED_SOURCES.has(id))) saved = saved.filter((id) => isCustomSource(id) || isProxySource(id))
  const customs = CUSTOM_SOURCE_IDS.filter((id) => customSourceFor(id, prefs))
  const proxies = extProxyIds()
  const own = [...proxies, ...customs]
  return completeOrder([...own.filter((id) => !saved.includes(id)), ...saved], LIVE_SOURCES, (id) => own.includes(id))
}
export const sourceOrderToSave = (order) => orderToSave(order, LIVE_SOURCES)

export async function getVodLinks(id, { avoid = null } = {}) {
  const path = `/api/get-m3u8?id=${encodeURIComponent(id)}&proxy=true`
  let data
  try {
    data = viaRelay(await workerJson(path, { avoid }))
  } catch (e) {
    if (e?.status || e?.name === 'AbortError') throw e
    data = await vpsVodLinks(path, avoid)
    if (!data) throw e
  }
  return withoutUndecodableSource(data)
}

async function withoutUndecodableSource(data) {
  const fam = videoFamily(data?.variants?.Source?.codecs)
  const url = data?.links?.Source
  if (!url || (fam !== 'h265' && fam !== 'av1')) return data
  if ((await browserCodecs()).includes(fam)) return data
  const links = Object.fromEntries(Object.entries(data.links).filter(([, u]) => u !== url))
  if (!Object.keys(links).length) return data
  console.info(
    `[Unblock] Original de la VOD en ${fam === 'av1' ? 'AV1' : 'HEVC'}, non décodé en matériel par ce navigateur : qualité retirée.`,
  )
  const { Source: _dropped, ...variants } = data.variants
  return { ...data, links, variants }
}

async function vpsVodLinks(path, avoid = null) {
  const order = [RELAY_BASE, SOFIA_BASE]
  for (const base of order.filter((b, i, all) => b && b !== avoid && !isDown(b) && all.indexOf(b) === i)) {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 15_000)
    try {
      const res = await fetch(base + path, { cache: 'no-store', signal: ctrl.signal })
      // a bare 404 comes from a relay without this route
      if (res.status === 404 && /json/i.test(res.headers.get('content-type') || '')) {
        const err = new Error('HTTP 404')
        err.status = 404
        throw err
      }
      if (!res.ok) continue
      const data = await res.json()
      noteProxyToken(base, data, res.url)
      if (!data?.links || !Object.keys(data.links).length) continue
      console.info(`[Unblock] Workers injoignables : liens de la VOD par le relais ${base === SOFIA_BASE ? 'de Sofia' : 'principal'}`)
      return data
    } catch (e) {
      if (e?.status) throw e
    } finally {
      clearTimeout(timer)
    }
  }
  return null
}

// browsers can't play this address: Twitch's vod cdn sends no cors headers
export function directUrl(link) {
  try {
    const u = new URL(link)
    if ((proxyBaseOf(link) || vpsRelayOf(link)) && u.pathname === '/api/proxy') return u.searchParams.get('url') || link
  } catch {}
  return link
}

// the Worker leaves URI attributes of playlist tags relative, like the fmp4 init segment
export function fixProxiedUrl(url, playlistUrl) {
  try {
    const u = new URL(url)
    const base = proxyBaseOf(playlistUrl) ?? API_URL
    // these hosts answer 403 to the browser's Origin header
    if (/(^|\.)playlist\.ttvnw\.net$|(^|\.)luminous\.dev$/.test(u.hostname)) {
      const via = proxyBaseOf(playlistUrl) ?? (RELAY_BASE && !isDown(RELAY_BASE) ? RELAY_BASE : base)
      return proxyLink(via, url)
    }
    if (u.origin !== base || u.pathname === '/api/proxy') return url
    const source = new URL(playlistUrl).searchParams.get('url')
    if (!source) return url
    const name = u.pathname.replace(/^\/api\//, '').replace(/^\//, '')
    const target = new URL(name + u.search, source).href
    return proxyLink(base, target, true)
  } catch {
    return url
  }
}

async function pushPost(path, body) {
  const res = await fetch(`${API_URL}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    cache: 'no-store',
  })
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}`)
    err.status = res.status
    throw err
  }
  return res.json()
}

export async function pushKey() {
  const res = await fetch(`${API_URL}/api/push/key`, { cache: 'no-store' })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return (await res.json()).key
}
export const pushSubscribe = (subscription, channels, lang, replaces = '') =>
  pushPost('/api/push/subscribe', { subscription, channels, lang, ...(replaces ? { replaces } : {}) })
export const pushUnsubscribe = (subscription) => pushPost('/api/push/unsubscribe', { subscription })
export const pushTest = (subscription, lang) => pushPost('/api/push/test', { subscription, lang })

export async function sendFeedback(body) {
  return feedbackPost('/api/feedback', body, body?.nameSource === 'twitch' ? authHeader() : {})
}

export async function feedbackMine() {
  return feedbackPost('/api/feedback/mine?testStatus=1', {}, authHeader())
}

export async function feedbackThreads(items) {
  return feedbackPost('/api/feedback/thread?testStatus=1', { items })
}

export async function replyFeedback(body) {
  return feedbackPost('/api/feedback/reply?testStatus=1', body)
}

export function feedbackPhotoUrl(id, n, token) {
  return `${API_URL}/api/feedback/photo?id=${encodeURIComponent(id)}&n=${Number(n)}&token=${encodeURIComponent(token)}`
}

async function feedbackPost(path, body, headers = {}) {
  const res = await fetch(`${API_URL}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
    cache: 'no-store',
  })
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}`)
    err.status = res.status
    const data = await res.json().catch(() => null)
    // Cloudflare answers a page of its own once the day's requests run out
    err.isDown = !data
    err.photosDropped = data?.photosDropped || 0
    err.closed = Boolean(data?.closed)
    err.full = Boolean(data?.full)
    throw err
  }
  return res.json()
}

const CHANNEL_VODS_Q = `query($l: String!, $after: Cursor) { user(login: $l) { profileImageURL(width: 70)
  videos(first: 100, type: ARCHIVE, sort: TIME, after: $after) {
    edges { cursor node { id title publishedAt lengthSeconds viewCount previewThumbnailURL(height: 180, width: 320) } }
    pageInfo { hasNextPage }
  } } }`
const vodsFrom = (conn) => ({
  videos: (conn?.edges ?? []).map((e) => e?.node).filter((v) => v?.id),
  after: nextCursor(conn),
  more: Boolean(conn?.pageInfo?.hasNextPage),
})

export async function getChannelVideos(login) {
  let data
  try {
    data = await gql(CHANNEL_VODS_Q, { l: login, after: null })
  } catch {
    const w = await workerJson(`/api/get-channel-videos?name=${encodeURIComponent(login)}`)
    return { ...w, after: null, more: Boolean(w?.pagination?.hasNextPage) }
  }
  const u = data?.user
  if (!u) return null
  const page = vodsFrom(u.videos)
  return { ...page, avatar: u.profileImageURL ?? '', pagination: { hasNextPage: page.more } }
}

export async function getChannelVideosAfter(login, after) {
  const r = await gqlNext(CHANNEL_VODS_Q, { l: login, after })
  const page = vodsFrom(r.data?.user?.videos)
  return { ...page, more: page.more || r.refused, refused: r.refused }
}

export function getRecoverableStreams(channel) {
  return workerJson(`/api/recover-list?channel=${encodeURIComponent(channel)}`)
}
export async function resolveRecovery(login, streamID, epoch) {
  return viaRelay(
    await workerJson(
      `/api/recover-resolve?login=${encodeURIComponent(login)}&streamID=${encodeURIComponent(streamID)}&epoch=${encodeURIComponent(epoch)}`,
    ),
  )
}

const authHeader = () => (store.token ? { Authorization: `Bearer ${store.token}` } : {})

export async function syncPull(userId) {
  try {
    return await json(`${API_URL}/api/sync/get?userId=${encodeURIComponent(userId)}`, {
      headers: authHeader(),
      signal: AbortSignal.timeout?.(8000),
    })
  } catch {
    return null
  }
}

// browsers cap keepalive bodies at 64 KB for all pending requests, counted in bytes
const keepaliveOk = (body) => new TextEncoder().encode(body).length < 30_000

export async function syncPush(userId, data) {
  try {
    const body = JSON.stringify({ userId, data })
    const res = await fetch(`${API_URL}/api/sync/post`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeader() },
      body,
      keepalive: keepaliveOk(body),
    })
    if (!res.ok) return false
    return await res.json().catch(() => ({}))
  } catch {
    return false
  }
}

export async function prefsPull(userId) {
  try {
    return await json(`${API_URL}/api/sync/prefs?userId=${encodeURIComponent(userId)}`, {
      headers: authHeader(),
      signal: AbortSignal.timeout?.(8000),
    })
  } catch {
    return null
  }
}

export async function prefsPush(userId, sections) {
  try {
    const body = JSON.stringify({ userId, sections })
    const res = await fetch(`${API_URL}/api/sync/prefs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeader() },
      body,
      keepalive: keepaliveOk(body),
    })
    return res.ok ? await res.json() : null
  } catch {
    return null
  }
}

function helix(path) {
  return json(`https://api.twitch.tv/helix/${path}`, {
    headers: { Authorization: `Bearer ${store.token}`, 'Client-Id': HELIX_CLIENT_ID },
  })
}

export async function validateToken(token) {
  const offline = { userId: null, login: null, scopes: [], offline: true }
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 8000)
  try {
    const res = await fetch('https://id.twitch.tv/oauth2/validate', {
      headers: { Authorization: `OAuth ${token}` },
      signal: ctrl.signal,
    })
    // a Twitch outage says nothing about the token: don't log out
    if (res.status >= 500 || res.status === 429) return offline
    if (!res.ok) return null
    const v = await res.json()
    return { userId: v.user_id, login: v.login, scopes: v.scopes ?? [] }
  } catch {
    return offline
  } finally {
    clearTimeout(timer)
  }
}

export async function getMe() {
  const data = await helix('users')
  return data?.data?.[0] ?? null
}

async function helixSend(method, path, body) {
  const place = `api.twitch.tv/helix/${path.split('?')[0]}`
  try {
    const res = await fetch(`https://api.twitch.tv/helix/${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${store.token}`,
        'Client-Id': HELIX_CLIENT_ID,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
    const data = res.status === 204 ? null : await res.json().catch(() => null)
    if (!res.ok) logError('réseau', `${place} → HTTP ${res.status}`)
    return { ok: res.ok, status: res.status, message: String(data?.message ?? ''), data }
  } catch (e) {
    logError('réseau', `${place} : ${e?.message || e}`)
    return { ok: false, status: 0, message: String(e?.message || e), data: null }
  }
}

export async function getChatters(broadcasterId, moderatorId, max = 5000) {
  const users = []
  let total = 0
  let after = ''
  do {
    const q = new URLSearchParams({ broadcaster_id: broadcasterId, moderator_id: moderatorId, first: '1000' })
    if (after) q.set('after', after)
    const r = await helixSend('GET', `chat/chatters?${q}`)
    if (!r.ok) return users.length ? { users, total } : { error: true, status: r.status, message: r.message }
    total = Number(r.data?.total) || total
    for (const u of r.data?.data ?? [])
      if (u?.user_login) users.push({ login: u.user_login, name: u.user_name || u.user_login, id: u.user_id })
    after = r.data?.pagination?.cursor ?? ''
  } while (after && users.length < max)
  return { users, total: Math.max(total, users.length) }
}

export function banUser(broadcasterId, moderatorId, userId, seconds) {
  const q = new URLSearchParams({ broadcaster_id: broadcasterId, moderator_id: moderatorId })
  return helixSend('POST', `moderation/bans?${q}`, { data: { user_id: userId, ...(seconds ? { duration: seconds } : {}) } })
}

export function unbanUser(broadcasterId, moderatorId, userId) {
  const q = new URLSearchParams({ broadcaster_id: broadcasterId, moderator_id: moderatorId, user_id: userId })
  return helixSend('DELETE', `moderation/bans?${q}`)
}

export function deleteChatMessage(broadcasterId, moderatorId, messageId) {
  const q = new URLSearchParams({ broadcaster_id: broadcasterId, moderator_id: moderatorId, message_id: messageId })
  return helixSend('DELETE', `moderation/chat?${q}`)
}

export async function getUserId(login) {
  const d = await gql('query($l: String!) { user(login: $l) { id } }', { l: login }).catch(() => null)
  return d?.user?.id ?? null
}

export async function getChannelVips(login) {
  const d = await gql('query($l: String!) { user(login: $l) { vips(first: 100) { edges { node { id login displayName } } } } }', {
    l: login,
  }).catch(() => null)
  return (d?.user?.vips?.edges ?? []).map((e) => e?.node).filter((n) => n?.login)
}

export async function getFollowedStreams(userId) {
  const data = await helix(`streams/followed?user_id=${encodeURIComponent(userId)}&first=40`)
  const streams = (data?.data ?? []).map(streamFromHelix)
  const avatars = await getAvatars(streams.map((s) => s.login))
  for (const s of streams) s.avatar = avatars[s.login] ?? ''
  return streams
}

// without force_verify, Twitch silently signs the remembered account back in
export const FORCE_VERIFY_KEY = 'tu_force_verify'

export function loginUrl({ chooseAccount = false, mod = false } = {}) {
  // random value checked on return, in index.html and main.js
  const state = crypto.randomUUID?.() ?? String(Math.random()).slice(2) + Date.now()
  try {
    localStorage.setItem('tu_oauth_state', state)
  } catch {}
  let verify = chooseAccount
  try {
    verify ||= localStorage.getItem(FORCE_VERIFY_KEY) === '1'
  } catch {}
  let modTools = mod
  try {
    modTools ||= localStorage.getItem(MOD_TOOLS_KEY) === '1'
  } catch {}
  const params = new URLSearchParams({
    state,
    client_id: HELIX_CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    response_type: 'token',
    scope: (modTools ? [...SCOPES, ...MOD_SCOPES] : SCOPES).join(' '),
  })
  if (verify) params.set('force_verify', 'true')
  return `https://id.twitch.tv/oauth2/authorize?${params}`
}

export async function getHighlights(login) {
  const data = await gql(
    `query($l: String!) { user(login: $l) {
    videos(first: 50, type: HIGHLIGHT, sort: TIME) { edges { node {
      id title lengthSeconds createdAt publishedAt viewCount previewThumbnailURL(width: 320, height: 180)
    } } }
  } }`,
    { l: login },
  )
  return (data?.user?.videos?.edges ?? []).map((e) => e.node).filter((v) => v?.id)
}

export async function getCollections(login) {
  const data = await gql(
    `query($l: String!) {
    user(login: $l) { collections(first: 20) { edges { node {
      id title description
      items(first: 50) { totalCount edges { node { ... on Video {
        id title lengthSeconds createdAt viewCount
        previewThumbnailURL(width: 320, height: 180)
      } } } }
    } } } }
  }`,
    { l: login },
  )
  return (data?.user?.collections?.edges ?? [])
    .map((e) => e.node)
    .filter(Boolean)
    .map((c) => ({ ...c, videos: (c.items?.edges ?? []).map((e) => e.node).filter((v) => v?.id), total: c.items?.totalCount ?? 0 }))
    .filter((c) => c.videos.length)
}

const CLIP_PERIOD_DAYS = { LAST_DAY: 1, LAST_WEEK: 7, LAST_MONTH: 30 }
const clipFromHelix = (c) => ({
  slug: c.id,
  title: c.title ?? '',
  viewCount: c.view_count ?? 0,
  durationSeconds: c.duration ?? 0,
  createdAt: c.created_at ?? null,
  thumbnailURL: c.thumbnail_url ?? '',
  curator: { displayName: c.creator_name ?? '' },
})

export async function getClips(login, period = 'LAST_WEEK', cursor = null, broadcasterId = null) {
  const helixFrom = (c) => {
    if (!c.broadcasterId) return { items: [], cursor: null }
    const days = CLIP_PERIOD_DAYS[period]
    const now = new Date()
    // without an end date, Helix stops one week after the start
    const range = days ? `&started_at=${new Date(now - days * 86_400_000).toISOString()}&ended_at=${now.toISOString()}` : ''
    return helixMore(c, `clips?broadcaster_id=${encodeURIComponent(c.broadcasterId)}${range}`, clipFromHelix, (x) => x.slug, 24)
  }
  const q = `query($l: String!, $p: ClipsPeriod, $after: Cursor) {
    user(login: $l) { clips(first: 100, after: $after, criteria: { period: $p, sort: VIEWS_DESC }) { edges { cursor node {
      slug title viewCount durationSeconds createdAt thumbnailURL(width: 480, height: 272)
      curator { displayName }
    } } pageInfo { hasNextPage } } }
  }`
  const from = (data) => ({
    items: (data?.user?.clips?.edges ?? []).map((e) => e?.node).filter((c) => c?.slug),
    next: nextCursor(data?.user?.clips),
  })
  if (cursor?.rest?.length) return servePage(cursor, 24)
  if (cursor?.next && !cursor.blocked) {
    return gqlMore(
      cursor,
      async (after) => {
        const r = await gqlNext(q, { l: login, p: period, after })
        return { ...from(r.data), refused: r.refused }
      },
      (c) => c.slug,
      24,
      helixFrom,
    )
  }
  if (cursor) return helixFrom(cursor)
  const data = await gql(q, { l: login, p: period, after: null })
  const { items, next } = from(data)
  return servePage(
    {
      rest: items,
      seen: new Set(items.map((c) => c.slug)),
      more: Boolean(data?.user?.clips?.pageInfo?.hasNextPage),
      next,
      after: null,
      broadcasterId,
    },
    24,
  )
}

export async function getChannelAbout(login) {
  const data = await gql(
    `query($l: String!) { user(login: $l) {
    description followers { totalCount }
    channel { socialMedias { name title url } }
    panels { id type ... on DefaultPanel { title imageURL linkURL description } }
  } }`,
    { l: login },
  )
  const u = data?.user
  if (!u) return null
  return {
    description: u.description ?? '',
    followers: u.followers?.totalCount ?? null,
    socials: (u.channel?.socialMedias ?? []).filter((s) => /^https?:\/\//i.test(s?.url ?? '')),
    panels: (u.panels ?? []).filter((p) => p?.type === 'DEFAULT' && (p.title || p.imageURL || p.description)),
  }
}

export async function getChannelPoints(login) {
  const image = 'image { url2x } defaultImage { url2x }'
  const data = await gql(
    `query($l: String!) { channel(name: $l) { communityPointsSettings { name isEnabled image { url2x }
    customRewards { id title cost isEnabled isPaused isInStock cooldownExpiresAt isUserInputRequired prompt backgroundColor ${image} }
    automaticRewards { id type cost defaultCost isEnabled backgroundColor defaultBackgroundColor ${image} }
  } } }`,
    { l: login },
  )
  const s = data?.channel?.communityPointsSettings
  if (!s?.isEnabled) return null
  const reward = (r) => ({
    id: r.id,
    title: r.title ?? '',
    cost: r.cost ?? r.defaultCost,
    prompt: r.prompt || null,
    requiresInput: r.isUserInputRequired === true,
    enabled: r.isEnabled === true,
    paused: r.isPaused === true,
    inStock: r.isInStock !== false,
    cooldownEndsAt: r.cooldownExpiresAt ?? null,
    color: r.backgroundColor || r.defaultBackgroundColor || null,
    imageUrl: r.image?.url2x ?? r.defaultImage?.url2x ?? null,
  })
  const automatic = (s.automaticRewards ?? []).filter((r) => (r?.cost ?? r?.defaultCost) > 0)
  return { name: s.name || null, icon: s.image?.url2x ?? null, rewards: [...automatic, ...(s.customRewards ?? [])].map(reward) }
}

const SCHEDULE_BACK = 12 * 3_600_000
const SCHEDULE_AHEAD = 28 * 86_400_000
const noSchedule = () => ({ segments: [], vacation: null })

export async function getChannelSchedule(login, channelId = null) {
  const id = /^\d{1,20}$/.test(String(channelId ?? '')) ? String(channelId) : ''
  if (store.token && id) {
    const s = await helixSchedule(id).catch(() => null)
    if (s) return s
  }
  const s = await gqlSchedule(login).catch(() => null)
  if (s || !id) return s
  return icalSchedule(id).catch(() => null)
}

function finishSchedule(list, vacation, now = Date.now()) {
  const seen = new Set()
  const segments = list
    .filter((s) => Number.isFinite(s.start) && (s.end ?? s.start + 3_600_000) > now - SCHEDULE_BACK && s.start < now + SCHEDULE_AHEAD)
    .filter((s) => {
      const key = `${s.id}|${s.start}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .sort((a, b) => a.start - b.start)
  const ok = vacation && Number.isFinite(vacation.start) && Number.isFinite(vacation.end) && vacation.end > now
  return { segments, vacation: ok ? vacation : null }
}

async function helixSchedule(id) {
  const res = await fetch(`https://api.twitch.tv/helix/schedule?broadcaster_id=${id}&first=25`, {
    headers: { Authorization: `Bearer ${store.token}`, 'Client-Id': HELIX_CLIENT_ID },
  })
  if (res.status === 404) return noSchedule()
  if (!res.ok) return null
  const d = (await res.json())?.data
  if (!d) return null
  const segments = (d.segments ?? []).map((s) => ({
    id: s.id ?? '',
    start: Date.parse(s.start_time),
    end: Date.parse(s.end_time) || null,
    title: s.title ?? '',
    category: s.category?.name ?? '',
    categoryId: s.category?.id ?? '',
    recurring: Boolean(s.is_recurring),
    canceled: Boolean(s.canceled_until),
  }))
  const v = d.vacation
  return finishSchedule(segments, v ? { start: Date.parse(v.start_time), end: Date.parse(v.end_time) } : null)
}

// Twitch serves one week per request and channel: aliases or batches still return only one
async function gqlSchedule(login) {
  const now = Date.now()
  const fields = 'id startAt endAt title isCancelled repeatEndsAfterCount categories { id displayName }'
  const week = (k, extra = '') =>
    gqlRaw(
      `query($l: String!) { user(login: $l) { channel { schedule {
    ${extra}
    segments(relativeDate: "${new Date(now + k * 7 * 86_400_000).toISOString()}") { ${fields} }
  } } } }`,
      { l: login },
    )
  const first = await week(0, 'nextSegment { id } interruption { startAt endAt }')
  if (first?.errors?.length) return null
  const sched = first?.data?.user?.channel?.schedule
  if (!sched) return noSchedule()
  const rest = sched.nextSegment || sched.interruption ? await Promise.all([1, 2, 3].map((k) => week(k))) : []
  if (rest.some((r) => r?.errors?.length)) return null
  const segments = [first, ...rest]
    .flatMap((r) => r?.data?.user?.channel?.schedule?.segments ?? [])
    .filter((s) => s?.startAt)
    .map((s) => ({
      id: s.id ?? '',
      start: Date.parse(s.startAt),
      end: Date.parse(s.endAt) || null,
      title: s.title ?? '',
      category: s.categories?.[0]?.displayName ?? '',
      categoryId: s.categories?.[0]?.id ?? '',
      recurring: s.repeatEndsAfterCount != null && s.repeatEndsAfterCount !== 1,
      canceled: Boolean(s.isCancelled),
    }))
  const v = sched.interruption
  return finishSchedule(segments, v ? { start: Date.parse(v.startAt), end: Date.parse(v.endAt) } : null, now)
}

async function icalSchedule(id) {
  const res = await fetch(`https://api.twitch.tv/helix/schedule/icalendar?broadcaster_id=${id}`)
  if (res.status === 404) return noSchedule()
  if (!res.ok) return null
  return parseICal(await res.text())
}

function parseICal(text, now = Date.now()) {
  // a line starting with a space or tab continues the previous one (rfc 5545)
  const lines = String(text)
    .replace(/\r\n?/g, '\n')
    .replace(/\n[ \t]/g, '')
    .split('\n')
  const segments = []
  let ev = null
  for (const line of lines) {
    const upper = line.trim().toUpperCase()
    if (upper === 'BEGIN:VEVENT') {
      ev = { EXDATE: [] }
      continue
    }
    if (upper === 'END:VEVENT') {
      if (ev) segments.push(...icalOccurrences(ev, now))
      ev = null
      continue
    }
    const colon = line.indexOf(':')
    if (!ev || colon < 0) continue
    const [name, ...params] = line.slice(0, colon).split(';')
    const tzid =
      params
        .find((p) => /^TZID=/i.test(p))
        ?.slice(5)
        .replace(/"/g, '') ?? ''
    const value = line.slice(colon + 1)
    if (name.toUpperCase() === 'EXDATE')
      ev.EXDATE.push(
        ...value
          .split(',')
          .map((v) => icalDate(v, tzid))
          .filter(Number.isFinite),
      )
    else ev[name.toUpperCase()] = { tzid, value }
  }
  return finishSchedule(segments, null, now)
}

function icalOccurrences(ev, now) {
  const start = ev.DTSTART && icalParts(ev.DTSTART.value)
  if (!start) return []
  const tz = ev.DTSTART.value.trim().endsWith('Z') ? 'UTC' : icalZone(ev.DTSTART.tzid)
  const first = zonedTime(start, tz)
  const end = ev.DTEND ? icalDate(ev.DTEND.value, ev.DTEND.tzid) : NaN
  const length = Number.isFinite(end) && end > first ? end - first : null
  const uid = ev.UID?.value ?? ''
  const base = {
    title: icalText(ev.SUMMARY?.value),
    category: icalText(ev.CATEGORIES?.value),
    categoryId: '',
    canceled: /^CANCELLED$/i.test(ev.STATUS?.value?.trim() ?? ''),
  }
  const at = (ms, recurring) => ({ ...base, id: `${uid}-${ms}`, start: ms, end: length != null ? ms + length : null, recurring })
  const rule = {}
  for (const part of String(ev.RRULE?.value ?? '').split(';')) {
    const [k, v] = part.split('=')
    if (k && v) rule[k.toUpperCase()] = v
  }
  const step = { DAILY: 1, WEEKLY: 7 }[String(rule.FREQ ?? '').toUpperCase()]
  if (!step) return [at(first, false)]
  const days = step * Math.max(1, Number(rule.INTERVAL) || 1)
  const count = Number(rule.COUNT) || Infinity
  const until = rule.UNTIL ? icalDate(rule.UNTIL, ev.DTSTART.tzid) : NaN
  const from = now - SCHEDULE_BACK
  const out = []
  for (let k = Math.max(0, Math.floor((from - first) / (days * 86_400_000)) - 1); k < count && out.length < 60; k++) {
    const ms = zonedTime({ ...start, d: start.d + k * days }, tz)
    if (ms >= now + SCHEDULE_AHEAD || ms > until) break
    if ((length ?? 3_600_000) + ms > from && !ev.EXDATE.some((x) => Math.abs(x - ms) < 60_000)) out.push(at(ms, true))
  }
  return out
}

function icalParts(raw) {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2}))?Z?$/.exec(String(raw ?? '').trim())
  return m ? { y: +m[1], mo: +m[2] - 1, d: +m[3], h: +(m[4] ?? 0), mi: +(m[5] ?? 0), s: +(m[6] ?? 0) } : null
}

function icalDate(raw, tzid) {
  const p = icalParts(raw)
  return p ? zonedTime(p, String(raw).trim().endsWith('Z') ? 'UTC' : icalZone(tzid)) : NaN
}

const icalText = (raw) =>
  String(raw ?? '')
    .replace(/\\([nN])|\\(.)/g, (_, n, c) => (n ? ' ' : c))
    .trim()

const zoneFormats = new Map()
const zoneFormat = (tz) => {
  if (!zoneFormats.has(tz)) {
    zoneFormats.set(
      tz,
      new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        hourCycle: 'h23',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        second: 'numeric',
      }),
    )
  }
  return zoneFormats.get(tz)
}

function icalZone(tzid) {
  const known = (z) => {
    try {
      zoneFormat(z)
      return true
    } catch {
      return false
    }
  }
  const id = String(tzid ?? '').replace(/^\//, '')
  if (id && known(id)) return id
  const tail = id.split('/').slice(-2).join('/')
  return tail && known(tail) ? tail : 'UTC'
}

function zoneOffset(ms, tz) {
  const p = {}
  for (const x of zoneFormat(tz).formatToParts(ms)) p[x.type] = Number(x.value)
  return Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second) - Math.floor(ms / 1000) * 1000
}

// two passes, for daylight saving changes
function zonedTime(p, tz) {
  const wall = Date.UTC(p.y, p.mo, p.d, p.h, p.mi, p.s)
  if (tz === 'UTC') return wall
  return wall - zoneOffset(wall - zoneOffset(wall, tz), tz)
}

export async function getClip(slug) {
  const data = await gql(
    `query($s: ID!) { clip(slug: $s) {
    slug title viewCount durationSeconds createdAt
    broadcaster { id login displayName profileImageURL(width: 70) }
    game { id displayName }
    video { id } videoOffsetSeconds
    playbackAccessToken(params: { platform: "web", playerType: "site", playerBackend: "mediaplayer" }) { signature value }
    videoQualities { quality frameRate sourceURL }
    assets { type videoQualities { quality frameRate sourceURL } }
  } }`,
    { s: slug },
  )
  const c = data?.clip
  // `videoQualities` gives one address without .mp4 for every quality, so read `assets` first
  const assets = c?.assets ?? []
  const qualities =
    [assets.find((a) => a?.type === 'SOURCE'), ...assets].map((a) => a?.videoQualities).find((list) => list?.length) ?? c?.videoQualities
  if (!c?.playbackAccessToken || !qualities?.length) return null
  const sig = `sig=${encodeURIComponent(c.playbackAccessToken.signature)}&token=${encodeURIComponent(c.playbackAccessToken.value)}`
  const links = {}
  for (const q of qualities) {
    if (!/^https:\/\//.test(q.sourceURL ?? '')) continue
    const label = `${q.quality}p${q.frameRate >= 50 ? Math.round(q.frameRate) : ''}`
    links[label] = `${q.sourceURL}${q.sourceURL.includes('?') ? '&' : '?'}${sig}`
  }
  return { ...c, links }
}

export function clipSlugFrom(url) {
  const m = String(url).match(
    /^(?:https?:\/\/)?(?:www\.|m\.)?(?:clips\.twitch\.tv\/|twitch\.tv\/[a-z0-9_]+\/clip\/)([A-Za-z0-9_-]{3,100})/i,
  )
  return m ? m[1] : null
}

export async function getVodMarkers(id) {
  const data = await gql(
    `query($id: ID!) { video(id: $id) {
    createdAt broadcastType
    moments(first: 50, momentRequestType: VIDEO_CHAPTER_MARKERS) {
      edges { node { positionMilliseconds durationMilliseconds description } }
    }
    muteInfo { mutedSegmentConnection { nodes { offset duration } } }
  } }`,
    { id },
  )
  const chapters = (data?.video?.moments?.edges ?? [])
    .map((e) => e.node)
    .filter(Boolean)
    .map((n) => ({
      start: (n.positionMilliseconds ?? 0) / 1000,
      duration: (n.durationMilliseconds ?? 0) / 1000,
      title: n.description ?? '',
    }))
    .sort((a, b) => a.start - b.start)
  const muted = []
  const raw = (data?.video?.muteInfo?.mutedSegmentConnection?.nodes ?? [])
    .filter((n) => Number(n?.duration) > 0)
    .map((n) => ({ start: Number(n.offset) || 0, end: (Number(n.offset) || 0) + Number(n.duration) }))
    .sort((a, b) => a.start - b.start)
  for (const r of raw) {
    const last = muted[muted.length - 1]
    if (last && r.start <= last.end + 1) last.end = Math.max(last.end, r.end)
    else muted.push({ ...r })
  }
  const started = data?.video?.broadcastType === 'ARCHIVE' ? Date.parse(data.video.createdAt) : NaN
  return { chapters, muted, broadcastStart: Number.isFinite(started) ? started : null }
}

// the storyboard json has no cors headers, so it goes through the proxy
const storyboards = new Map()
export function getVodStoryboard(id) {
  const key = String(id)
  if (!/^\d{1,15}$/.test(key)) return Promise.resolve(null)
  let p = storyboards.get(key)
  if (!p) {
    p = loadStoryboard(key).catch(() => null)
    storyboards.set(key, p)
    p.then((sb) => {
      if (!sb) setTimeout(() => storyboards.delete(key), 5 * 60_000)
    })
  }
  return p
}

async function loadStoryboard(id) {
  const data = await gql('query($id: ID!) { video(id: $id) { status seekPreviewsURL } }', { id })
  const video = data?.video
  if (!video?.seekPreviewsURL || video.status === 'RECORDING') return null
  const info = new URL(video.seekPreviewsURL)
  if (info.protocol !== 'https:' || !info.pathname.endsWith('-info.json')) return null
  for (const base of [...new Set([playbackBase(), relayFallback()])].filter(Boolean)) {
    let list
    try {
      await proxyTokenReady(base)
      const link = proxyLink(base, info.href)
      const res = await fetch(link, tokenInit(link, { signal: AbortSignal.timeout?.(8000) }))
      if (!res.ok) continue
      list = JSON.parse(await res.text())
    } catch {
      continue
    }
    return pickStoryboard(list, info)
  }
  return null
}

function pickStoryboard(list, info) {
  if (!Array.isArray(list)) return null
  const ok = (s) =>
    s && Array.isArray(s.images) && s.images.length && [s.count, s.cols, s.rows, s.width, s.height, s.interval].every((n) => Number(n) > 0)
  const s = list.find((x) => x?.quality === 'high' && ok(x)) ?? list.find(ok)
  if (!s) return null
  return {
    sheets: s.images.map((name) => new URL(String(name), info).href),
    cols: Number(s.cols),
    rows: Number(s.rows),
    w: Number(s.width),
    h: Number(s.height),
    interval: Number(s.interval),
    count: Number(s.count),
  }
}

export function storyboardFrame(sb, sec, width) {
  const idx = Math.max(0, Math.min(sb.count - 1, Math.floor(sec / sb.interval)))
  const perSheet = sb.cols * sb.rows
  const sheet = sb.sheets[Math.min(sb.sheets.length - 1, Math.floor(idx / perSheet))]
  const cell = idx % perSheet
  const scale = width / sb.w
  return {
    url: sheet,
    width: Math.round(sb.w * scale),
    height: Math.round(sb.h * scale),
    x: -Math.round((cell % sb.cols) * sb.w * scale),
    y: -Math.round(Math.floor(cell / sb.cols) * sb.h * scale),
    sizeW: Math.round(sb.cols * sb.w * scale),
    sizeH: Math.round(sb.rows * sb.h * scale),
  }
}

export function paintStoryboard(el, sb, sec, width) {
  const f = storyboardFrame(sb, sec, width)
  el.style.width = `${f.width}px`
  el.style.height = `${f.height}px`
  el.style.backgroundImage = `url("${f.url}")`
  el.style.backgroundPosition = `${f.x}px ${f.y}px`
  el.style.backgroundSize = `${f.sizeW}px ${f.sizeH}px`
  return f
}
