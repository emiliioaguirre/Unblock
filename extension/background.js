'use strict'

// the worker can stop at any time: what must last goes in storage.session

const api = globalThis.browser || globalThis.chrome

const PROTOCOL = 1
const VERSION = api.runtime.getManifest().version
const EXTENSION_BASE = api.runtime.getURL('')
const BROWSER = EXTENSION_BASE.startsWith('moz-extension:') ? 'firefox' : 'chrome'

const SITE_ORIGINS = siteOriginsOf(api.runtime.getManifest())

function siteOriginsOf(manifest) {
  const out = []
  for (const cs of arr(manifest && manifest.content_scripts)) {
    if (!arr(cs && cs.js).includes('content.js')) continue
    for (const p of arr(cs && cs.matches)) {
      const m = /^(https:\/\/[a-z0-9.-]+)\/\*$/.exec(typeof p === 'string' ? p : '')
      if (m && !out.includes(m[1])) out.push(m[1])
    }
  }
  return out
}

const TWITCH_WWW = 'https://www.twitch.tv'
const GQL_URL = 'https://gql.twitch.tv/gql'
const VALIDATE_URL = 'https://id.twitch.tv/oauth2/validate'
const CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko'

const HASH = {
  claim: '46aaeebe02c99afdf4fc97c7c0cba964124bf6b0af229395f1f6d1feed05b3d0',
  streaks: '7d04fbaa5bb32d193c742caa2c855dfde371a2a8cb25afed5b5c3d45f5ee9278',
  predictionContext: 'beb846598256b75bd7c1fe54a80431335996153e358ca9c7837ce7bb83d7d383',
  makePrediction: 'b44682ecc88358817009f20e69d75081b1e58825bb40aa53d5dbadcc17c881d8',
  viewablePoll: 'e83188a3836c636393df3191665e543a03733d7c51d3ade3d85e42aa46c2bf55',
  voteInPoll: '1280e27b0f3c7ae60b5714bd569771ea50635778473182e6e959e2dcfcc16e3c',
  dropsClaim: 'a455deea71bdc9015b78eb49f4acfbce8baa7ccbedd28e549bb025bd0f751930',
  joinRaid: 'c6a332a86d1087fbbb1a8623aa01bd1313d2386e7c63be60fdb2d1901f01a4ae',
  follow: '800e7346bdf7e5278a3c1d3f21b2b56e2639928f86815677a7126b093b2fdd08',
  unfollow: 'f7dae976ebf41c755ae2d758546bfd176b4eeb856656098bb40e0a672ca0d880',
}

const DROP_CAMPAIGN_FIELDS =
  'id name status startAt endAt accountLinkURL self { isAccountConnected } ' + 'game { displayName boxArtURL(width: 144, height: 192) }'
const Q = {
  points: 'query($l: String!) { channel(name: $l) { id self { communityPoints { balance availableClaim { id } } } } }',
  pointsLook: 'query($l: String!) { channel(name: $l) { communityPointsSettings { name image { url2x } } } }',
  stream: 'query($l: String!) { user(login: $l) { stream { id } } }',
  predictionSelf:
    'query($l: String!) { channel(name: $l) { activePredictionEvents { id self { prediction { points outcome { id } } } } lockedPredictionEvents { id self { prediction { points outcome { id } } } } } }',
  predictionResolved:
    'query($l: String!) { channel(name: $l) { resolvedPredictionEvents(first: 3) { edges { node { id winningOutcome { id } } } } } }',
  joinRaid: 'mutation JoinRaid($input: JoinRaidInput!) { joinRaid(input: $input) { raidID } }',
  dropsChannel: 'query($l: String!) { user(login: $l) { id channel { viewerDropCampaigns { id } } } }',
  dropsInventory:
    'query { currentUser { inventory { dropCampaignsInProgress { ' +
    DROP_CAMPAIGN_FIELDS +
    ' timeBasedDrops { id name requiredMinutesWatched benefitEdges { benefit { name imageAssetURL } }' +
    ' self { hasPreconditionsMet currentMinutesWatched isClaimed dropInstanceID } } } } } }',
  dropsDashboard:
    'query { currentUser { dropCampaigns { ' +
    DROP_CAMPAIGN_FIELDS +
    ' timeBasedDrops { id name requiredMinutesWatched benefitEdges { benefit { name imageAssetURL } } } } } }',
  dropsSession:
    'query($c: ID!) { currentUser { dropCurrentSession(channelID: $c) { channel { displayName } currentMinutesWatched requiredMinutesWatched dropID } } }',
  playbackToken:
    'query($l: String!) { streamPlaybackAccessToken(channelName: $l, params: {platform: "web", playerBackend: "mediaplayer", playerType: "site"}) { value signature } }',
  rewards:
    'query($l: String!) { channel(name: $l) { communityPointsSettings { isEnabled customRewards { ' +
    'id title cost isEnabled isPaused isInStock isUserInputRequired prompt backgroundColor ' +
    'image { url2x } defaultImage { url2x } } automaticRewards { ' +
    'id type cost defaultCost isEnabled backgroundColor defaultBackgroundColor image { url2x } defaultImage { url2x } } } } }',
  rewardCooldowns: 'query($l: String!) { channel(name: $l) { communityPointsSettings { customRewards { id cooldownExpiresAt } } } }',
  follow: 'query($l: String!) { user(login: $l) { id self { follower { followedAt } } } }',
  liveBroadcast: 'query($l: String!) { user(login: $l) { id stream { id createdAt } } }',
  createClipFull: 'mutation CreateClip($input: CreateClipInput!) { createClip(input: $input) { clip { slug } error { code } } }',
  createClipBare: 'mutation CreateClip($input: CreateClipInput!) { createClip(input: $input) { clip { slug } } }',
  identity: 'query { currentUser { id availableBadges { setID version title imageURL } selectedBadge { setID version } } }',
  identityChannel:
    'query($l: String!) { user(login: $l) { id self { availableBadges { setID version title imageURL } selectedBadge { setID version } } } }',
  recs:
    'query { personalSections(input: { sectionInputs: [RECOMMENDED_SECTION], recommendationContext: ' +
    '{ platform: "web", clientApp: "twilight", location: "home", referrerDomain: "", viewportHeight: 900, viewportWidth: 1400 } }) ' +
    '{ type items { __typename ... on PersonalSectionChannel { user { id login displayName profileImageURL(width: 70) } ' +
    'content { __typename ... on Stream { id title viewersCount createdAt game { id displayName } freeformTags { name } } } } } } }',
}

const LIMIT = {
  readMs: 3000,
  claimMs: 10000,
  beatMs: 50000,
  spendMs: 3000,
  // a spend leaves within 30 s, so its answer arrives before the site gives up at 45 s
  spendSendMs: 30000,
  raidMs: 30000,
  raidKeepMs: 3600000,
  dropsClaimMs: 5000,
  pulseMs: 8000,
  inventoryMs: 10000,
  dropsChannelMs: 600000,
  pulseInventoryMs: 300000,
  pulseRetryMs: 60000,
  pulseClaimWaitMs: 6000,
  perMinute: 60,
  streakMs: 60000,
  lookMs: 600000,
  userMs: 900000,
  spadeMs: 1800000,
  resolvedKeepMs: 180000,
  fetchMs: 12000,
  mintBudgetMs: 38000,
  tabLoadMs: 15000,
  // time for Twitch's anti-bot script to load
  warmMs: 3000,
  mintBackoffMs: 30000,
  mintBackoffAutoMs: 300000,
  hqMasterMs: 10000,
  hqPlaylistMs: 1000,
  hqPerMinute: 240,
  hqKeepMs: 21600000,
  hqMax: 48,
  hqMasterBytes: 1000000,
  hqPlaylistBytes: 2000000,
  clipMs: 10000,
  recapMs: 1800000,
  recapLatestMs: 21600000,
  recsMs: 60000,
  recsMax: 12,
  proxyMasterMs: 10000,
  // the player reads a playlist every 2 to 6 s, and Chrome stops the worker after 30 s idle
  proxyIdleMs: 10000,
  proxyApplyMs: 300,
  proxySettingsMs: 3000,
  eventsKeepMs: 90000,
  eventsRetryMaxMs: 60000,
  eventsAuthRetryMs: 600000,
  eventsMsgBytes: 65536,
}

const ERROR_CODES = [
  'disabled',
  'no_session',
  'needs_activation',
  'spend_disabled',
  'bad_args',
  'unknown_op',
  'rate_limited',
  'integrity',
  'twitch',
  'offline',
  'no_claim',
  'timeout',
  'internal',
  'proxy',
]

const DEFAULT_SETTINGS = { siteEnabled: true, autoClaim: true, allowSpend: true, openOnSite: false, openKick: false, openYoutube: false }

const CHANNEL_RE = /^[a-z0-9_]{1,25}$/
const TWITCH_ID_RE = /^[A-Za-z0-9._:-]{1,64}$/
const RAID_ID_RE = /^[A-Za-z0-9-]{1,64}$/
const DROP_INSTANCE_RE = /^[A-Za-z0-9#._:-]{1,200}$/
const NUMERIC_ID_RE = /^[0-9]{1,20}$/
const CLIP_SLUG_RE = /^[A-Za-z0-9_-]{3,120}$/
const AUTH_TOKEN_RE = /^[A-Za-z0-9._~-]{8,256}$/
const DEVICE_ID_RE = /^[A-Za-z0-9_-]{8,64}$/
const INTEGRITY_RE = /^[\x21-\x7e]{16,8192}$/
const HQ_ID_RE = /^[A-Za-z0-9]{22}$/
const BADGE_RE = /^[A-Za-z0-9_-]{1,64}$/
const HQ_CODECS = ['av1', 'h265', 'h264']

const SPADE_HOST_SUFFIXES = ['twitch.tv', 'ttvnw.net', 'twitchcdn.net', 'twitchsvc.net', 'jtvnw.net']
const VARIANT_HOST_SUFFIXES = ['playlist.ttvnw.net', 'hls.ttvnw.net']
const SEGMENT_HOST_SUFFIXES = ['ttvnw.net', 'twitchcdn.net', 'jtvnw.net', 'twitchsvc.net']
const PROXY_SLOTS = [1, 2, 3, 4, 5]
const PROXY_KEY = 'proxies'
const PROXY_URL_PATTERNS = [
  'https://gql.twitch.tv/*',
  'https://usher.ttvnw.net/*',
  'https://*.playlist.ttvnw.net/*',
  'https://*.hls.ttvnw.net/*',
]
const M3U8_DATE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:?\d{2})$/
const M3U8_DECIMAL_RE = /^\d{1,7}(\.\d{1,6})?$/

const OP_ARGS = {
  hello: {},
  status: {},
  'points.get': { channel: 'channel' },
  'points.claim': { channel: 'channel' },
  'watch.beat': { channel: 'channel' },
  'predictions.get': { channel: 'channel' },
  'predictions.bet': { channel: 'channel', eventId: 'id', outcomeId: 'id', points: 'points' },
  'polls.get': { channel: 'channel' },
  'polls.vote': { channel: 'channel', pollId: 'id', choiceId: 'id', withPoints: 'bool' },
  'raid.join': { channel: 'channel', raidId: 'raid' },
  'drops.get': { channel: 'channel' },
  'drops.claim': { dropInstanceId: 'dropInstance' },
  'drops.pulse': { channel: 'channel' },
  'rewards.get': { channel: 'channel' },
  'rewards.redeem': { channel: 'channel', rewardId: 'id', cost: 'cost', title: 'title', prompt: 'prompt', input: 'input' },
  'hq.master': { channel: 'channel', codecs: 'codecs' },
  'hq.playlist': { id: 'hqId' },
  'follow.get': { channel: 'channel' },
  'follow.set': { channel: 'channel', follow: 'bool' },
  'clips.create': { channel: 'channel', at: 'moment' },
  'drops.inventory': {},
  'events.keep': {},
  'identity.get': {},
  'identity.channel': { channel: 'channel' },
  'identity.setGlobal': { badgeSet: 'badge', badgeVersion: 'badge' },
  'identity.setChannel': { channel: 'channel', badgeSet: 'badge', badgeVersion: 'badge' },
  'proxy.master': { channel: 'channel', slot: 'proxySlot' },
  'proxy.settings': {},
  'recap.get': { year: 'recapYear' },
  'recs.get': {},
}
const SPEND_OPS = ['predictions.bet', 'polls.vote', 'rewards.redeem']
const CLICK_OPS = ['follow.set', 'clips.create', 'identity.setGlobal', 'identity.setChannel', 'proxy.settings']
const NO_SESSION_OPS = ['proxy.master', 'proxy.settings']

function charCount(s) {
  let n = 0
  for (const _ of s) n++
  return n
}

function codecsOk(v) {
  return (
    Array.isArray(v) &&
    v.length >= 1 &&
    v.length <= HQ_CODECS.length &&
    v.every((c) => typeof c === 'string' && HQ_CODECS.includes(c)) &&
    new Set(v).size === v.length &&
    v.includes('h264')
  )
}

function checkArgs(op, raw) {
  const spec = OP_ARGS[op]
  if (raw === undefined || raw === null) raw = {}
  if (typeof raw !== 'object' || Array.isArray(raw)) return { bad: 'args' }
  const keys = Object.keys(raw)
  if (keys.length > 8) return { bad: 'args' }
  for (const k of keys) {
    if (!Object.prototype.hasOwnProperty.call(spec, k)) return { bad: /^[A-Za-z0-9_]{1,24}$/.test(k) ? k : 'args' }
  }
  const args = {}
  for (const k of Object.keys(spec)) {
    const v = raw[k]
    const kind = spec[k]
    const good =
      kind === 'channel'
        ? typeof v === 'string' && CHANNEL_RE.test(v)
        : kind === 'id'
          ? typeof v === 'string' && TWITCH_ID_RE.test(v)
          : kind === 'raid'
            ? typeof v === 'string' && RAID_ID_RE.test(v)
            : kind === 'dropInstance'
              ? typeof v === 'string' && DROP_INSTANCE_RE.test(v)
              : kind === 'points'
                ? typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 250000
                : kind === 'cost'
                  ? typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 2147483647
                  : kind === 'title'
                    ? typeof v === 'string' && v.length >= 1 && v.length <= 200
                    : kind === 'prompt'
                      ? v === null || (typeof v === 'string' && v.length <= 1000)
                      : kind === 'input'
                        ? v === null || (typeof v === 'string' && v.length <= 800 && charCount(v) >= 1 && charCount(v) <= 200)
                        : kind === 'bool'
                          ? typeof v === 'boolean'
                          : kind === 'codecs'
                            ? codecsOk(v)
                            : kind === 'hqId'
                              ? typeof v === 'string' && HQ_ID_RE.test(v)
                              : kind === 'moment'
                                ? typeof v === 'number' && Number.isInteger(v) && v >= 1.5e12 && v <= 4.1e12
                                : kind === 'badge'
                                  ? typeof v === 'string' && BADGE_RE.test(v)
                                  : kind === 'proxySlot'
                                    ? typeof v === 'number' && PROXY_SLOTS.includes(v)
                                    : kind === 'recapYear'
                                      ? v === null || (typeof v === 'number' && Number.isInteger(v) && v >= 2023 && v <= 2100)
                                      : false
    if (!good) return { bad: k }
    args[k] = kind === 'codecs' ? HQ_CODECS.filter((c) => v.includes(c)) : v
  }
  return { args }
}

class TuError extends Error {
  constructor(code, detail) {
    super(code)
    this.code = ERROR_CODES.includes(code) ? code : 'internal'
    this.detail = detail || ''
  }
}

function ok(data) {
  return { ok: true, data }
}

function fail(code, detail) {
  const error = { code: ERROR_CODES.includes(code) ? code : 'internal' }
  const message = safeDetail(detail)
  if (message) error.message = message
  return { ok: false, error }
}

// any word of 25 characters or more could be a token
function safeDetail(text) {
  if (typeof text !== 'string' || !text) return ''
  return text
    .replace(/[^\s]{25,}/g, '…')
    .replace(/[^A-Za-z0-9 _.:…-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
}

function safeCode(code) {
  return typeof code === 'string' && /^[A-Z0-9_]{1,48}$/.test(code) ? code : 'UNKNOWN'
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function arr(v) {
  return Array.isArray(v) ? v : []
}

function str(v, max) {
  return typeof v === 'string' ? v.slice(0, max) : null
}

function int(v) {
  return typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : null
}

function has(obj, key) {
  return !!obj && Object.prototype.hasOwnProperty.call(obj, key)
}

function randomId(length) {
  const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
  let out = ''
  for (const b of crypto.getRandomValues(new Uint8Array(length))) out += chars[b % chars.length]
  return out
}

function hex32() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')
}

function base64Utf8(text) {
  let bin = ''
  for (const b of new TextEncoder().encode(text)) bin += String.fromCharCode(b)
  return btoa(bin)
}

async function fingerprint(token) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
  return Array.from(new Uint8Array(digest).slice(0, 8), (b) => b.toString(16).padStart(2, '0')).join('')
}

function mask(token) {
  const s = String(token || '')
  return { head: s.slice(0, 4), len: s.length }
}

function originOf(url) {
  try {
    return new URL(url).origin
  } catch (e) {
    return null
  }
}

function isTwitchPage(url) {
  return typeof url === 'string' && url.startsWith(TWITCH_WWW + '/')
}

// the session, the integrity token and signed addresses never leave this file

const mem = {
  rl: { global: [], hq: [], slots: {} },
  integrity: null,
  mintFail: null,
  mintTab: null,
  user: null,
  spade: null,
  predSeen: {},
  predBets: {},
  pollVotes: {},
  claimFails: {},
  raidJoins: {},
  dropPulse: {},
  hq: {},
  proxyStatus: {},
  recs: null,
}
const MEM_KEYS = Object.keys(mem)
let loading = null

function loadState() {
  if (!loading) {
    loading = (async () => {
      try {
        const got = await api.storage.session.get(MEM_KEYS)
        for (const k of MEM_KEYS) {
          if (got && got[k] !== undefined && got[k] !== null) mem[k] = got[k]
        }
      } catch (e) {}
      if (!mem.rl || typeof mem.rl !== 'object') mem.rl = { global: [], hq: [], slots: {} }
      if (!Array.isArray(mem.rl.global)) mem.rl.global = []
      if (!Array.isArray(mem.rl.hq)) mem.rl.hq = []
      if (!mem.rl.slots || typeof mem.rl.slots !== 'object') mem.rl.slots = {}
      for (const k of ['predSeen', 'predBets', 'pollVotes', 'claimFails', 'raidJoins', 'dropPulse', 'hq', 'proxyStatus']) {
        if (!mem[k] || typeof mem[k] !== 'object' || Array.isArray(mem[k])) mem[k] = {}
      }
    })()
  }
  return loading
}

function save(key) {
  try {
    const value = mem[key]
    const p = value === null || value === undefined ? api.storage.session.remove(key) : api.storage.session.set({ [key]: value })
    if (p && typeof p.catch === 'function') p.catch(() => {})
  } catch (e) {}
}

function pruneMap(map, max, stamp) {
  const keys = Object.keys(map)
  if (keys.length <= max) return
  const at = (k) => (stamp ? stamp(map[k]) : map[k] && map[k].at) || 0
  keys.sort((a, b) => at(a) - at(b))
  for (const k of keys.slice(0, keys.length - max)) delete map[k]
}

async function getSettings() {
  let stored = {}
  try {
    const got = await api.storage.local.get('settings')
    if (got && got.settings && typeof got.settings === 'object') stored = got.settings
  } catch (e) {}
  const out = {}
  for (const k of Object.keys(DEFAULT_SETTINGS)) {
    out[k] = typeof stored[k] === 'boolean' ? stored[k] : DEFAULT_SETTINGS[k]
  }
  return out
}

// hq.playlist has its own budget: the player asks for it every few seconds
function takeGlobal(bucket, max) {
  const name = bucket || 'global'
  const now = Date.now()
  const recent = mem.rl[name].filter((t) => typeof t === 'number' && t <= now && now - t < 60000)
  if (recent.length >= (max || LIMIT.perMinute)) {
    mem.rl[name] = recent
    return false
  }
  recent.push(now)
  mem.rl[name] = recent
  save('rl')
  return true
}

function takeSlot(key, ms) {
  const now = Date.now()
  const slots = mem.rl.slots
  const last = slots[key]
  if (typeof last === 'number' && last <= now && now - last < ms) return false
  slots[key] = now
  for (const k of Object.keys(slots)) {
    if (typeof slots[k] !== 'number' || now - slots[k] > 3600000) delete slots[k]
  }
  save('rl')
  return true
}

const readCache = new Map()

function cachedRead(key, ttl, load, fresh) {
  const now = Date.now()
  const hit = readCache.get(key)
  if (!fresh && hit && now >= hit.at && now - hit.at < ttl) return hit.promise
  const promise = Promise.resolve().then(load)
  readCache.set(key, { at: now, promise })
  promise.catch(() => {
    const cur = readCache.get(key)
    if (cur && cur.promise === promise) readCache.delete(key)
  })
  if (readCache.size > 300) {
    for (const [k, v] of readCache) if (now - v.at > LIMIT.lookMs) readCache.delete(k)
  }
  return promise
}

function invalidate(session, channel, kinds) {
  for (const kind of kinds) readCache.delete(session.fp + ':' + kind + ':' + channel)
}

async function readCookie(name) {
  const query = { url: TWITCH_WWW + '/', name }
  let cookie = null
  try {
    cookie = await api.cookies.get(query)
  } catch (e) {
    // Firefox with first-party isolation needs the domain
    try {
      cookie = await api.cookies.get(Object.assign({ firstPartyDomain: 'twitch.tv' }, query))
    } catch (e2) {
      cookie = null
    }
  }
  return cookie && typeof cookie.value === 'string' ? cookie.value : ''
}

async function readSession() {
  const token = await readCookie('auth-token')
  if (!AUTH_TOKEN_RE.test(token)) return null
  return { token, fp: await fingerprint(token) }
}

async function deviceId() {
  const fromCookie = await readCookie('unique_id')
  if (DEVICE_ID_RE.test(fromCookie)) return fromCookie
  try {
    const got = await api.storage.local.get('deviceId')
    if (got && typeof got.deviceId === 'string' && DEVICE_ID_RE.test(got.deviceId)) return got.deviceId
  } catch (e) {}
  const fresh = randomId(32)
  try {
    await api.storage.local.set({ deviceId: fresh })
  } catch (e) {}
  return fresh
}

let userLoading = null

function forgetUser() {
  mem.user = null
  save('user')
}

async function sessionUser(session, fresh) {
  await loadState()
  const u = mem.user
  const now = Date.now()
  if (!fresh && u && u.fp === session.fp && now >= u.at && now - u.at < LIMIT.userMs) return u
  if (!fresh && userLoading && userLoading.fp === session.fp) return userLoading.promise
  const promise = validateSession(session)
  userLoading = { fp: session.fp, promise }
  try {
    return await promise
  } finally {
    if (userLoading && userLoading.promise === promise) userLoading = null
  }
}

async function validateSession(session) {
  const { status, json } = await fetchJson(VALIDATE_URL, {
    method: 'GET',
    headers: { Authorization: 'OAuth ' + session.token },
    redirect: 'error',
  })
  if (status === 401) {
    forgetUser()
    throw new TuError('no_session')
  }
  if (status < 200 || status >= 300 || !json) throw new TuError('twitch', 'validate_' + status)
  const login = typeof json.login === 'string' ? json.login.toLowerCase() : ''
  const userId = typeof json.user_id === 'string' ? json.user_id : ''
  if (!CHANNEL_RE.test(login) || !NUMERIC_ID_RE.test(userId)) throw new TuError('twitch', 'validate')
  mem.user = {
    fp: session.fp,
    login,
    userId,
    clientId: typeof json.client_id === 'string' ? json.client_id.slice(0, 64) : '',
    at: Date.now(),
  }
  save('user')
  return mem.user
}

async function fetchWith(url, init, read) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), LIMIT.fetchMs)
  try {
    const res = await fetch(url, Object.assign({ credentials: 'omit', cache: 'no-store' }, init, { signal: ctrl.signal }))
    let body = null
    try {
      body = await read(res)
    } catch (e) {
      if (ctrl.signal.aborted) throw new TuError('timeout')
      body = null
    }
    return { status: res.status, body }
  } catch (e) {
    if (e instanceof TuError) throw e
    if (ctrl.signal.aborted) throw new TuError('timeout')
    throw new TuError('twitch', 'network')
  } finally {
    clearTimeout(timer)
  }
}

async function fetchJson(url, init) {
  const { status, body } = await fetchWith(url, init, (res) => res.json())
  return { status, json: body && typeof body === 'object' ? body : null }
}

async function fetchText(url) {
  const { status, body } = await fetchWith(url, { method: 'GET', redirect: 'follow' }, (res) => res.text())
  if (status < 200 || status >= 300 || typeof body !== 'string') return ''
  return body.slice(0, 4000000)
}

async function gql(body, session, opts) {
  const o = opts || {}
  const headers = {
    'Client-ID': CLIENT_ID,
    'Content-Type': 'text/plain;charset=UTF-8',
  }
  if (o.lang) headers['Accept-Language'] = o.lang
  if (o.integrity) {
    headers['Client-Integrity'] = o.integrity.token
    headers['X-Device-Id'] = o.integrity.deviceId
  } else {
    headers['X-Device-Id'] = await deviceId()
  }
  if (o.auth !== false) headers['Authorization'] = 'OAuth ' + session.token
  const { status, json } = await fetchJson(GQL_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    redirect: 'error',
  })
  if (status === 401 && o.auth !== false) {
    forgetUser()
    throw new TuError('no_session')
  }
  if (status < 200 || status >= 300) throw new TuError('twitch', 'http_' + status)
  if (!json) throw new TuError('twitch', 'bad_response')
  return json
}

function gqlErrors(obj) {
  return arr(obj && obj.errors)
    .map((e) => (e && typeof e.message === 'string' ? e.message : ''))
    .filter(Boolean)
}

function throwGqlErrors(obj) {
  const msgs = gqlErrors(obj)
  if (!msgs.length) return
  const all = msgs.join(' ').toLowerCase()
  if (all.includes('integrity')) throw new TuError('integrity')
  if (all.includes('unauthenticated') || all.includes('unauthorized')) throw new TuError('no_session')
  throw new TuError('twitch', msgs[0])
}

function persisted(operationName, variables, sha256Hash) {
  return [{ operationName, variables, extensions: { persistedQuery: { version: 1, sha256Hash } } }]
}

// nothing leaves after `sendBy`: the site has given up, and a retry would spend twice
async function mutation(body, session, opts) {
  const o = opts || {}
  for (let attempt = 0; attempt < 2; attempt++) {
    const integrity = await getIntegrity(session, { force: attempt > 0, auto: !!o.auto })
    if (o.sendBy && Date.now() > o.sendBy) throw new TuError('timeout')
    const json = await gql(body, session, { integrity })
    const first = Array.isArray(json) ? json[0] : json
    if (!first || typeof first !== 'object') throw new TuError('twitch', 'bad_response')
    if (gqlErrors(first).some((m) => /integrity/i.test(m))) {
      forgetIntegrity(integrity.token)
      continue
    }
    return first
  }
  throw new TuError('integrity')
}

let minting = null
let lastMintFail = ''

function forgetIntegrity(usedToken) {
  if (mem.integrity && (!usedToken || mem.integrity.token === usedToken)) {
    mem.integrity = null
    save('integrity')
  }
}

async function getIntegrity(session, opts) {
  const o = opts || {}
  await loadState()
  const cur = mem.integrity
  if (!o.force && cur && cur.fp === session.fp && cur.expiresAt - Date.now() > 60000) return cur
  if (!minting) {
    const failAt = mem.mintFail && typeof mem.mintFail.at === 'number' ? mem.mintFail.at : 0
    const backoff = o.manual ? 0 : o.auto ? LIMIT.mintBackoffAutoMs : LIMIT.mintBackoffMs
    const now = Date.now()
    if (failAt && failAt <= now && now - failAt < backoff) throw new TuError('integrity')
    startMint(session)
  }
  let got = await minting
  if (got && got.fp !== session.fp) {
    if (!minting) startMint(session)
    got = await minting
  }
  if (!got || got.fp !== session.fp) throw new TuError('integrity')
  return got
}

function startMint(session) {
  minting = mintIntegrity(session)
    .catch(() => null)
    .then((r) => {
      mem.mintFail = r ? null : { at: Date.now() }
      save('mintFail')
      return r
    })
    .finally(() => {
      minting = null
    })
}

// runs serialized inside twitch.tv: it only sees its arguments
async function pageMintIntegrity(clientId, oauthToken, deviceId) {
  if (location.hostname !== 'www.twitch.tv') return { status: -1, token: '' }
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null
  const timer = ctrl ? setTimeout(() => ctrl.abort(), 10000) : 0
  try {
    const r = await fetch('https://gql.twitch.tv/integrity', {
      method: 'POST',
      headers: { 'Client-ID': clientId, Authorization: 'OAuth ' + oauthToken, 'X-Device-Id': deviceId },
      signal: ctrl ? ctrl.signal : undefined,
    })
    let body = null
    try {
      body = await r.json()
    } catch (e) {
      body = null
    }
    return {
      status: r.status,
      token: body && typeof body.token === 'string' ? body.token : '',
      expiration: body && typeof body.expiration === 'number' ? body.expiration : 0,
    }
  } catch (e) {
    return { status: 0, token: '' }
  } finally {
    if (timer) clearTimeout(timer)
  }
}

async function runInTab(tabId, token, did) {
  try {
    const results = await api.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: pageMintIntegrity,
      args: [CLIENT_ID, token, did],
    })
    const r = results && results[0] ? results[0].result : null
    if (r && typeof r.token === 'string' && INTEGRITY_RE.test(r.token)) {
      return { token: r.token, expiration: typeof r.expiration === 'number' ? r.expiration : 0, deviceId: did }
    }
    lastMintFail = r && typeof r.status === 'number' ? 'http_' + r.status : 'empty'
  } catch (e) {
    lastMintFail = 'inject'
  }
  return { token: '' }
}

function waitForTab(tabId, ms) {
  return new Promise((resolve) => {
    let done = false
    let timer = 0
    const ready = (t) => !!t && t.status === 'complete' && isTwitchPage(t.url)
    const finish = (value) => {
      if (done) return
      done = true
      clearTimeout(timer)
      try {
        api.tabs.onUpdated.removeListener(onUpdated)
      } catch (e) {}
      try {
        api.tabs.onRemoved.removeListener(onRemoved)
      } catch (e) {}
      resolve(value)
    }
    const onUpdated = (id, info, tab) => {
      if (id === tabId && info && info.status === 'complete' && ready(tab)) finish(true)
    }
    const onRemoved = (id) => {
      if (id === tabId) finish(false)
    }
    api.tabs.onUpdated.addListener(onUpdated)
    api.tabs.onRemoved.addListener(onRemoved)
    timer = setTimeout(() => finish(false), Math.max(0, ms))
    api.tabs.get(tabId).then(
      (t) => {
        if (ready(t)) finish(true)
      },
      () => finish(false),
    )
  })
}

// without a windowId the tab could open in a private window
async function mintWindowId() {
  if (!api.windows || typeof api.windows.getAll !== 'function') return undefined
  try {
    const wins = arr(await api.windows.getAll({ windowTypes: ['normal'] })).filter((w) => w && typeof w.id === 'number' && !w.incognito)
    const w = wins.find((x) => x.focused) || wins[0]
    return w ? w.id : null
  } catch (e) {
    return null
  }
}

async function mintInTempTab(url, token, did, deadline) {
  let tab = null
  try {
    const windowId = await mintWindowId()
    if (windowId === null) throw new Error('no window')
    tab = await api.tabs.create(windowId === undefined ? { url, active: false } : { url, active: false, windowId })
  } catch (e) {
    lastMintFail = 'tab'
    return { token: '' }
  }
  if (!tab || typeof tab.id !== 'number') return { token: '' }
  mem.mintTab = { id: tab.id, at: Date.now() }
  save('mintTab')
  try {
    try {
      await api.tabs.update(tab.id, { muted: true })
    } catch (e) {}
    const loaded = await waitForTab(tab.id, Math.min(LIMIT.tabLoadMs, deadline - Date.now() - LIMIT.warmMs))
    if (!loaded) {
      lastMintFail = 'load'
      return { token: '' }
    }
    await sleep(LIMIT.warmMs)
    let r = await runInTab(tab.id, token, did)
    if (!r.token && deadline - Date.now() > 4000) {
      await sleep(2000)
      r = await runInTab(tab.id, token, did)
    }
    return r
  } finally {
    try {
      await api.tabs.remove(tab.id)
    } catch (e) {}
    if (mem.mintTab && mem.mintTab.id === tab.id) {
      mem.mintTab = null
      save('mintTab')
    }
  }
}

async function mintIntegrity(session) {
  const deadline = Date.now() + LIMIT.mintBudgetMs
  const did = await deviceId()
  lastMintFail = ''

  // Firefox: the session must not go into a page of another container
  let tabs = []
  try {
    tabs = await api.tabs.query({ url: TWITCH_WWW + '/*' })
  } catch (e) {
    tabs = []
  }
  const open = arr(tabs).filter(
    (t) =>
      t &&
      typeof t.id === 'number' &&
      t.status === 'complete' &&
      !t.discarded &&
      !t.incognito &&
      (t.cookieStoreId === undefined || t.cookieStoreId === 'firefox-default') &&
      isTwitchPage(t.url),
  )
  for (const t of open.slice(0, 2)) {
    const r = await runInTab(t.id, session.token, did)
    if (r.token) return keepIntegrity(r, session, 'tab')
  }

  // without ?tu=0 redirect.js sends this tab to the site and no token ever comes
  for (const url of [TWITCH_WWW + '/directory?tu=0', TWITCH_WWW + '/?tu=0']) {
    if (deadline - Date.now() < LIMIT.warmMs + 5000) break
    const r = await mintInTempTab(url, session.token, did, deadline)
    if (r.token) return keepIntegrity(r, session, 'temp')
  }
  return null
}

function keepIntegrity(r, session, via) {
  const now = Date.now()
  let expiresAt = typeof r.expiration === 'number' ? r.expiration : 0
  if (!(expiresAt > now + 120000)) expiresAt = now + 50 * 60000
  expiresAt = Math.min(expiresAt, now + 48 * 3600000)
  mem.integrity = { token: r.token, deviceId: r.deviceId, expiresAt, fp: session.fp, via }
  save('integrity')
  return mem.integrity
}

async function cleanupMintTab() {
  await loadState()
  if (minting) return
  const t = mem.mintTab
  if (!t || typeof t.id !== 'number') return
  try {
    const tab = await api.tabs.get(t.id)
    if (tab && !tab.active && isTwitchPage(tab.url)) await api.tabs.remove(t.id)
  } catch (e) {}
  if (mem.mintTab && mem.mintTab.id === t.id) {
    mem.mintTab = null
    save('mintTab')
  }
}

function readPoints(session, channel, fresh) {
  return cachedRead(
    session.fp + ':points:' + channel,
    LIMIT.readMs,
    async () => {
      const json = await gql({ query: Q.points, variables: { l: channel } }, session)
      const data = json.data
      if (data && data.channel === null) throw new TuError('twitch', 'channel_not_found')
      const ch = data && data.channel
      if (!ch || typeof ch !== 'object') {
        throwGqlErrors(json)
        throw new TuError('twitch', 'bad_response')
      }
      const channelId = typeof ch.id === 'string' && NUMERIC_ID_RE.test(ch.id) ? ch.id : null
      if (!channelId) throw new TuError('twitch', 'bad_response')
      if (!ch.self || typeof ch.self !== 'object') {
        throwGqlErrors(json)
        throw new TuError('no_session')
      }
      // null when the account never watched this channel
      const cp = ch.self.communityPoints
      const balance = cp && typeof cp.balance === 'number' && Number.isFinite(cp.balance) ? Math.trunc(cp.balance) : 0
      const claim = cp && cp.availableClaim
      const claimId = claim && typeof claim.id === 'string' && TWITCH_ID_RE.test(claim.id) ? claim.id : null
      return { channelId, balance, claimId }
    },
    fresh,
  )
}

function readStreaks(session) {
  return cachedRead(session.fp + ':streaks', LIMIT.streakMs, async () => {
    const json = await gql(persisted('BatchGetWatchStreaks', {}, HASH.streaks), session)
    const first = Array.isArray(json) ? json[0] : json
    const list = first && first.data ? first.data.batchGetWatchStreaks : undefined
    if (!Array.isArray(list)) {
      throwGqlErrors(first)
      throw new TuError('twitch', 'bad_response')
    }
    const out = {}
    for (const item of list) {
      const id = item && item.channel && item.channel.id
      if (typeof id === 'string' && typeof item.value === 'number' && Number.isFinite(item.value)) {
        out[id] = Math.trunc(item.value)
      }
    }
    return out
  })
}

function readPointsLook(session, channel) {
  return cachedRead('look:' + channel, LIMIT.lookMs, async () => {
    const json = await gql({ query: Q.pointsLook, variables: { l: channel } }, session, { auth: false })
    const s = json.data && json.data.channel && json.data.channel.communityPointsSettings
    const name = s && typeof s.name === 'string' && s.name.trim() ? s.name.trim().slice(0, 64) : null
    const url = s && s.image && typeof s.image.url2x === 'string' ? s.image.url2x : ''
    return { pointsName: name, pointsIconUrl: /^https:\/\/[^\s"'<>\\]{1,500}$/.test(url) ? url : null }
  }).catch(() => ({ pointsName: null, pointsIconUrl: null }))
}

function readBroadcastId(session, channel, fresh) {
  return cachedRead(
    'stream:' + channel,
    LIMIT.readMs,
    async () => {
      const json = await gql({ query: Q.stream, variables: { l: channel } }, session, { auth: false })
      const data = json.data
      if (!data || typeof data !== 'object' || data.user === undefined) {
        throwGqlErrors(json)
        throw new TuError('twitch', 'bad_response')
      }
      if (data.user === null) throw new TuError('twitch', 'channel_not_found')
      const stream = data.user.stream
      return stream && typeof stream.id === 'string' && NUMERIC_ID_RE.test(stream.id) ? stream.id : null
    },
    fresh,
  )
}

const PREDICTION_STATUSES = ['ACTIVE', 'LOCKED', 'RESOLVE_PENDING', 'RESOLVED', 'CANCELED']

function normalizeEvent(ev, listStatus) {
  if (!ev || typeof ev.id !== 'string' || !TWITCH_ID_RE.test(ev.id)) return null
  let status = typeof ev.status === 'string' ? ev.status.toUpperCase() : ''
  if (status === 'CANCEL_PENDING') status = 'CANCELED'
  if (!PREDICTION_STATUSES.includes(status)) status = listStatus
  const outcomes = arr(ev.outcomes)
    .filter((o) => o && typeof o.id === 'string' && TWITCH_ID_RE.test(o.id))
    .slice(0, 10)
    .map((o) => ({
      id: o.id,
      title: str(o.title, 200),
      color: o.color === 'BLUE' || o.color === 'PINK' ? o.color : null,
      totalPoints: int(o.totalPoints),
      totalUsers: int(o.totalUsers),
    }))
  const winner = ev.winningOutcome && typeof ev.winningOutcome.id === 'string' ? ev.winningOutcome.id : null
  return {
    id: ev.id,
    title: str(ev.title, 200),
    status,
    createdAt: str(ev.createdAt, 40),
    windowSeconds: int(ev.predictionWindowSeconds),
    winningOutcomeId: winner,
    outcomes,
  }
}

function readPredictionContext(session, channel, fresh) {
  return cachedRead(
    session.fp + ':pred:' + channel,
    LIMIT.readMs,
    async () => {
      const json = await gql(
        persisted('ChannelPointsPredictionContext', { count: 1, channelLogin: channel }, HASH.predictionContext),
        session,
      )
      const first = Array.isArray(json) ? json[0] : json
      const community = first && first.data ? first.data.community : undefined
      if (community === null) throw new TuError('twitch', 'channel_not_found')
      const chan = community && community.channel
      if (!chan || typeof chan !== 'object') {
        throwGqlErrors(first)
        throw new TuError('twitch', 'bad_response')
      }
      const active = arr(chan.activePredictionEvents)
      const locked = arr(chan.lockedPredictionEvents)
      if (active[0]) return normalizeEvent(active[0], 'ACTIVE')
      if (locked[0]) return normalizeEvent(locked[0], 'LOCKED')
      return null
    },
    fresh,
  )
}

function readPredictionSelf(session, channel, fresh) {
  return cachedRead(
    session.fp + ':predself:' + channel,
    LIMIT.readMs,
    async () => {
      const json = await gql({ query: Q.predictionSelf, variables: { l: channel } }, session)
      const chan = json.data && json.data.channel
      const out = {}
      if (!chan) return out
      for (const e of arr(chan.activePredictionEvents).concat(arr(chan.lockedPredictionEvents))) {
        if (!e || typeof e.id !== 'string') continue
        const p = e.self && e.self.prediction
        out[e.id] =
          p && typeof p.points === 'number' && p.outcome && typeof p.outcome.id === 'string'
            ? { outcomeId: p.outcome.id, points: Math.trunc(p.points) }
            : null
      }
      return out
    },
    fresh,
  )
}

function readResolved(session, channel) {
  return cachedRead('resolved:' + channel, LIMIT.readMs, async () => {
    const json = await gql({ query: Q.predictionResolved, variables: { l: channel } }, session, { auth: false })
    const conn = json.data && json.data.channel && json.data.channel.resolvedPredictionEvents
    const out = {}
    for (const edge of arr(conn && conn.edges)) {
      const n = edge && edge.node
      if (n && typeof n.id === 'string') {
        out[n.id] = n.winningOutcome && typeof n.winningOutcome.id === 'string' ? n.winningOutcome.id : null
      }
    }
    return out
  })
}

function mergeSelf(eventId, remote) {
  const local = mem.predBets[eventId]
  if (remote && typeof remote === 'object' && typeof remote.outcomeId === 'string') {
    const points = local && local.outcomeId === remote.outcomeId ? Math.max(remote.points, local.points) : remote.points
    return { outcomeId: remote.outcomeId, points }
  }
  return local ? { outcomeId: local.outcomeId, points: local.points } : null
}

function rememberPrediction(channel, event) {
  mem.predSeen[channel] = { event, at: Date.now() }
  pruneMap(mem.predSeen, 20)
  save('predSeen')
}

async function endedPrediction(session, channel) {
  const seen = mem.predSeen[channel]
  if (!seen || !seen.event || typeof seen.event.id !== 'string') return null
  const now = Date.now()
  if (!(seen.at <= now && now - seen.at < LIMIT.resolvedKeepMs)) {
    delete mem.predSeen[channel]
    save('predSeen')
    return null
  }
  const winners = await readResolved(session, channel).catch(() => null)
  if (!winners || !has(winners, seen.event.id)) return null
  const winner = winners[seen.event.id]
  return Object.assign({}, seen.event, {
    status: winner ? 'RESOLVED' : 'CANCELED',
    winningOutcomeId: winner,
    self: mergeSelf(seen.event.id, seen.event.self),
  })
}

const POLL_STATUSES = ['ACTIVE', 'COMPLETED', 'TERMINATED', 'ARCHIVED']

function normalizePoll(p) {
  if (!p || typeof p.id !== 'string' || !TWITCH_ID_RE.test(p.id)) return null
  // the site rejects a poll without a status
  let status = typeof p.status === 'string' ? p.status.toUpperCase() : 'ACTIVE'
  if (!POLL_STATUSES.includes(status)) status = 'TERMINATED'
  const choices = arr(p.choices)
    .filter((c) => c && typeof c.id === 'string' && TWITCH_ID_RE.test(c.id))
    .slice(0, 10)
    .map((c) => ({
      id: c.id,
      title: str(c.title, 200),
      votes: c.votes && typeof c.votes.total === 'number' ? int(c.votes.total) : int(c.totalVoters),
    }))
  let totalVotes = p.votes && typeof p.votes.total === 'number' ? int(p.votes.total) : null
  if (totalVotes === null && choices.length && choices.every((c) => c.votes !== null)) {
    totalVotes = choices.reduce((sum, c) => sum + c.votes, 0)
  }
  const settings = p.settings && typeof p.settings === 'object' ? p.settings : {}
  const cpv = settings.communityPointsVotes && typeof settings.communityPointsVotes === 'object' ? settings.communityPointsVotes : null
  const duration = int(p.durationSeconds)
  return {
    id: p.id,
    title: str(p.title, 300),
    status,
    startedAt: str(p.startedAt, 40),
    durationSeconds: duration !== null ? duration : int(p.duration),
    totalVotes,
    choices,
    pointsVoting: {
      enabled: cpv && typeof cpv.isEnabled === 'boolean' ? cpv.isEnabled : null,
      cost: cpv ? int(cpv.cost) : null,
    },
  }
}

function readPoll(session, channel, fresh) {
  return cachedRead(
    session.fp + ':poll:' + channel,
    LIMIT.readMs,
    async () => {
      const json = await gql(persisted('ChannelPollContext_GetViewablePoll', { login: channel }, HASH.viewablePoll), session)
      const first = Array.isArray(json) ? json[0] : json
      const data = first && first.data
      if (!data || typeof data !== 'object') {
        throwGqlErrors(first)
        throw new TuError('twitch', 'bad_response')
      }
      if (data.channel === null) throw new TuError('twitch', 'channel_not_found')
      const p = data.channel && data.channel.viewablePoll
      return p ? normalizePoll(p) : null
    },
    fresh,
  )
}

function withPollSelf(poll) {
  const local = mem.pollVotes[poll.id]
  return Object.assign({}, poll, {
    self: local ? { choiceIds: arr(local.choiceIds).slice(0, 10), votes: local.votes } : null,
  })
}

function findSpade(text) {
  const m = /"spade_url"\s*:\s*"(https:[^"]+)"/.exec(text || '')
  return m ? m[1].replace(/\\\//g, '/') : null
}

function hostMatches(url, suffixes) {
  try {
    const u = new URL(url)
    if (u.protocol !== 'https:') return false
    return suffixes.some((s) => u.hostname === s || u.hostname.endsWith('.' + s))
  } catch (e) {
    return false
  }
}

function settingsHostOk(url) {
  try {
    const u = new URL(url)
    return u.protocol === 'https:' && (u.hostname === 'static.twitchcdn.net' || u.hostname.endsWith('.twitch.tv'))
  } catch (e) {
    return false
  }
}

async function spadeUrl(channel) {
  await loadState()
  const now = Date.now()
  const s = mem.spade
  if (s && typeof s.url === 'string' && s.at <= now && now - s.at < LIMIT.spadeMs) return s.url
  const page = await fetchText(TWITCH_WWW + '/' + channel)
  let url = findSpade(page)
  if (!url) {
    const m = /(https:\/\/[^"']+?\/config\/settings\.[A-Za-z0-9]+\.js)/.exec(page)
    if (m && settingsHostOk(m[1])) url = findSpade(await fetchText(m[1]))
  }
  if (!url || !hostMatches(url, SPADE_HOST_SUFFIXES)) return null
  mem.spade = { url, at: now }
  save('spade')
  return url
}

async function sendMinuteWatched(session, channel, channelId, broadcastId) {
  const user = await sessionUser(session)
  const url = await spadeUrl(channel)
  if (!url) return false
  const payload = [
    {
      event: 'minute-watched',
      properties: {
        channel_id: channelId,
        broadcast_id: broadcastId,
        channel,
        user_id: Number(user.userId),
        player: 'site',
        live: true,
      },
    },
  ]
  try {
    await fetchWith(
      url,
      {
        method: 'POST',
        mode: 'no-cors',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'data=' + encodeURIComponent(base64Utf8(JSON.stringify(payload))),
      },
      () => null,
    )
    return true
  } catch (e) {
    mem.spade = null
    save('spade')
    return false
  }
}

async function opStatus(settings) {
  // the session is part of the key, or the previous account would be returned
  const s = await readSession()
  const key = 'status:' + (s ? s.fp : '-') + ':' + settings.autoClaim + ':' + settings.allowSpend
  return cachedRead(key, LIMIT.readMs, async () => {
    let session = null
    if (s) {
      try {
        const u = await sessionUser(s)
        session = { login: u.login, userId: u.userId }
      } catch (e) {
        if (!(e instanceof TuError) || e.code !== 'no_session') throw e
      }
    }
    return { enabled: true, session, settings: { autoClaim: settings.autoClaim, allowSpend: settings.allowSpend } }
  })
}

async function opPointsGet(args, session) {
  const [pts, look, streaks] = await Promise.all([
    readPoints(session, args.channel),
    readPointsLook(session, args.channel),
    readStreaks(session).catch(() => null),
  ])
  return {
    channelId: pts.channelId,
    balance: pts.balance,
    claimAvailable: !!pts.claimId,
    pointsName: look.pointsName,
    pointsIconUrl: look.pointsIconUrl,
    watchStreak: streaks ? (has(streaks, pts.channelId) ? streaks[pts.channelId] : 0) : null,
  }
}

async function claimChest(session, channel, pts, auto) {
  const body = persisted('ClaimCommunityPoints', { input: { channelID: pts.channelId, claimID: pts.claimId } }, HASH.claim)
  const res = await mutation(body, session, { auto })
  const claim = res.data && res.data.claimCommunityPoints
  if (!claim || typeof claim !== 'object') {
    throwGqlErrors(res)
    throw new TuError('twitch', 'bad_response')
  }
  if (claim.error && claim.error.code) throw new TuError('twitch', safeCode(claim.error.code))
  invalidate(session, channel, ['points'])
  delete mem.claimFails[pts.claimId]
  if (typeof claim.currentPoints === 'number' && Number.isFinite(claim.currentPoints)) {
    const gained = claim.currentPoints - pts.balance
    return { claimed: gained > 0 ? gained : null, balance: Math.trunc(claim.currentPoints) }
  }
  // Twitch does not always return the balance
  const after = await readPoints(session, channel, true).catch(() => null)
  if (!after) return { claimed: null, balance: pts.balance }
  const gained = after.balance - pts.balance
  return { claimed: gained > 0 ? gained : null, balance: after.balance }
}

async function opPointsClaim(args, session) {
  const pts = await readPoints(session, args.channel, true)
  if (!pts.claimId) throw new TuError('no_claim')
  return claimChest(session, args.channel, pts, false)
}

// a chest announced by Hermes is only claimed for a channel watched on the site
const watchedAt = new Map()
const WATCHED_MS = 3 * 60000
function noteWatched(channelId) {
  if (!channelId) return
  const now = Date.now()
  watchedAt.set(String(channelId), now)
  for (const [id, at] of watchedAt) if (now - at > WATCHED_MS) watchedAt.delete(id)
}

const CLAIM_FAILS_MAX = 50

async function opWatchBeat(args, session, settings) {
  const channel = args.channel
  const [pts, broadcastId] = await Promise.all([readPoints(session, channel), readBroadcastId(session, channel, true)])
  if (!broadcastId) return { live: false, balance: pts.balance, claimed: null }
  noteWatched(pts.channelId)
  await sendMinuteWatched(session, channel, pts.channelId, broadcastId).catch(() => false)
  let claimed = null
  let balance = pts.balance
  const fails = pts.claimId ? mem.claimFails[pts.claimId] : null
  if (settings.autoClaim && pts.claimId && !(fails && fails.n >= 3) && takeSlot('claimAuto', LIMIT.claimMs)) {
    try {
      const r = await claimChest(session, channel, pts, true)
      claimed = r.claimed
      balance = r.balance
    } catch (e) {
      if (e instanceof TuError && e.code === 'no_session') throw e
      mem.claimFails[pts.claimId] = { n: ((fails && fails.n) || 0) + 1, at: Date.now() }
      pruneMap(mem.claimFails, CLAIM_FAILS_MAX)
    }
    save('claimFails')
  }
  return { live: true, balance, claimed }
}

async function opPredictionsGet(args, session) {
  const channel = args.channel
  const [pts, ev] = await Promise.all([readPoints(session, channel), readPredictionContext(session, channel)])
  let event = null
  if (ev) {
    const selfMap = await readPredictionSelf(session, channel).catch(() => null)
    event = Object.assign({}, ev, { self: mergeSelf(ev.id, selfMap ? selfMap[ev.id] : null) })
    rememberPrediction(channel, event)
  } else {
    event = await endedPrediction(session, channel)
  }
  return { balance: pts.balance, event }
}

async function opPredictionsBet(args, session) {
  const channel = args.channel
  const sendBy = Date.now() + LIMIT.spendSendMs
  const [pts, ev, selfMap] = await Promise.all([
    readPoints(session, channel, true),
    readPredictionContext(session, channel, true),
    readPredictionSelf(session, channel, true).catch(() => null),
  ])
  if (!ev || ev.id !== args.eventId) throw new TuError('bad_args', 'eventId')
  if (ev.status !== 'ACTIVE') throw new TuError('bad_args', 'not_active')
  if (!ev.outcomes.some((o) => o.id === args.outcomeId)) throw new TuError('bad_args', 'outcomeId')
  if (args.points > pts.balance) throw new TuError('bad_args', 'points')
  const mine = mergeSelf(ev.id, selfMap ? selfMap[ev.id] : null)
  if (mine && mine.outcomeId !== args.outcomeId) throw new TuError('bad_args', 'other_outcome')

  const input = { eventID: ev.id, outcomeID: args.outcomeId, points: args.points, transactionID: hex32() }
  const res = await mutation(persisted('MakePrediction', { input }, HASH.makePrediction), session, { sendBy })
  const made = res.data && res.data.makePrediction
  if (!made || typeof made !== 'object') {
    throwGqlErrors(res)
    throw new TuError('twitch', 'bad_response')
  }
  if (made.error && made.error.code) throw new TuError('twitch', safeCode(made.error.code))

  const total = (mine && mine.outcomeId === args.outcomeId ? mine.points : 0) + args.points
  mem.predBets[ev.id] = { outcomeId: args.outcomeId, points: total, at: Date.now() }
  pruneMap(mem.predBets, 50)
  save('predBets')
  invalidate(session, channel, ['points', 'pred', 'predself'])
  const after = Date.now() <= sendBy ? await readPoints(session, channel, true).catch(() => null) : null
  const expected = pts.balance - args.points
  const balance = after ? Math.min(after.balance, expected) : expected
  return { balance: Math.max(0, balance), self: { outcomeId: args.outcomeId, points: total } }
}

async function opPollsGet(args, session) {
  const poll = await readPoll(session, args.channel)
  return { poll: poll ? withPollSelf(poll) : null }
}

async function opPollsVote(args, session) {
  const channel = args.channel
  const sendBy = Date.now() + LIMIT.spendSendMs
  const [user, poll] = await Promise.all([sessionUser(session), readPoll(session, channel, true)])
  if (!poll || poll.id !== args.pollId) throw new TuError('bad_args', 'pollId')
  if (poll.status !== 'ACTIVE') throw new TuError('bad_args', 'not_active')
  if (!poll.choices.some((c) => c.id === args.choiceId)) throw new TuError('bad_args', 'choiceId')

  let tokens = null
  if (args.withPoints) {
    const cost = poll.pointsVoting.cost
    if (poll.pointsVoting.enabled !== true || !(typeof cost === 'number' && cost > 0)) {
      throw new TuError('bad_args', 'withPoints')
    }
    const pts = await readPoints(session, channel, true)
    if (cost > pts.balance) throw new TuError('bad_args', 'points')
    tokens = { bits: 0, channelPoints: cost }
  }
  const input = { pollID: poll.id, choiceID: args.choiceId, userID: user.userId, voteID: hex32(), tokens }
  const res = await mutation(persisted('ChannelPollContext_VoteInPoll', { input }, HASH.voteInPoll), session, { sendBy })
  const vote = res.data && res.data.voteInPoll
  if (!vote || gqlErrors(res).length) {
    throwGqlErrors(res)
    throw new TuError('twitch', 'bad_response')
  }
  if (typeof vote === 'object' && vote.error && vote.error.code) throw new TuError('twitch', safeCode(vote.error.code))

  const rec = mem.pollVotes[poll.id] || { choiceIds: [], votes: 0 }
  rec.choiceIds = arr(rec.choiceIds)
  if (!rec.choiceIds.includes(args.choiceId)) rec.choiceIds.push(args.choiceId)
  rec.votes = (typeof rec.votes === 'number' ? rec.votes : 0) + 1
  rec.at = Date.now()
  mem.pollVotes[poll.id] = rec
  pruneMap(mem.pollVotes, 50)
  save('pollVotes')
  invalidate(session, channel, args.withPoints ? ['poll', 'points'] : ['poll'])
  const fresh = Date.now() <= sendBy ? await readPoll(session, channel, true).catch(() => null) : null
  return { poll: withPollSelf(fresh && fresh.id === poll.id ? fresh : poll) }
}

// Twitch may not know this hash: the same mutation is then sent in plain
async function opRaidJoin(args, session) {
  const input = { raidID: args.raidId }
  let res = await mutation(persisted('JoinRaid', { input }, HASH.joinRaid), session)
  if (gqlErrors(res).some((m) => /PersistedQueryNotFound/i.test(m))) {
    res = await mutation([{ operationName: 'JoinRaid', query: Q.joinRaid, variables: { input } }], session)
  }
  if (gqlErrors(res).length) throwGqlErrors(res)
  const data = res.data
  if (!data || typeof data !== 'object' || data.joinRaid === undefined) throw new TuError('twitch', 'bad_response')
  const join = data.joinRaid
  if (join && typeof join === 'object' && join.error && join.error.code) throw new TuError('twitch', safeCode(join.error.code))
  return { joined: !!join }
}

function rememberRaid(key, res) {
  const msg = res.ok ? '' : String(res.error.message || '')
  const lasting = res.ok || (res.error.code === 'twitch' && msg !== 'network' && msg !== 'bad_response' && !msg.startsWith('http_'))
  if (lasting) {
    mem.raidJoins[key] = { res, at: Date.now() }
    pruneMap(mem.raidJoins, 20)
    save('raidJoins')
  }
  return res
}

function httpsUrl(v) {
  return typeof v === 'string' && /^https:\/\/[^\s"'<>\\]{1,800}$/.test(v) ? v : null
}

function cachedIntegrity(session) {
  const cur = mem.integrity
  return cur && cur.fp === session.fp && cur.expiresAt - Date.now() > 60000 ? cur : null
}

function normalizeCampaign(c) {
  if (!c || typeof c.id !== 'string' || !TWITCH_ID_RE.test(c.id)) return null
  const drops = arr(c.timeBasedDrops)
    .filter((d) => d && typeof d.id === 'string' && TWITCH_ID_RE.test(d.id))
    .slice(0, 50)
    .map((d) => {
      const me = d.self && typeof d.self === 'object' ? d.self : null
      const edge = arr(d.benefitEdges)[0]
      const benefit = edge && edge.benefit && typeof edge.benefit === 'object' ? edge.benefit : null
      const required = int(d.requiredMinutesWatched)
      const current = me ? int(me.currentMinutesWatched) : null
      const claimed = !!me && me.isClaimed === true
      const instance = me && typeof me.dropInstanceID === 'string' && DROP_INSTANCE_RE.test(me.dropInstanceID) ? me.dropInstanceID : null
      const canClaim = !claimed && instance !== null && (current || 0) >= (required || 0)
      return {
        id: d.id,
        name: str(benefit && benefit.name, 200) || str(d.name, 200),
        imageUrl: httpsUrl(benefit && benefit.imageAssetURL),
        requiredMinutes: required !== null ? required : 0,
        currentMinutes: current !== null ? current : 0,
        claimed,
        dropInstanceId: canClaim ? instance : null,
      }
    })
  const link = typeof c.accountLinkURL === 'string' ? c.accountLinkURL : ''
  const connected = c.self && typeof c.self.isAccountConnected === 'boolean' ? c.self.isAccountConnected : true
  return {
    campaign: {
      id: c.id,
      name: str(c.name, 200),
      gameName: c.game && typeof c.game === 'object' ? str(c.game.displayName, 200) : null,
      endsAt: str(c.endAt, 40),
      drops,
    },
    needsLink: !connected && !link.includes('twitch.tv'),
    linkUrl: httpsUrl(link),
    gameBoxArt: c.game && typeof c.game === 'object' ? httpsUrl(c.game.boxArtURL) : null,
    startsAt: str(c.startAt, 40),
  }
}

function readDropsChannel(session, channel) {
  return cachedRead('dropsch:' + channel, LIMIT.dropsChannelMs, async () => {
    const json = await gql({ query: Q.dropsChannel, variables: { l: channel } }, session, { auth: false })
    const data = json.data
    if (!data || typeof data !== 'object') {
      throwGqlErrors(json)
      throw new TuError('twitch', 'bad_response')
    }
    const user = data.user
    if (!user || typeof user.id !== 'string' || !NUMERIC_ID_RE.test(user.id)) return { channelId: null, campaignIds: [] }
    const list = user.channel && Array.isArray(user.channel.viewerDropCampaigns) ? user.channel.viewerDropCampaigns : []
    const campaignIds = list.map((c) => c && c.id).filter((id) => typeof id === 'string' && TWITCH_ID_RE.test(id))
    return { channelId: user.id, campaignIds }
  })
}

function readDropsInventory(session, fresh) {
  return cachedRead(
    session.fp + ':dropsinv',
    LIMIT.inventoryMs,
    async () => {
      const json = await gql({ query: Q.dropsInventory }, session)
      const user = json.data && json.data.currentUser
      const inventory = user && user.inventory
      if (!user || typeof user !== 'object') {
        throwGqlErrors(json)
        throw new TuError(json.data && json.data.currentUser === null ? 'no_session' : 'twitch', 'bad_response')
      }
      return arr(inventory && inventory.dropCampaignsInProgress)
        .map(normalizeCampaign)
        .filter(Boolean)
    },
    fresh,
  )
}

// a read never opens a tab: it only uses an integrity token already kept
function readDropsDashboard(session) {
  const it = cachedIntegrity(session)
  return cachedRead(session.fp + ':dropsdash:' + (it ? 'it' : 'none'), LIMIT.lookMs, async () => {
    const body = { query: Q.dropsDashboard }
    let json = await gql(body, session)
    if (gqlErrors(json).some((m) => /integrity/i.test(m))) {
      if (!it) return null
      json = await gql(body, session, { integrity: it })
    }
    const user = json.data && json.data.currentUser
    if (!user || !Array.isArray(user.dropCampaigns)) {
      throwGqlErrors(json)
      throw new TuError('twitch', 'bad_response')
    }
    return user.dropCampaigns.map(normalizeCampaign).filter(Boolean)
  })
}

function readDropSession(session, channelId) {
  return cachedRead(session.fp + ':dropsess:' + channelId, LIMIT.readMs, async () => {
    const json = await gql({ query: Q.dropsSession, variables: { c: channelId } }, session)
    const s = json.data && json.data.currentUser && json.data.currentUser.dropCurrentSession
    if (!s || typeof s.dropID !== 'string') return null
    return { dropId: s.dropID, currentMinutes: int(s.currentMinutesWatched) }
  })
}

async function opDropsGet(args, session) {
  const ch = await readDropsChannel(session, args.channel)
  if (!ch.campaignIds.length) return { channelHasDrops: false, campaigns: [] }
  const [inventory, current] = await Promise.all([
    readDropsInventory(session),
    ch.channelId ? readDropSession(session, ch.channelId).catch(() => null) : null,
  ])
  const wanted = ch.campaignIds
  const found = inventory.filter((c) => wanted.includes(c.campaign.id))
  const missing = wanted.filter((id) => !found.some((c) => c.campaign.id === id))
  let extra = []
  if (missing.length) {
    const dashboard = (await readDropsDashboard(session).catch(() => null)) || []
    extra = dashboard.filter((c) => missing.includes(c.campaign.id))
  }
  const campaigns = found.concat(extra).map((c) => {
    const campaign = Object.assign({}, c.campaign)
    // the game account has to be linked first, claiming now could lose the reward
    if (c.needsLink) {
      campaign.drops = campaign.drops.map((d) => (d.dropInstanceId ? Object.assign({}, d, { dropInstanceId: null }) : d))
      campaign.needsLink = true
      campaign.linkUrl = c.linkUrl
    }
    if (current && current.currentMinutes !== null) {
      campaign.drops = campaign.drops.map((d) =>
        d.id === current.dropId && current.currentMinutes > d.currentMinutes
          ? Object.assign({}, d, { currentMinutes: current.currentMinutes })
          : d,
      )
    }
    return campaign
  })
  campaigns.sort((a, b) => (Date.parse(a.endsAt || '') || Infinity) - (Date.parse(b.endsAt || '') || Infinity))
  return { channelHasDrops: true, campaigns }
}

async function claimDrop(session, dropInstanceId, auto) {
  const body = persisted('DropsPage_ClaimDropRewards', { input: { dropInstanceID: dropInstanceId } }, HASH.dropsClaim)
  const res = await mutation(body, session, { auto })
  if (gqlErrors(res).length) throwGqlErrors(res)
  readCache.delete(session.fp + ':dropsinv')
  const out = res.data && res.data.claimDropRewards
  const status = out && typeof out.status === 'string' ? out.status : null
  if (status === 'ELIGIBLE_FOR_ALL' || status === 'DROP_INSTANCE_ALREADY_CLAIMED') return true
  if (status) throw new TuError('twitch', safeCode(status))
  return false
}

async function opDropsClaim(args, session) {
  return { claimed: await claimDrop(session, args.dropInstanceId, false) }
}

async function accountPlaybackToken(session, channel) {
  const body = { query: Q.playbackToken, variables: { l: channel } }
  let json = await sameRouteAsPlaylists(() => gql(body, session))
  for (let tries = 0; tries < 2 && gqlErrors(json).some((m) => /integrity/i.test(m)); tries++) {
    let it
    try {
      it = await getIntegrity(session, { force: tries > 0, auto: true })
    } catch (e) {
      return null
    }
    json = await sameRouteAsPlaylists(() => gql(body, session, { integrity: it }))
  }
  const pat = json.data && json.data.streamPlaybackAccessToken
  if (!pat || typeof pat.value !== 'string' || typeof pat.signature !== 'string') return null
  if (!/"user_id":\d/.test(pat.value)) return null
  // a channel can refuse Turbo, so `turbo` alone does not mean ad-free
  let forbidden = false
  let adFree = false
  let subscriber = false
  try {
    const v = JSON.parse(pat.value)
    forbidden = !!(v && v.authorization && v.authorization.forbidden === true)
    adFree = !!v && (v.hide_ads === true || v.show_ads === false)
    subscriber = !!v && v.subscriber === true
  } catch (e) {
    forbidden = false
  }
  return { value: pat.value, signature: pat.signature, forbidden, adFree, subscriber }
}

function hlsUrl(url) {
  return hostMatches(url, ['hls.ttvnw.net'])
}

function variantUrl(url) {
  return hostMatches(url, VARIANT_HOST_SUFFIXES)
}

async function lowestVariant(session, channel) {
  const pat = await accountPlaybackToken(session, channel)
  if (!pat) return null
  const params = new URLSearchParams({ allow_source: 'true', allow_audio_only: 'true', sig: pat.signature, token: pat.value })
  const master = 'https://usher.ttvnw.net/api/channel/hls/' + channel + '.m3u8?' + params.toString()
  const { status, body } = await fetchWith(master, { method: 'GET' }, (res) => res.text())
  if (status !== 200 || typeof body !== 'string') return null
  const lines = body.split('\n')
  let last = null
  for (let i = 0; i + 1 < lines.length; i++) {
    if (lines[i].startsWith('#EXT-X-STREAM-INF')) last = lines[i + 1].trim()
  }
  if (!last) return null
  let url
  try {
    url = new URL(last, master).href
  } catch (e) {
    return null
  }
  return variantUrl(url) ? url : null
}

async function pollVariant(st) {
  let res
  try {
    res = await fetchWith(st.variant, { method: 'GET' }, (r) => r.text())
  } catch (e) {
    return 'ok'
  }
  if (res.status === 404) return 'offline'
  if (res.status !== 200 || typeof res.body !== 'string') return 'expired'
  const lines = res.body.split('\n')
  const fresh = []
  for (let i = 0; i + 1 < lines.length; i++) {
    if (!lines[i].startsWith('#EXTINF')) continue
    const uri = lines[i + 1].trim()
    if (!uri || uri.startsWith('#') || st.seen.includes(uri)) continue
    st.seen.push(uri)
    let url
    try {
      url = new URL(uri, st.variant).href
    } catch (e) {
      continue
    }
    if (hlsUrl(url)) fresh.push(url)
  }
  if (st.seen.length > 64) st.seen.splice(0, st.seen.length - 64)
  for (const url of fresh) {
    let r
    try {
      r = await fetchWith(url, { method: 'HEAD' }, () => null)
    } catch (e) {
      continue
    }
    if (r.status === 401 || r.status === 403) return 'expired'
  }
  return 'ok'
}

let dropsClaiming = null

function autoClaimDrops(session, channel) {
  if (dropsClaiming) return dropsClaiming
  dropsClaiming = (async () => {
    const inventory = await readDropsInventory(session, true).catch(() => [])
    const names = []
    all: for (const c of inventory) {
      if (c.needsLink) continue
      for (const d of c.campaign.drops) {
        if (!d.dropInstanceId) continue
        const fails = mem.claimFails[d.dropInstanceId]
        if (fails && fails.n >= 3) continue
        let ok = false
        try {
          ok = await claimDrop(session, d.dropInstanceId, true)
        } catch (e) {
          if (e instanceof TuError && (e.code === 'no_session' || e.code === 'integrity')) break all
        }
        if (ok) names.push(d.name || d.id)
        else {
          // a refusal without an error counts too, or it is retried forever
          mem.claimFails[d.dropInstanceId] = { n: ((fails && fails.n) || 0) + 1, at: Date.now() }
          pruneMap(mem.claimFails, CLAIM_FAILS_MAX)
          save('claimFails')
        }
      }
    }
    if (names.length) {
      for (const st of Object.values(mem.dropPulse)) {
        if (st && st.fp === session.fp) st.claimed = arr(st.claimed).concat(names).slice(-20)
      }
      save('dropPulse')
    }
  })()
    .catch(() => {})
    .finally(() => {
      dropsClaiming = null
    })
  return dropsClaiming
}

function pulseState(channel, fp) {
  let st = mem.dropPulse[channel]
  if (!st || st.fp !== fp) {
    st = { fp, variant: null, seen: [], offlineHits: 0, failures: 0, refusals: 0, retryAt: 0, inventoryAt: 0, claimed: [] }
    mem.dropPulse[channel] = st
  }
  st.at = Date.now()
  pruneMap(mem.dropPulse, 6)
  return st
}

function takeClaimedNames(st) {
  const names = arr(st.claimed)
    .filter((n) => typeof n === 'string')
    .map((n) => n.slice(0, 200))
  st.claimed = []
  return names
}

async function opDropsPulse(args, session, settings) {
  const channel = args.channel
  const ch = await readDropsChannel(session, channel)
  if (!ch.campaignIds.length) {
    delete mem.dropPulse[channel]
    save('dropPulse')
    return { active: false, claimed: [] }
  }
  const st = pulseState(channel, session.fp)
  const now = Date.now()
  let active = false
  if (!st.variant && !(st.retryAt && now < st.retryAt)) {
    const variant = await lowestVariant(session, channel).catch((e) => {
      if (e instanceof TuError && e.code === 'no_session') throw e
      return null
    })
    if (!variant && st.offlineHits > 0) st.offlineHits++
    else st.failures = variant ? 0 : st.failures + 1
    st.variant = variant
    st.retryAt = st.failures > 2 || st.refusals > 2 ? now + LIMIT.pulseRetryMs : 0
  }
  if (st.variant) {
    const r = await pollVariant(st)
    if (r === 'ok') {
      st.offlineHits = 0
      st.refusals = 0
      active = true
    } else if (r === 'expired') {
      // the playback token lasts about 20 minutes
      st.variant = null
      st.refusals++
    } else {
      // a 404 can also be a changed variant or a short drop
      st.variant = null
      st.offlineHits++
    }
  }
  if (st.offlineHits >= 3) {
    const names = takeClaimedNames(st)
    delete mem.dropPulse[channel]
    save('dropPulse')
    return { active: false, claimed: names }
  }
  let claiming = null
  if (settings.autoClaim && now - (st.inventoryAt || 0) >= LIMIT.pulseInventoryMs) {
    st.inventoryAt = now
    claiming = autoClaimDrops(session, channel)
  } else if (dropsClaiming) {
    claiming = dropsClaiming
  }
  save('dropPulse')
  if (claiming) await Promise.race([claiming, sleep(LIMIT.pulseClaimWaitMs)])
  const cur = mem.dropPulse[channel] || st
  const claimed = takeClaimedNames(cur)
  save('dropPulse')
  return { active, claimed }
}

// Twitch only gives more than 1080p to an account's playback token

function m3u8Attrs(text) {
  const out = {}
  const re = /([A-Z0-9-]+)=("[^"\r\n]*"|[^,\r\n]*)/g
  let m
  while ((m = re.exec(text))) {
    if (!has(out, m[1])) out[m[1]] = m[2].startsWith('"') ? m[2].slice(1, -1) : m[2]
  }
  return out
}

function variantLabel(a, groupName, height, fps) {
  const clean = (s) => (typeof s === 'string' ? s.replace(/\s*\(source\)\s*$/i, '').trim() : '')
  for (const raw of [a.VIDEO, a['STABLE-VARIANT-ID'], a['IVS-NAME'], groupName]) {
    const s = clean(raw)
    if (s !== 'chunked' && /^[A-Za-z0-9_.-]{1,24}$/.test(s)) return s
  }
  if (height > 0) return height + 'p' + (fps >= 1 ? Math.round(fps) : '')
  return 'audio_only'
}

function parseHqMaster(text, base) {
  const lines = text.split('\n').map((l) => l.trim())
  const groupNames = {}
  const sourceGroups = new Set()
  for (const l of lines) {
    if (!l.startsWith('#EXT-X-MEDIA:')) continue
    const a = m3u8Attrs(l.slice(13))
    if (a.TYPE !== 'VIDEO' || !a['GROUP-ID']) continue
    groupNames[a['GROUP-ID']] = a.NAME || ''
    if (/\(source\)/i.test(a.NAME || '')) sourceGroups.add(a['GROUP-ID'])
  }
  const ivsSources = lines.filter((l) => {
    if (!l.startsWith('#EXT-X-STREAM-INF:')) return false
    const a = m3u8Attrs(l.slice(18))
    return a['IVS-VARIANT-SOURCE'] === 'source' && !!a.RESOLUTION
  }).length
  const out = []
  for (let i = 0; i < lines.length && out.length < 20; i++) {
    if (!lines[i].startsWith('#EXT-X-STREAM-INF:')) continue
    const a = m3u8Attrs(lines[i].slice(18))
    let uri = ''
    for (let j = i + 1; j < lines.length; j++) {
      if (!lines[j] || lines[j].startsWith('#EXT-X-STREAM-INF:')) break
      if (!lines[j].startsWith('#')) {
        uri = lines[j]
        break
      }
    }
    let url = null
    try {
      url = uri ? new URL(uri, base).href : null
    } catch (e) {
      url = null
    }
    const codecs = /^[A-Za-z0-9.,]{1,120}$/.test(a.CODECS || '') ? a.CODECS : ''
    if (!url || !variantUrl(url) || !codecs) continue
    const size = /^(\d{1,5})x(\d{1,5})$/.exec(a.RESOLUTION || '')
    const width = size ? Number(size[1]) : 0
    const height = size ? Number(size[2]) : 0
    const rate = Number(a['FRAME-RATE'])
    const fps = Number.isFinite(rate) && rate > 0 && rate <= 300 ? Math.round(rate * 1000) / 1000 : 0
    const bandwidth = /^\d{1,10}$/.test(a.BANDWIDTH || '') ? Number(a.BANDWIDTH) : 0
    const group = a.VIDEO || ''
    const source =
      group === 'chunked' || sourceGroups.has(group) || (ivsSources === 1 && a['IVS-VARIANT-SOURCE'] === 'source' && height > 0)
    out.push({ url, name: variantLabel(a, groupNames[group], height, fps), source, width, height, fps, bandwidth, codecs })
  }
  return out
}

// a relative address could give the page part of the signed one
function segmentUrl(uri) {
  if (typeof uri !== 'string' || !/^https:\/\//i.test(uri)) return null
  let u
  try {
    u = new URL(uri)
  } catch (e) {
    return null
  }
  const host = u.hostname
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return null
  if (!SEGMENT_HOST_SUFFIXES.some((s) => host === s || host.endsWith('.' + s))) return null
  if (host === 'usher.ttvnw.net' || host === 'playlist.ttvnw.net' || host.endsWith('.playlist.ttvnw.net')) return null
  if (/\/(playlist|trigger|api)\//i.test(u.pathname) || /\.m3u8$/i.test(u.pathname)) return null
  if (/[?&](sig|token|nauth|nauthsig)=/i.test(u.search)) return null
  const href = u.href
  return href.length <= 4000 && !/[\s"]/.test(href) ? href : null
}

// Twitch's own attributes carry signed addresses, so they stay here
function adDateRange(value) {
  const a = m3u8Attrs(value)
  if (a.CLASS !== 'twitch-stitched-ad') return null
  if (!/^[A-Za-z0-9_.:-]{1,100}$/.test(a.ID || '') || !M3U8_DATE_RE.test(a['START-DATE'] || '')) return null
  let s = '#EXT-X-DATERANGE:ID="' + a.ID + '",CLASS="twitch-stitched-ad",START-DATE="' + a['START-DATE'] + '"'
  if (M3U8_DATE_RE.test(a['END-DATE'] || '')) s += ',END-DATE="' + a['END-DATE'] + '"'
  if (M3U8_DECIMAL_RE.test(a.DURATION || '')) s += ',DURATION=' + a.DURATION
  if (M3U8_DECIMAL_RE.test(a['PLANNED-DURATION'] || '')) s += ',PLANNED-DURATION=' + a['PLANNED-DURATION']
  return s
}

// a refused segment becomes a gap, so the next ones keep their numbers
function cleanMediaPlaylist(text) {
  const lines = text.split('\n')
  if (!lines.length || lines[0].trim() !== '#EXTM3U') return null
  const out = ['#EXTM3U']
  let gaps = 0
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim()
    if (!line) continue
    if (!line.startsWith('#')) {
      const url = segmentUrl(line)
      if (url) out.push(url)
      else out.push('#EXT-X-GAP', 'https://gap.invalid/' + ++gaps + '.ts')
      continue
    }
    const colon = line.indexOf(':')
    const tag = colon < 0 ? line : line.slice(0, colon)
    const value = colon < 0 ? '' : line.slice(colon + 1)
    switch (tag) {
      case '#EXT-X-VERSION':
      case '#EXT-X-TARGETDURATION':
      case '#EXT-X-MEDIA-SEQUENCE':
      case '#EXT-X-DISCONTINUITY-SEQUENCE':
        if (!/^\d{1,12}$/.test(value)) return null
        out.push(tag + ':' + value)
        break
      case '#EXT-X-PLAYLIST-TYPE':
        if (value === 'EVENT' || value === 'VOD') out.push(tag + ':' + value)
        break
      case '#EXT-X-INDEPENDENT-SEGMENTS':
      case '#EXT-X-DISCONTINUITY':
      case '#EXT-X-GAP':
      case '#EXT-X-ENDLIST':
        out.push(tag)
        break
      case '#EXT-X-PROGRAM-DATE-TIME':
        if (M3U8_DATE_RE.test(value)) out.push(tag + ':' + value)
        break
      case '#EXTINF': {
        const m = /^(\d{1,7}(?:\.\d{1,6})?)\s*(?:,(.*))?$/.exec(value)
        if (!m) return null
        const title = m[2] && /^[A-Za-z0-9 _.|:-]{1,64}$/.test(m[2]) ? m[2] : ''
        out.push('#EXTINF:' + m[1] + ',' + title)
        break
      }
      case '#EXT-X-BYTERANGE':
        if (!/^\d{1,12}(@\d{1,12})?$/.test(value)) return null
        out.push(tag + ':' + value)
        break
      case '#EXT-X-MAP': {
        const a = m3u8Attrs(value)
        const url = a.URI ? segmentUrl(a.URI) : null
        if (!url) return null
        const range = /^\d{1,12}(@\d{1,12})?$/.test(a.BYTERANGE || '') ? ',BYTERANGE="' + a.BYTERANGE + '"' : ''
        out.push('#EXT-X-MAP:URI="' + url + '"' + range)
        break
      }
      case '#EXT-X-KEY':
        if (m3u8Attrs(value).METHOD !== 'NONE') return null
        break
      case '#EXT-X-TWITCH-PREFETCH': {
        const url = segmentUrl(value)
        if (url) out.push(tag + ':' + url)
        break
      }
      case '#EXT-X-DATERANGE': {
        const range = adDateRange(value)
        if (range) out.push(range)
        break
      }
      default:
        break
    }
  }
  return out.join('\n') + '\n'
}

function opHqMaster(args, session) {
  const channel = args.channel
  const codecs = args.codecs.join(',')
  return cachedRead(session.fp + ':hqmaster:' + channel + ':' + codecs, LIMIT.hqMasterMs, async () => {
    const pat = await accountPlaybackToken(session, channel)
    if (!pat) throw new TuError('twitch', 'playback_token')
    if (pat.forbidden) throw new TuError('twitch', 'forbidden')
    const params = new URLSearchParams({
      allow_source: 'true',
      allow_audio_only: 'true',
      allow_spectre: 'true',
      fast_bread: 'true',
      player_backend: 'mediaplayer',
      playlist_include_framerate: 'true',
      segment_preference: '4',
      supported_codecs: codecs,
      sig: pat.signature,
      token: pat.value,
    })
    const master = 'https://usher.ttvnw.net/api/channel/hls/' + channel + '.m3u8?' + params.toString()
    const { status, body } = await fetchWith(master, { method: 'GET' }, (res) => res.text())
    if (status === 404) throw new TuError('offline')
    if (status !== 200 || typeof body !== 'string') throw new TuError('twitch', 'http_' + status)
    const variants = parseHqMaster(body.slice(0, LIMIT.hqMasterBytes), master)
    if (!variants.length) throw new TuError('twitch', 'bad_response')
    await loadState()
    const now = Date.now()
    for (const k of Object.keys(mem.hq)) {
      const v = mem.hq[k]
      if (!v || typeof v.at !== 'number' || v.at > now || now - v.at >= LIMIT.hqKeepMs) delete mem.hq[k]
    }
    const out = []
    for (const v of variants) {
      const id = randomId(22)
      mem.hq[id] = { url: v.url, fp: session.fp, channel, at: now }
      out.push({
        id,
        name: v.name,
        source: v.source,
        width: v.width,
        height: v.height,
        fps: v.fps,
        bandwidth: v.bandwidth,
        codecs: v.codecs,
      })
    }
    pruneMap(mem.hq, LIMIT.hqMax, (v) => v && (v.used || v.at))
    save('hq')
    return { variants: out, account: { adFree: pat.adFree === true, subscriber: pat.subscriber === true } }
  })
}

async function opHqPlaylist(args, session) {
  await loadState()
  const v = mem.hq[args.id]
  const now = Date.now()
  const proxied = isProxyVariant(v)
  if (
    !v ||
    typeof v.url !== 'string' ||
    (!proxied && (!session || v.fp !== session.fp)) ||
    typeof v.at !== 'number' ||
    v.at > now ||
    now - v.at >= LIMIT.hqKeepMs ||
    !variantUrl(v.url)
  ) {
    throw new TuError('bad_args', 'expired')
  }
  // pruning keeps the variants still being read
  v.used = now
  const playlist = await cachedRead('hqpl:' + args.id, LIMIT.hqPlaylistMs, async () => {
    const read = () => fetchWith(v.url, { method: 'GET' }, (res) => res.text())
    const { status, body } = proxied ? await viaProxy(v.slot, { url: v.url }, read) : await read()
    if (status === 404) throw new TuError('offline')
    if (status !== 200 || typeof body !== 'string') throw new TuError('twitch', 'http_' + status)
    const text = cleanMediaPlaylist(body.slice(0, LIMIT.hqPlaylistBytes))
    if (!text) throw new TuError('twitch', 'bad_response')
    return text
  })
  return { playlist }
}

function proxyEndpoint(raw) {
  let v = typeof raw === 'string' ? raw.trim() : ''
  if (/^http:\/\//i.test(v)) v = v.slice(7)
  while (v.endsWith('/')) v = v.slice(0, -1)
  if (!v || v.length > 260) return null
  const colon = v.lastIndexOf(':')
  if (colon < 1 || !/^\d{1,5}$/.test(v.slice(colon + 1))) return null
  const port = Number(v.slice(colon + 1))
  if (port < 1 || port > 65535) return null
  let host = v.slice(0, colon).toLowerCase()
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1)
    if (!host.includes(':') || !/^[0-9a-f:.]+$/.test(host)) return null
  } else if (!/^[a-z0-9][a-z0-9._-]*$/.test(host)) {
    return null
  }
  return { host, port }
}

async function readProxies() {
  let stored = {}
  try {
    const got = await api.storage.local.get(PROXY_KEY)
    if (got && got[PROXY_KEY] && typeof got[PROXY_KEY] === 'object') stored = got[PROXY_KEY]
  } catch (e) {
    stored = {}
  }
  const out = {}
  for (const slot of PROXY_SLOTS) {
    const p = stored[String(slot)]
    const ep = p && typeof p === 'object' ? proxyEndpoint(p.address) : null
    if (!ep) continue
    out[slot] = {
      host: ep.host,
      port: ep.port,
      user: typeof p.user === 'string' ? p.user.slice(0, 256) : '',
      password: typeof p.password === 'string' ? p.password.slice(0, 256) : '',
    }
  }
  return out
}

// optional in Firefox, Chrome does not allow that
async function proxyAllowed() {
  try {
    if (api.permissions && typeof api.permissions.contains === 'function' && !(await api.permissions.contains({ permissions: ['proxy'] })))
      return false
  } catch (e) {
    return false
  }
  const p = api.proxy
  return !!p && (BROWSER === 'firefox' ? !!p.onRequest : !!p.settings)
}

async function usableProxySlots() {
  if (!(await proxyAllowed())) return []
  return Object.keys(await readProxies())
    .map(Number)
    .sort((a, b) => a - b)
}

function isProxyVariant(v) {
  return !!v && v.fp === 'proxy' && PROXY_SLOTS.includes(v.slot)
}

const route = {
  slot: 0,
  host: '',
  port: 0,
  user: '',
  password: '',
  urls: new Set(),
  paths: new Set(),
  hosts: new Set(),
  gqlUses: 0,
  inFlight: 0,
  last: 0,
  timer: null,
  applied: '',
  authFails: 0,
}

function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch (e) {
    return ''
  }
}

function pathKey(url) {
  try {
    const u = new URL(url)
    return u.origin + u.pathname
  } catch (e) {
    return ''
  }
}

function pacScript(host, port, gqlOn, extra) {
  const target = (host.includes(':') ? '[' + host + ']' : host) + ':' + port
  const exact = ['usher.ttvnw.net'].concat(
    gqlOn ? ['gql.twitch.tv'] : [],
    [...(extra || [])].filter((h) => /^[a-z0-9.-]{1,253}$/.test(h)),
  )
  return (
    'function FindProxyForURL(url, host) {\n' +
    '  host = host.toLowerCase();\n' +
    '  var exact = ' +
    JSON.stringify(exact) +
    ';\n' +
    '  if (exact.indexOf(host) >= 0 || dnsDomainIs(host, ".playlist.ttvnw.net")) return "PROXY ' +
    target +
    '";\n' +
    '  return "DIRECT";\n' +
    '}'
  )
}

function chromeProxySetting(method, arg) {
  return new Promise((resolve, reject) => {
    try {
      const r = api.proxy.settings[method](arg, (v) => {
        const err = api.runtime.lastError
        if (err) reject(err)
        else resolve(v)
      })
      if (r && typeof r.then === 'function') r.then(resolve, reject)
    } catch (e) {
      reject(e)
    }
  })
}

function onFirefoxProxyRequest(details) {
  const direct = { type: 'direct' }
  if (!route.slot || !details || typeof details.url !== 'string') return direct
  const from = String(details.originUrl || details.documentUrl || '')
  if (!from.startsWith(EXTENSION_BASE)) return direct
  const gqlNow = route.gqlUses > 0 && hostOf(details.url) === 'gql.twitch.tv'
  if (!gqlNow && !route.urls.has(details.url) && !route.paths.has(pathKey(details.url))) return direct
  return { type: 'http', host: route.host, port: route.port }
}

let firefoxListening = false

function syncFirefoxListener(on) {
  const ev = api.proxy && api.proxy.onRequest
  if (!ev) return false
  if (on && !firefoxListening) {
    ev.addListener(onFirefoxProxyRequest, { urls: PROXY_URL_PATTERNS })
    firefoxListening = true
  } else if (!on && firefoxListening) {
    ev.removeListener(onFirefoxProxyRequest)
    firefoxListening = false
  }
  return true
}

// in order: a pac script set and removed out of order would leave a wrong state
let applying = Promise.resolve()

function applyRoute() {
  const run = applying.then(applyRouteNow, applyRouteNow)
  applying = run.catch(() => {})
  return run
}

async function applyRouteNow() {
  const gqlOn = route.gqlUses > 0
  const want = route.slot ? [route.host, route.port, gqlOn ? 'gql' : '', [...route.hosts].sort().join(',')].join('|') : ''
  if (want === route.applied) return
  if (BROWSER === 'firefox') {
    if (!syncFirefoxListener(!!route.slot) && route.slot) throw new TuError('proxy', 'permission')
    route.applied = want
    return
  }
  if (!api.proxy || !api.proxy.settings) throw new TuError('proxy', 'permission')
  if (!want) {
    route.applied = ''
    await chromeProxySetting('clear', { scope: 'regular' }).catch(() => {})
    return
  }
  let level = ''
  try {
    const cur = await chromeProxySetting('get', {})
    level = cur && cur.levelOfControl
  } catch (e) {
    level = ''
  }
  // another extension or a policy holds Chrome's proxy
  if (level !== 'controllable_by_this_extension' && level !== 'controlled_by_this_extension') {
    throw new TuError('proxy', 'conflict')
  }
  await chromeProxySetting('set', {
    value: { mode: 'pac_script', pacScript: { data: pacScript(route.host, route.port, gqlOn, route.hosts) } },
    scope: 'regular',
  })
  route.applied = want
  // Chrome's network takes the new pac script a moment later
  await sleep(LIMIT.proxyApplyMs)
}

function armProxyIdle() {
  clearTimeout(route.timer)
  route.timer = setTimeout(releaseIdleProxy, LIMIT.proxyIdleMs + 100)
}

function releaseIdleProxy() {
  route.timer = null
  if (!route.slot) return
  if (route.inFlight > 0 || Date.now() - route.last < LIMIT.proxyIdleMs) {
    armProxyIdle()
    return
  }
  dropProxyRoute()
}

function dropProxyRoute() {
  clearTimeout(route.timer)
  route.timer = null
  route.slot = 0
  route.host = ''
  route.port = 0
  route.user = ''
  route.password = ''
  route.urls.clear()
  route.paths.clear()
  route.hosts.clear()
  route.gqlUses = 0
  route.last = 0
  return applyRoute().catch(() => {})
}

// Chrome has one proxy for the whole browser, and playlists must keep their token's address
async function takeProxy(slot) {
  if (!(await proxyAllowed())) throw new TuError('proxy', 'permission')
  const p = (await readProxies())[slot]
  if (!p) throw new TuError('proxy', 'not_configured')
  const same = route.slot === slot && route.host === p.host && route.port === p.port
  if (route.slot && !same) {
    if (route.inFlight > 0 || Date.now() - route.last < LIMIT.proxyIdleMs) throw new TuError('proxy', 'busy')
    await dropProxyRoute()
  }
  route.slot = slot
  route.host = p.host
  route.port = p.port
  route.user = p.user
  route.password = p.password
}

function releaseProxyIfIdle() {
  if (route.slot && route.inFlight === 0 && Date.now() - route.last >= LIMIT.proxyIdleMs) dropProxyRoute()
}

async function viaProxy(slot, opts, run) {
  const o = opts || {}
  const playback = o.playback !== false
  await takeProxy(slot)
  route.inFlight++
  const authBefore = route.authFails
  let succeeded = false
  try {
    if (o.url) {
      let href = o.url
      try {
        href = new URL(o.url).href
      } catch (e) {
        href = o.url
      }
      route.urls.add(href)
      const key = pathKey(href)
      if (key && hostOf(href) !== 'usher.ttvnw.net') route.paths.add(key)
      const host = hostOf(href)
      if (host && host !== 'usher.ttvnw.net' && !host.endsWith('.playlist.ttvnw.net')) route.hosts.add(host)
      if (route.urls.size > 200) route.urls.clear()
      if (route.paths.size > 200) route.paths.clear()
    }
    if (o.gql) route.gqlUses++
    try {
      await applyRoute()
      const out = await run()
      succeeded = true
      return out
    } finally {
      if (o.gql) route.gqlUses = Math.max(0, route.gqlUses - 1)
    }
  } catch (e) {
    if (e instanceof TuError && ((e.code === 'twitch' && e.detail === 'network') || e.code === 'timeout')) {
      throw new TuError('proxy', route.authFails !== authBefore ? 'auth' : 'unreachable')
    }
    if (e instanceof TuError && e.code === 'proxy' && (e.detail === 'conflict' || e.detail === 'permission')) {
      route.last = 0
      if (route.inFlight <= 1) dropProxyRoute()
      throw e
    }
    if (e instanceof TuError) throw e
    throw new TuError('proxy', 'unreachable')
  } finally {
    route.inFlight = Math.max(0, route.inFlight - 1)
    if (playback && succeeded && route.slot) {
      route.last = Date.now()
      applyRoute().catch(() => {})
      armProxyIdle()
    } else if (route.slot) {
      if (route.inFlight === 0 && Date.now() - route.last >= LIMIT.proxyIdleMs) dropProxyRoute()
      else applyRoute().catch(() => {})
    }
  }
}

// the playlists go through the proxy, so Twitch must see their token from there too
async function sameRouteAsPlaylists(run) {
  if (BROWSER !== 'chrome' || !route.slot) return run()
  route.gqlUses++
  try {
    await applyRoute().catch(() => {})
    return await run()
  } finally {
    route.gqlUses = Math.max(0, route.gqlUses - 1)
    applyRoute().catch(() => {})
  }
}

const proxyAuthTried = new Set()

function proxyAuthAnswer(details) {
  if (!details || details.isProxy !== true || !route.slot) return {}
  const ch = details.challenger || {}
  const host = String(ch.host || '')
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
  if (host !== route.host || Number(ch.port) !== route.port) return {}
  const key = String(details.requestId)
  if (!route.user || proxyAuthTried.has(key)) {
    route.authFails++
    return { cancel: true }
  }
  if (proxyAuthTried.size > 500) proxyAuthTried.clear()
  proxyAuthTried.add(key)
  return { authCredentials: { username: route.user, password: route.password } }
}

try {
  const ev = api.webRequest && api.webRequest.onAuthRequired
  if (ev) {
    if (BROWSER === 'firefox') {
      ev.addListener((details) => proxyAuthAnswer(details), { urls: PROXY_URL_PATTERNS }, ['blocking'])
    } else {
      ev.addListener((details, callback) => callback(proxyAuthAnswer(details)), { urls: PROXY_URL_PATTERNS }, ['asyncBlocking'])
    }
  }
} catch (e) {}

function recordProxy(slot, detail) {
  const d = String(detail || '')
  const m = /^refused_(\d{1,3})$/.exec(d)
  const state = m
    ? 'refused'
    : ['ok', 'unreachable', 'auth', 'busy', 'conflict', 'permission', 'not_configured'].includes(d)
      ? d
      : 'unreachable'
  mem.proxyStatus[slot] = { state, code: m ? Number(m[1]) : 0, at: Date.now() }
  save('proxyStatus')
}

function proxyTokenBody(channel) {
  return {
    query:
      'query { streamPlaybackAccessToken(channelName: "' +
      channel +
      '", params: {platform: "site", ' +
      'playerBackend: "mediaplayer", playerType: "embed"}) { value signature } }',
  }
}

function publicGqlInit(body) {
  return {
    method: 'POST',
    headers: { 'Client-ID': CLIENT_ID, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    redirect: 'error',
  }
}

async function proxyLiveVariants(slot, channel) {
  await takeProxy(slot)
  route.inFlight++
  try {
    const variants = await proxyLiveSteps(slot, channel)
    route.last = Date.now()
    armProxyIdle()
    return variants
  } finally {
    route.inFlight = Math.max(0, route.inFlight - 1)
    releaseProxyIfIdle()
  }
}

async function proxyLiveSteps(slot, channel) {
  const tok = await viaProxy(slot, { gql: true, playback: false }, () => fetchJson(GQL_URL, publicGqlInit(proxyTokenBody(channel))))
  const pat = tok.json && tok.json.data && tok.json.data.streamPlaybackAccessToken
  if (tok.status !== 200 || !pat || typeof pat.value !== 'string' || typeof pat.signature !== 'string') {
    throw new TuError('proxy', 'refused_' + (tok.status || 0))
  }
  try {
    const v = JSON.parse(pat.value)
    if (v && v.authorization && v.authorization.forbidden === true) throw new TuError('twitch', 'forbidden')
  } catch (e) {
    if (e instanceof TuError) throw e
  }
  const params = new URLSearchParams({
    allow_source: 'true',
    allow_audio_only: 'true',
    allow_spectre: 'true',
    fast_bread: 'true',
    player_backend: 'mediaplayer',
    playlist_include_framerate: 'true',
    segment_preference: '4',
    sig: pat.signature,
    token: pat.value,
  })
  const master = 'https://usher.ttvnw.net/api/channel/hls/' + channel + '.m3u8?' + params.toString()
  const { status, body } = await viaProxy(slot, { url: master, playback: false }, () =>
    fetchWith(master, { method: 'GET' }, (res) => res.text()),
  )
  if (status === 404) throw new TuError('offline')
  if (status !== 200 || typeof body !== 'string') throw new TuError('proxy', 'refused_' + status)
  const variants = parseHqMaster(body.slice(0, LIMIT.hqMasterBytes), master)
  if (!variants.length) throw new TuError('twitch', 'bad_response')
  for (const v of variants) {
    route.urls.add(v.url)
    const key = pathKey(v.url)
    if (key) route.paths.add(key)
    const host = hostOf(v.url)
    if (host && !host.endsWith('.playlist.ttvnw.net')) route.hosts.add(host)
  }
  return variants
}

function opProxyMaster(args) {
  const channel = args.channel
  const slot = args.slot
  return cachedRead('proxymaster:' + slot + ':' + channel, LIMIT.proxyMasterMs, async () => {
    let variants
    try {
      variants = await proxyLiveVariants(slot, channel)
    } catch (e) {
      if (e instanceof TuError && e.code === 'proxy') recordProxy(slot, e.detail)
      throw e
    }
    recordProxy(slot, 'ok')
    await loadState()
    const now = Date.now()
    for (const k of Object.keys(mem.hq)) {
      const v = mem.hq[k]
      if (!v || typeof v.at !== 'number' || v.at > now || now - v.at >= LIMIT.hqKeepMs) delete mem.hq[k]
    }
    const out = []
    for (const v of variants) {
      const id = randomId(22)
      mem.hq[id] = { url: v.url, fp: 'proxy', slot, channel, at: now }
      out.push({
        id,
        name: v.name,
        source: v.source,
        width: v.width,
        height: v.height,
        fps: v.fps,
        bandwidth: v.bandwidth,
        codecs: v.codecs,
      })
    }
    pruneMap(mem.hq, LIMIT.hqMax, (v) => v && (v.used || v.at))
    save('hq')
    return { variants: out }
  })
}

async function opProxySettings() {
  await api.tabs.create({ url: api.runtime.getURL('popup.html?tab=1#proxies') })
  return { opened: true }
}

async function testProxy(slot) {
  if (!PROXY_SLOTS.includes(slot)) return null
  await loadState()
  try {
    const res = await viaProxy(slot, { gql: true, playback: false }, () =>
      fetchJson(GQL_URL, publicGqlInit({ query: 'query { __typename }' })),
    )
    const good = res.status === 200 && !!res.json && !!res.json.data && res.json.data.__typename === 'Query'
    recordProxy(slot, good ? 'ok' : 'refused_' + (res.status || 0))
  } catch (e) {
    recordProxy(slot, e instanceof TuError && e.code === 'proxy' ? e.detail : 'unreachable')
  }
  return mem.proxyStatus[slot] || null
}

async function onProxiesChanged() {
  if (!route.slot) return
  const p = (await readProxies())[route.slot]
  if (!p || p.host !== route.host || p.port !== route.port) {
    dropProxyRoute()
    return
  }
  route.user = p.user
  route.password = p.password
}

// a pac script still here was left by a previous run of the worker
function clearStaleProxy() {
  if (BROWSER !== 'chrome' || !api.proxy || !api.proxy.settings) return
  const run = applying.then(async () => {
    if (route.slot) return
    const cur = await chromeProxySetting('get', {}).catch(() => null)
    if (cur && cur.levelOfControl === 'controlled_by_this_extension' && !route.slot) {
      await chromeProxySetting('clear', { scope: 'regular' }).catch(() => {})
      route.applied = ''
    }
  })
  applying = run.catch(() => {})
}

function normalizeReward(r) {
  if (
    !r ||
    typeof r.id !== 'string' ||
    !TWITCH_ID_RE.test(r.id) ||
    typeof r.title !== 'string' ||
    typeof r.cost !== 'number' ||
    !Number.isInteger(r.cost)
  )
    return null
  const bg = typeof r.backgroundColor === 'string' ? r.backgroundColor.replace(/^#/, '') : ''
  return {
    id: r.id,
    title: r.title,
    cost: r.cost,
    prompt: typeof r.prompt === 'string' && r.prompt !== '' ? r.prompt : null,
    requiresInput: r.isUserInputRequired === true,
    enabled: r.isEnabled === true,
    paused: r.isPaused === true,
    inStock: typeof r.isInStock === 'boolean' ? r.isInStock : true,
    cooldownEndsAt: null,
    color: /^[0-9A-Fa-f]{3,8}$/.test(bg) ? '#' + bg.toUpperCase() : null,
    imageUrl: httpsUrl(r.image && r.image.url2x) || httpsUrl(r.defaultImage && r.defaultImage.url2x),
  }
}

const HIGHLIGHT_TYPE = 'SEND_HIGHLIGHTED_MESSAGE'
function highlightReward(list) {
  const r = arr(list).find((x) => x && x.type === HIGHLIGHT_TYPE)
  return r
    ? normalizeReward({
        id: r.id,
        title: 'Highlight My Message',
        cost: r.cost === null ? r.defaultCost : r.cost,
        isEnabled: r.isEnabled,
        isUserInputRequired: true,
        backgroundColor: r.backgroundColor || r.defaultBackgroundColor,
        image: r.image,
        defaultImage: r.defaultImage,
      })
    : null
}

function readRewards(session, channel, fresh) {
  return cachedRead(
    'rewards:' + channel,
    LIMIT.readMs,
    async () => {
      const json = await gql({ query: Q.rewards, variables: { l: channel } }, session, { auth: false })
      const data = json.data
      if (data && data.channel === null) throw new TuError('twitch', 'channel_not_found')
      if (!data || !data.channel || typeof data.channel !== 'object') {
        throwGqlErrors(json)
        throw new TuError('twitch', 'bad_response')
      }
      const s = data.channel.communityPointsSettings
      if (!s || s.isEnabled !== true) return { enabled: false, rewards: [] }
      const custom = arr(s.customRewards).slice(0, 99).map(normalizeReward)
      return { enabled: true, rewards: [highlightReward(s.automaticRewards), ...custom].filter(Boolean) }
    },
    fresh,
  )
}

function readRewardCooldowns(session, channel, fresh) {
  return cachedRead(
    'cooldowns:' + channel,
    LIMIT.readMs,
    async () => {
      try {
        const json = await gql({ query: Q.rewardCooldowns, variables: { l: channel } }, session, { auth: false })
        const s = json.data && json.data.channel && json.data.channel.communityPointsSettings
        if (!s || !Array.isArray(s.customRewards)) return null
        const out = {}
        for (const r of s.customRewards) {
          if (r && typeof r.id === 'string') out[r.id] = str(r.cooldownExpiresAt, 40)
        }
        return out
      } catch (e) {
        return null
      }
    },
    fresh,
  )
}

async function opRewardsGet(args, session) {
  const [pts, rw, cooldowns] = await Promise.all([
    readPoints(session, args.channel),
    readRewards(session, args.channel),
    readRewardCooldowns(session, args.channel),
  ])
  const rewards = rw.rewards
    .map((r) => Object.assign({}, r, { cooldownEndsAt: cooldowns && has(cooldowns, r.id) ? cooldowns[r.id] : null }))
    .sort((a, b) => a.cost - b.cost)
  return { balance: pts.balance, rewards }
}

function gqlString(s) {
  return JSON.stringify(String(s))
}

// cost, title and prompt must be exactly Twitch's, or it answers PROPERTIES_MISMATCH
async function opRewardsRedeem(args, session) {
  const channel = args.channel
  const sendBy = Date.now() + LIMIT.spendSendMs
  const [pts, rw, cooldowns] = await Promise.all([
    readPoints(session, channel, true),
    readRewards(session, channel, true),
    readRewardCooldowns(session, channel, true),
  ])
  if (!rw.enabled) throw new TuError('bad_args', 'points_disabled')
  const r = rw.rewards.find((x) => x.id === args.rewardId)
  if (!r) throw new TuError('bad_args', 'rewardId')
  if (!r.enabled) throw new TuError('bad_args', 'not_enabled')
  if (r.paused) throw new TuError('bad_args', 'paused')
  if (!r.inStock) throw new TuError('bad_args', 'out_of_stock')
  const cooldown = cooldowns && cooldowns[r.id] ? Date.parse(cooldowns[r.id]) : NaN
  if (cooldown > Date.now()) throw new TuError('bad_args', 'cooldown')
  if (args.cost !== r.cost) throw new TuError('bad_args', 'cost')
  if (args.title !== r.title) throw new TuError('bad_args', 'title')
  if (r.cost > pts.balance) throw new TuError('bad_args', 'points')
  if (r.requiresInput) {
    if (typeof args.input !== 'string' || !args.input.trim()) throw new TuError('bad_args', 'input')
  } else if (args.input !== null) {
    throw new TuError('bad_args', 'input')
  }

  const promptText = r.requiresInput ? args.input : r.prompt || ''
  const promptField = promptText ? 'prompt: ' + gqlString(promptText) : 'prompt: null'
  const start = 'channelID: ' + gqlString(pts.channelId) + ', cost: ' + r.cost + ', '
  const end = 'transactionID: ' + gqlString(crypto.randomUUID()) + ' }) { '
  const isHighlight = r.id.endsWith(':' + HIGHLIGHT_TYPE)
  const text = isHighlight
    ? 'mutation { sendHighlightedChatMessage(input: { ' +
      start +
      'message: ' +
      gqlString(args.input) +
      ', ' +
      end +
      'balance error { code } } }'
    : 'mutation { redeemCommunityPointsCustomReward(input: { ' +
      start +
      promptField +
      ', ' +
      'rewardID: ' +
      gqlString(r.id) +
      ', title: ' +
      gqlString(r.title) +
      ', ' +
      end +
      'redemption { id } error { code } } }'
  const res = await mutation({ query: text }, session, { sendBy })
  const result = res.data && (isHighlight ? res.data.sendHighlightedChatMessage : res.data.redeemCommunityPointsCustomReward)
  if (!result || typeof result !== 'object') {
    throwGqlErrors(res)
    throw new TuError('twitch', 'bad_response')
  }
  if (result.error && result.error.code) throw new TuError('twitch', safeCode(result.error.code))
  invalidate(session, channel, ['points'])
  readCache.delete('rewards:' + channel)
  readCache.delete('cooldowns:' + channel)
  return { balance: Math.max(0, pts.balance - r.cost) }
}

function readFollow(session, channel, fresh) {
  return cachedRead(
    session.fp + ':follow:' + channel,
    LIMIT.readMs,
    async () => {
      const json = await gql({ query: Q.follow, variables: { l: channel } }, session)
      const data = json.data
      if (!data || typeof data !== 'object') {
        throwGqlErrors(json)
        throw new TuError('twitch', 'bad_response')
      }
      const user = data.user
      if (!user || typeof user.id !== 'string' || !NUMERIC_ID_RE.test(user.id)) throw new TuError('twitch', 'channel_not_found')
      const f = user.self && user.self.follower
      return {
        channelId: user.id,
        following: !!f && typeof f === 'object',
        followedAt: f && typeof f === 'object' ? str(f.followedAt, 40) : null,
      }
    },
    fresh,
  )
}

async function opFollowGet(args, session) {
  const f = await readFollow(session, args.channel)
  return { following: f.following, followedAt: f.followedAt }
}

async function opFollowSet(args, session) {
  const f = await readFollow(session, args.channel, true)
  if (f.following === args.follow) return { following: f.following }
  const body = args.follow
    ? persisted('FollowButton_FollowUser', { input: { disableNotifications: false, targetID: f.channelId } }, HASH.follow)
    : persisted('FollowButton_UnfollowUser', { input: { targetID: f.channelId } }, HASH.unfollow)
  const res = await mutation(body, session, { auto: false })
  if (gqlErrors(res).length) throwGqlErrors(res)
  const field = args.follow ? 'followUser' : 'unfollowUser'
  const payload = res.data && res.data[field]
  const error = payload && typeof payload === 'object' ? payload.error : null
  if (!payload || typeof payload !== 'object' || (error && typeof error === 'object') || (args.follow && payload.follow === null)) {
    throw new TuError('twitch', error && typeof error.code === 'string' ? safeCode(error.code) : 'UNKNOWN')
  }
  readCache.delete(session.fp + ':follow:' + args.channel)
  return { following: args.follow }
}

function badgeList(self) {
  const seen = new Set()
  const out = []
  for (const b of arr(self && self.availableBadges)) {
    if (!b || typeof b.setID !== 'string' || typeof b.version !== 'string') continue
    if (!BADGE_RE.test(b.setID) || !BADGE_RE.test(b.version)) continue
    const key = b.setID + '/' + b.version
    if (seen.has(key) || out.length >= 100) continue
    seen.add(key)
    out.push({ badgeSet: b.setID, badgeVersion: b.version, title: str(b.title, 100) || b.setID, imageUrl: httpsUrl(b.imageURL) })
  }
  return out
}

function badgeSelected(self) {
  const s = self && self.selectedBadge
  return s && typeof s.setID === 'string' && typeof s.version === 'string' && BADGE_RE.test(s.setID) && BADGE_RE.test(s.version)
    ? s.setID + '/' + s.version
    : null
}

function readIdentity(session, fresh) {
  return cachedRead(
    session.fp + ':identity',
    LIMIT.readMs,
    async () => {
      const json = await gql({ query: Q.identity }, session)
      const user = json.data && json.data.currentUser
      if (!user || typeof user !== 'object') {
        throwGqlErrors(json)
        throw new TuError('twitch', 'bad_response')
      }
      return { available: badgeList(user), selected: badgeSelected(user) }
    },
    fresh,
  )
}

function readChannelIdentity(session, channel, fresh) {
  return cachedRead(
    session.fp + ':identity:' + channel,
    LIMIT.readMs,
    async () => {
      const json = await gql({ query: Q.identityChannel, variables: { l: channel } }, session)
      const data = json.data
      if (!data || typeof data !== 'object') {
        throwGqlErrors(json)
        throw new TuError('twitch', 'bad_response')
      }
      const user = data.user
      if (!user || typeof user.id !== 'string' || !NUMERIC_ID_RE.test(user.id)) throw new TuError('twitch', 'channel_not_found')
      const self = user.self && typeof user.self === 'object' ? user.self : null
      return { channelId: user.id, available: badgeList(self), selected: badgeSelected(self) }
    },
    fresh,
  )
}

async function opIdentityGet(args, session) {
  const r = await readIdentity(session)
  return { available: r.available, selected: r.selected }
}

async function opIdentityChannel(args, session) {
  const r = await readChannelIdentity(session, args.channel)
  return { available: r.available, selected: r.selected }
}

// with an operationName the document lacks, Twitch answers "not found"
async function selectBadge(field, input, session) {
  const fields = Object.keys(input)
    .map((k) => k + ': ' + JSON.stringify(input[k]))
    .join(', ')
  const query = 'mutation { ' + field + '(input: { ' + fields + ' }) { user { id } } }'
  const res = await mutation({ query }, session, { auto: false })
  if (gqlErrors(res).length) throwGqlErrors(res)
  const payload = res.data && res.data[field]
  if (!payload || typeof payload !== 'object' || !payload.user || typeof payload.user !== 'object') {
    throw new TuError('twitch', 'UNKNOWN')
  }
}

async function opIdentitySetGlobal(args, session) {
  const r = await readIdentity(session, true)
  const key = args.badgeSet + '/' + args.badgeVersion
  if (!r.available.some((b) => b.badgeSet + '/' + b.badgeVersion === key)) throw new TuError('twitch', 'BADGE_NOT_AVAILABLE')
  if (r.selected !== key) {
    await selectBadge('selectGlobalBadge', { badgeSetID: args.badgeSet, badgeSetVersion: args.badgeVersion }, session)
    readCache.delete(session.fp + ':identity')
  }
  return { selected: key }
}

async function opIdentitySetChannel(args, session) {
  const r = await readChannelIdentity(session, args.channel, true)
  const key = args.badgeSet + '/' + args.badgeVersion
  if (!r.available.some((b) => b.badgeSet + '/' + b.badgeVersion === key)) throw new TuError('twitch', 'BADGE_NOT_AVAILABLE')
  if (r.selected !== key) {
    await selectBadge(
      'selectChannelBadge',
      { channelID: r.channelId, badgeSetID: args.badgeSet, badgeSetVersion: args.badgeVersion },
      session,
    )
    readCache.delete(session.fp + ':identity:' + args.channel)
  }
  return { selected: key }
}

async function opDropsInventory(args, session) {
  const [inventory, dashboard] = await Promise.all([readDropsInventory(session), readDropsDashboard(session).catch(() => null)])
  const seen = new Set()
  const campaigns = []
  for (const [list, started] of [
    [inventory, true],
    [dashboard || [], false],
  ]) {
    for (const c of list) {
      if (seen.has(c.campaign.id) || campaigns.length >= 50) continue
      seen.add(c.campaign.id)
      const campaign = Object.assign({}, c.campaign, {
        started,
        startsAt: c.startsAt,
        gameBoxArt: c.gameBoxArt,
        needsLink: c.needsLink === true,
        linkUrl: c.needsLink ? c.linkUrl : null,
      })
      if (c.needsLink) {
        campaign.drops = campaign.drops.map((d) => (d.dropInstanceId ? Object.assign({}, d, { dropInstanceId: null }) : d))
      }
      campaigns.push(campaign)
    }
  }
  const end = (c) => Date.parse(c.endsAt || '') || Infinity
  campaigns.sort((a, b) => Number(b.started) - Number(a.started) || end(a) - end(b))
  return { campaigns, available: dashboard !== null }
}

// a validation error means the query never ran
function isSchemaError(message) {
  const m = String(message).toLowerCase()
  return [
    'cannot query field',
    'unknown field',
    'unknown argument',
    'is not defined',
    'invalid value',
    'unknown type',
    'expected type',
  ].some((w) => m.includes(w))
}

function clipError(code, messages) {
  const text = (code + ' ' + messages.join(' ')).toUpperCase()
  const hasWord = (words) => words.some((w) => text.includes(w))
  if (hasWord(['NOT_LIVE', 'NOT LIVE', 'OFFLINE', 'NOT_BROADCASTING', 'NO_BROADCAST', 'BROADCAST_NOT_FOUND'])) return new TuError('offline')
  // RATE only at the start of a word, not in MODERATED
  if (/(^|[^A-Z])RATE|THROTTL|TOO[_ ]MANY/.test(text)) return new TuError('rate_limited')
  if (hasWord(['DISABLED', 'RESTRICT', 'FORBIDDEN', 'NOT_ALLOWED', 'BANNED', 'PERMISSION', 'FOLLOW', 'SUBSCRI', 'INELIGIBLE'])) {
    return new TuError('twitch', 'CLIPS_DISABLED')
  }
  return new TuError('twitch', code ? safeCode(code) : 'UNKNOWN')
}

async function opClipsCreate(args, session) {
  const json = await gql({ query: Q.liveBroadcast, variables: { l: args.channel } }, session, { auth: false })
  const user = json.data && json.data.user
  if (!user || typeof user.id !== 'string' || !NUMERIC_ID_RE.test(user.id)) {
    throwGqlErrors(json)
    throw new TuError('twitch', 'channel_not_found')
  }
  const stream = user.stream
  if (!stream || typeof stream.id !== 'string' || !NUMERIC_ID_RE.test(stream.id)) throw new TuError('offline')
  const started = Date.parse(stream.createdAt || '')
  if (!Number.isFinite(started)) throw new TuError('twitch', 'createdAt')
  const offsetSeconds = Math.max(0, Math.round((args.at - started) / 1000))
  const attempt = async (query, input) => {
    const res = await mutation([{ operationName: 'CreateClip', query, variables: { input } }], session)
    const payload = res.data && res.data.createClip
    const slug = payload && payload.clip && typeof payload.clip.slug === 'string' ? payload.clip.slug : ''
    if (CLIP_SLUG_RE.test(slug)) return { slug, url: 'https://clips.twitch.tv/' + slug }
    const code = payload && payload.error && typeof payload.error.code === 'string' ? payload.error.code : ''
    const messages = gqlErrors(res)
    if (!payload && !code && messages.some(isSchemaError)) return null
    throw clipError(code, messages)
  }
  const full = await attempt(Q.createClipFull, { broadcasterID: user.id, broadcastID: stream.id, offsetSeconds })
  if (full) return full
  const bare = await attempt(Q.createClipBare, { broadcasterID: user.id, offsetSeconds })
  if (bare) return bare
  throw new TuError('twitch', 'schema')
}

const HERMES_URL = 'wss://hermes.twitch.tv/v1?clientId=' + CLIENT_ID
const HERMES_TOPICS = ['community-points-user-v1', 'predictions-user-v1', 'user-drop-events']
const hermes = {
  ws: null,
  fp: '',
  userId: '',
  open: false,
  keepUntil: 0,
  subs: {},
  lastAt: 0,
  keepaliveMs: 15000,
  retryMs: 2000,
  timer: 0,
  retryTimer: 0,
  badFp: '',
  badAt: 0,
}

function hermesSend(obj) {
  try {
    if (hermes.ws && hermes.ws.readyState === 1) hermes.ws.send(JSON.stringify(obj))
  } catch (e) {}
}

function hermesDrop() {
  const ws = hermes.ws
  hermes.ws = null
  hermes.open = false
  hermes.subs = {}
  if (ws) {
    try {
      ws.onclose = ws.onmessage = ws.onerror = null
      ws.close()
    } catch (e) {}
  }
}

function hermesClose() {
  clearTimeout(hermes.timer)
  clearTimeout(hermes.retryTimer)
  hermes.timer = hermes.retryTimer = 0
  hermes.gen = (hermes.gen || 0) + 1
  hermes.pendingFp = ''
  hermesDrop()
  hermes.fp = ''
  hermes.userId = ''
  hermes.retryMs = 2000
}

async function ensureHermes(session) {
  if (typeof WebSocket !== 'function') return
  if (hermes.fp === session.fp && (hermes.ws || hermes.retryTimer)) return
  if (hermes.badFp === session.fp && Date.now() - hermes.badAt < LIMIT.eventsAuthRetryMs) return
  // two tabs at once must not open two sockets
  if (hermes.pendingFp === session.fp) return
  hermesClose()
  const gen = hermes.gen
  hermes.pendingFp = session.fp
  let user
  try {
    user = await sessionUser(session)
  } finally {
    if (hermes.gen === gen) hermes.pendingFp = ''
  }
  if (hermes.gen !== gen) return
  hermes.fp = session.fp
  hermes.userId = user.userId
  hermesConnect(HERMES_URL)
}

function hermesConnect(url) {
  hermesDrop()
  let ws
  try {
    ws = new WebSocket(url)
  } catch (e) {
    hermesRetry()
    return
  }
  hermes.ws = ws
  hermes.open = false
  hermes.subs = {}
  hermes.lastAt = Date.now()
  ws.onmessage = (ev) => {
    if (hermes.ws === ws) onHermesMessage(ev && ev.data).catch(() => {})
  }
  ws.onclose = () => {
    if (hermes.ws !== ws) return
    hermes.ws = null
    hermes.open = false
    hermesRetry()
  }
  ws.onerror = () => {}
  hermesWatch()
}

function hermesWatch() {
  clearTimeout(hermes.timer)
  hermes.timer = setTimeout(() => {
    const now = Date.now()
    if (now > hermes.keepUntil) {
      hermesClose()
      return
    }
    if (hermes.ws && now - hermes.lastAt > hermes.keepaliveMs * 2 + 10000) {
      hermesDrop()
      hermesRetry()
      return
    }
    hermesWatch()
  }, 15000)
}

function hermesRetry() {
  clearTimeout(hermes.retryTimer)
  hermes.retryTimer = 0
  if (!hermes.fp || Date.now() > hermes.keepUntil) {
    hermesClose()
    return
  }
  const delay = hermes.retryMs
  hermes.retryMs = Math.min(hermes.retryMs * 2, LIMIT.eventsRetryMaxMs)
  hermes.retryTimer = setTimeout(async () => {
    hermes.retryTimer = 0
    const session = await readSession().catch(() => null)
    if (!session || session.fp !== hermes.fp || Date.now() > hermes.keepUntil) {
      hermesClose()
      return
    }
    hermesConnect(HERMES_URL)
  }, delay)
}

async function onHermesMessage(text) {
  hermes.lastAt = Date.now()
  if (typeof text !== 'string' || text.length > LIMIT.eventsMsgBytes) return
  let m
  try {
    m = JSON.parse(text)
  } catch (e) {
    return
  }
  if (!m || typeof m !== 'object') return
  const now = () => new Date().toISOString()
  if (m.type === 'welcome') {
    const k = Number(m.welcome && m.welcome.keepaliveSec)
    if (k >= 1 && k <= 600) hermes.keepaliveMs = k * 1000
    const session = await readSession().catch(() => null)
    if (!session || session.fp !== hermes.fp) {
      hermesClose()
      return
    }
    hermesSend({ id: randomId(21), type: 'authenticate', authenticate: { token: session.token }, timestamp: now() })
  } else if (m.type === 'authenticateResponse') {
    const r = m.authenticateResponse
    if (!r || r.result !== 'ok') {
      hermes.badFp = hermes.fp
      hermes.badAt = Date.now()
      hermesClose()
      return
    }
    hermes.open = true
    hermes.retryMs = 2000
    for (const topic of HERMES_TOPICS) {
      const id = randomId(21)
      hermes.subs[id] = topic
      hermesSend({
        type: 'subscribe',
        id: randomId(21),
        subscribe: { id, type: 'pubsub', pubsub: { topic: topic + '.' + hermes.userId } },
        timestamp: now(),
      })
    }
  } else if (m.type === 'notification') {
    const n = m.notification
    if (!n || n.type !== 'pubsub' || !n.subscription || !has(hermes.subs, n.subscription.id)) return
    let msg = n.pubsub
    try {
      if (typeof msg === 'string') msg = JSON.parse(msg)
      if (typeof msg === 'string') msg = JSON.parse(msg)
    } catch (e) {
      return
    }
    if (msg && typeof msg === 'object') await onAccountEvent(hermes.subs[n.subscription.id], msg)
  } else if (m.type === 'reconnect') {
    const url = m.reconnect && typeof m.reconnect.url === 'string' ? m.reconnect.url : ''
    hermesDrop()
    hermesConnect(/^wss:\/\/hermes\.twitch\.tv\/[^\s]{0,500}$/.test(url) ? url : HERMES_URL)
  }
}

const numericId = (v) => (typeof v === 'string' && NUMERIC_ID_RE.test(v) ? v : null)
const twitchId = (v) => (typeof v === 'string' && TWITCH_ID_RE.test(v) ? v : null)

async function claimChestById(session, channelId, claimId) {
  const body = persisted('ClaimCommunityPoints', { input: { channelID: channelId, claimID: claimId } }, HASH.claim)
  const res = await mutation(body, session, { auto: true })
  const claim = res.data && res.data.claimCommunityPoints
  if (!claim || typeof claim !== 'object') {
    throwGqlErrors(res)
    throw new TuError('twitch', 'bad_response')
  }
  if (claim.error && claim.error.code) throw new TuError('twitch', safeCode(claim.error.code))
  return typeof claim.currentPoints === 'number' && Number.isFinite(claim.currentPoints) ? Math.trunc(claim.currentPoints) : null
}

async function onAccountEvent(topic, msg) {
  const type = typeof msg.type === 'string' ? msg.type : ''
  const d = msg.data && typeof msg.data === 'object' ? msg.data : {}
  const settings = await getSettings()
  if (!settings.siteEnabled) return
  const session = await readSession().catch(() => null)
  if (!session || session.fp !== hermes.fp) {
    hermesClose()
    return
  }
  if (topic === 'community-points-user-v1') {
    if (type === 'points-earned' || type === 'points-spent') {
      const b = d.balance && typeof d.balance === 'object' ? d.balance : {}
      const channelId = numericId(b.channel_id)
      const balance = int(b.balance)
      if (!channelId || balance === null) return
      const g = type === 'points-earned' && d.point_gain && typeof d.point_gain === 'object' ? d.point_gain : null
      await emitEvent({
        type: 'points',
        channelId,
        balance,
        gain: g ? int(g.total_points) : null,
        reason: g && typeof g.reason_code === 'string' && /^[A-Z_]{1,40}$/.test(g.reason_code) ? g.reason_code : null,
      })
    } else if (type === 'claim-available') {
      const c = d.claim && typeof d.claim === 'object' ? d.claim : {}
      const channelId = numericId(c.channel_id)
      const claimId = twitchId(c.id)
      if (!channelId || !claimId) return
      let claimed = false
      let balance = null
      const fails = mem.claimFails[claimId]
      const watched = Date.now() - (watchedAt.get(String(channelId)) || 0) < WATCHED_MS
      if (settings.autoClaim && watched && !(fails && fails.n >= 3) && takeSlot('claimAuto', LIMIT.claimMs)) {
        try {
          balance = await claimChestById(session, channelId, claimId)
          claimed = true
        } catch (e) {
          mem.claimFails[claimId] = { n: (fails ? fails.n : 0) + 1, at: Date.now() }
          pruneMap(mem.claimFails, CLAIM_FAILS_MAX)
          save('claimFails')
        }
      }
      await emitEvent({ type: 'chest', channelId, claimed, balance })
    }
  } else if (topic === 'predictions-user-v1') {
    if (type !== 'prediction-result') return
    const p = d.prediction && typeof d.prediction === 'object' ? d.prediction : {}
    const r = p.result && typeof p.result === 'object' ? p.result : {}
    const channelId = numericId(p.channel_id)
    const result = ['WIN', 'LOSE', 'REFUND'].includes(r.type) ? r.type : null
    if (!channelId || !result) return
    const points = result === 'REFUND' ? int(p.points) : int(r.points_won)
    await emitEvent({ type: 'prediction', channelId, eventId: twitchId(p.event_id), result, points: points || 0 })
  } else if (topic === 'user-drop-events') {
    const dropId = twitchId(d.drop_id)
    if (!dropId) return
    const channelId = numericId(d.channel_id)
    if (type === 'drop-progress') {
      await emitEvent({
        type: 'drop',
        dropId,
        channelId,
        current: int(d.current_progress_min),
        required: int(d.required_progress_min),
        ready: false,
        claimed: false,
        needsLink: false,
        dropInstanceId: null,
      })
    } else if (type === 'drop-claim') {
      const instance = typeof d.drop_instance_id === 'string' && DROP_INSTANCE_RE.test(d.drop_instance_id) ? d.drop_instance_id : null
      if (!instance) return
      let claimed = false
      const inventory = await readDropsInventory(session, true).catch(() => null)
      const needsLink = !!(inventory && inventory.some((c) => c.needsLink && c.campaign.drops.some((x) => x.id === dropId)))
      if (settings.autoClaim && !needsLink && takeSlot('dropsClaimAuto', LIMIT.dropsClaimMs)) {
        claimed = await claimDrop(session, instance, true).catch(() => false)
      }
      await emitEvent({
        type: 'drop',
        dropId,
        channelId,
        current: null,
        required: null,
        ready: !claimed,
        claimed,
        needsLink,
        dropInstanceId: claimed || needsLink ? null : instance,
      })
    }
  }
}

async function emitEvent(ev) {
  for (const t of await siteTabs()) {
    try {
      const p = api.tabs.sendMessage(t.id, { tuConnect: 1, kind: 'event', event: ev }, { frameId: 0 })
      if (p && typeof p.catch === 'function') p.catch(() => {})
    } catch (e) {}
  }
}

async function opEventsKeep(args, session) {
  hermes.keepUntil = Date.now() + LIMIT.eventsKeepMs
  await ensureHermes(session)
  return { connected: hermes.open }
}

// a field Twitch lacks that year is removed and the query sent again

const RECAP_FIRST_YEAR = 2023
const RECAP_MAX_FIXES = 20
const RECAP_EMOTE_RE = /^[A-Za-z0-9_-]{1,64}$/

function recapNode(n, c, a) {
  return { n, a: a || '', c: c || null }
}

function recapCategoryNode() {
  return recapNode('category', [
    recapNode('id'),
    recapNode('name'),
    recapNode('displayName'),
    recapNode('avatarURL', null, '(width: 144, height: 192)'),
  ])
}

function recapSpec(year, userId) {
  return [
    recapNode(
      'annualRecap',
      [
        recapNode('error'),
        recapNode('viewerRecap', [
          recapNode('...ViewerRecap' + year, [
            recapNode('totalHoursWatched'),
            recapNode('distinctDaysWatched'),
            recapNode('totalChatsSent'),
            recapNode('totalSubsGifted'),
            recapNode('totalHypeTrainsContributed'),
            recapNode('totalClipsCreated'),
            recapNode('topCategoriesWatched', [recapCategoryNode()]),
            recapNode('topEmotes', [recapNode('emote', [recapNode('id'), recapNode('text')]), recapNode('timesUsed')]),
            recapNode('topViewedChannels', [
              recapNode('channel', [
                recapNode('id'),
                recapNode('displayName'),
                recapNode('owner', [recapNode('id'), recapNode('login'), recapNode('profileImageURL', null, '(width: 70)')]),
              ]),
              recapNode('totalHoursWatched'),
              recapNode('totalChatsSent'),
              recapNode('totalChannelPointsEarned'),
            ]),
          ]),
        ]),
        recapNode('creatorRecap', [
          recapNode('...CreatorRecap' + year, [
            recapNode('totalHoursStreamed'),
            recapNode('totalStreams'),
            recapNode('peakViewerCount'),
            recapNode('totalHoursWatchedByViewers'),
            recapNode('totalNewFollowers'),
            recapNode('totalNewSubs'),
            recapNode('totalChatMessages'),
            recapNode('totalClips'),
            recapNode('totalHypeTrains'),
            recapNode('isNewAffiliate'),
            recapNode('isNewPartner'),
            recapNode('topCategoriesStreamed', [recapCategoryNode()]),
          ]),
        ]),
      ],
      '(channelID: "' + userId + '", options: {year: YEAR_' + year + '})',
    ),
  ]
}

function recapLabel(x) {
  return x.n.startsWith('...') ? x.n.slice(3) : x.n
}

function recapRender(nodes) {
  return nodes
    .map((x) => {
      const head = x.n.startsWith('...') ? '... on ' + x.n.slice(3) : x.n + x.a
      return x.c ? head + ' { ' + recapRender(x.c) + ' }' : head
    })
    .join(' ')
}

// Twitch refuses an empty object
function recapPrune(nodes) {
  for (let i = nodes.length - 1; i >= 0; i--) {
    const x = nodes[i]
    if (x.c) {
      recapPrune(x.c)
      if (!x.c.length) nodes.splice(i, 1)
    }
  }
}

function recapDropAll(nodes, name) {
  let n = 0
  for (let i = nodes.length - 1; i >= 0; i--) {
    if (nodes[i].n === name) {
      nodes.splice(i, 1)
      n++
    } else if (nodes[i].c) {
      n += recapDropAll(nodes[i].c, name)
    }
  }
  return n
}

function recapDrop(nodes, path, name) {
  let list = nodes
  for (const step of path.filter((s, i) => !(i === 0 && s === 'query'))) {
    const next = list.find((x) => recapLabel(x) === step)
    if (!next || !next.c) {
      list = null
      break
    }
    list = next.c
  }
  const i = list ? list.findIndex((x) => x.n === name) : -1
  let n
  if (i >= 0) {
    list.splice(i, 1)
    n = 1
  } else {
    n = recapDropAll(nodes, name)
  }
  recapPrune(nodes)
  return n > 0
}

function recapNum(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v * 10) / 10 : null
}

function recapImage(v) {
  const u = httpsUrl(v)
  return u && u.startsWith('https://static-cdn.jtvnw.net/') ? u : null
}

function recapCategories(list) {
  return arr(list)
    .slice(0, 10)
    .map((x) => {
      const c = x && typeof x === 'object' ? x.category : null
      if (!c || typeof c !== 'object') return null
      const name = str(c.name, 100)
      const display = str(c.displayName, 100) || name
      if (!display) return null
      const id = typeof c.id === 'string' && TWITCH_ID_RE.test(c.id) ? c.id : null
      return { id, name: name || display, displayName: display, boxArt: recapImage(c.avatarURL) }
    })
    .filter(Boolean)
}

function normRecap(d) {
  const v = d.viewerRecap && typeof d.viewerRecap === 'object' ? d.viewerRecap : null
  const c = d.creatorRecap && typeof d.creatorRecap === 'object' ? d.creatorRecap : null
  const viewer = v
    ? {
        hoursWatched: recapNum(v.totalHoursWatched),
        daysWatched: recapNum(v.distinctDaysWatched),
        chats: recapNum(v.totalChatsSent),
        subsGifted: recapNum(v.totalSubsGifted),
        hypeTrains: recapNum(v.totalHypeTrainsContributed),
        clips: recapNum(v.totalClipsCreated),
        channels: arr(v.topViewedChannels)
          .slice(0, 10)
          .map((x) => {
            const ch = x && typeof x === 'object' && x.channel && typeof x.channel === 'object' ? x.channel : null
            const owner = ch && ch.owner && typeof ch.owner === 'object' ? ch.owner : null
            const login = owner && typeof owner.login === 'string' ? owner.login.toLowerCase() : ''
            if (!CHANNEL_RE.test(login)) return null
            return {
              login,
              name: str(ch.displayName, 64) || login,
              avatar: recapImage(owner.profileImageURL),
              hours: recapNum(x.totalHoursWatched),
              chats: recapNum(x.totalChatsSent),
              points: recapNum(x.totalChannelPointsEarned),
            }
          })
          .filter(Boolean),
        categories: recapCategories(v.topCategoriesWatched),
        emotes: arr(v.topEmotes)
          .slice(0, 10)
          .map((x) => {
            const e = x && typeof x === 'object' && x.emote && typeof x.emote === 'object' ? x.emote : null
            if (!e || typeof e.id !== 'string' || !RECAP_EMOTE_RE.test(e.id)) return null
            return { id: e.id, text: str(e.text, 64) || '', count: recapNum(x.timesUsed) }
          })
          .filter(Boolean),
      }
    : null
  const creator = c
    ? {
        hoursStreamed: recapNum(c.totalHoursStreamed),
        streams: recapNum(c.totalStreams),
        peakViewers: recapNum(c.peakViewerCount),
        hoursWatchedByViewers: recapNum(c.totalHoursWatchedByViewers),
        newFollowers: recapNum(c.totalNewFollowers),
        newSubs: recapNum(c.totalNewSubs),
        chatMessages: recapNum(c.totalChatMessages),
        clips: recapNum(c.totalClips),
        hypeTrains: recapNum(c.totalHypeTrains),
        newAffiliate: c.isNewAffiliate === true,
        newPartner: c.isNewPartner === true,
        categories: recapCategories(c.topCategoriesStreamed),
      }
    : null
  const error = typeof d.error === 'string' && /^[A-Za-z0-9_ .-]{1,64}$/.test(d.error) ? d.error : null
  return { viewer, creator, error }
}

async function loadRecapYear(session, userId, year) {
  const spec = recapSpec(year, userId)
  for (let fix = 0; fix <= RECAP_MAX_FIXES; fix++) {
    const json = await gql({ operationName: 'TURecap', query: 'query TURecap { ' + recapRender(spec) + ' }' }, session)
    const data = json.data && json.data.annualRecap
    if (data && typeof data === 'object') return { recap: normRecap(data) }
    const err = arr(json.errors)[0]
    const msg = err && typeof err.message === 'string' ? err.message : ''
    const field = /Cannot query field "([A-Za-z0-9_]{1,64})" on type "[A-Za-z0-9_]{1,64}"/.exec(msg)
    if (
      field &&
      recapDrop(
        spec,
        arr(err.path).filter((s) => typeof s === 'string'),
        field[1],
      )
    )
      continue
    if (/does not exist in "AnnualRecapYear"|Unknown type "(Viewer|Creator)Recap/.test(msg)) return { missing: true }
    if (!msg) return { recap: null }
    throwGqlErrors(json)
  }
  throw new TuError('twitch', 'recap_fixes')
}

function recapYear(session, userId, year) {
  return cachedRead(session.fp + ':recap:' + year, LIMIT.recapMs, () => loadRecapYear(session, userId, year))
}

function recapLatest(session, userId) {
  return cachedRead(session.fp + ':recap:latest', LIMIT.recapLatestMs, async () => {
    const now = new Date().getUTCFullYear()
    for (let y = Math.max(now, RECAP_FIRST_YEAR); y >= RECAP_FIRST_YEAR; y--) {
      const r = await recapYear(session, userId, y)
      if (r.missing) continue
      if (y === now && y > RECAP_FIRST_YEAR && !(r.recap && (r.recap.viewer || r.recap.creator))) continue
      return y
    }
    return null
  })
}

async function opRecapGet(args, session) {
  const u = await sessionUser(session)
  const latest = await recapLatest(session, u.userId)
  if (latest === null) return { year: null, years: [], recap: null }
  const year = args.year === null || args.year > latest ? latest : args.year
  const r = await recapYear(session, u.userId, year)
  const years = []
  for (let y = latest; y >= RECAP_FIRST_YEAR; y--) years.push(y)
  return { year, years, recap: r.missing ? null : r.recap }
}

function uiLanguage() {
  let l = ''
  try {
    l = api.i18n && typeof api.i18n.getUILanguage === 'function' ? String(api.i18n.getUILanguage() || '') : ''
  } catch (e) {
    l = ''
  }
  l = l.replace(/_/g, '-')
  return /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,2}$/.test(l) ? l : 'en'
}

function recsChannels(sections) {
  const list = arr(sections).filter((s) => s && typeof s === 'object')
  const sec = list.find((s) => s.type === 'RECOMMENDED_SECTION') || list.find((s) => s.type === 'POPULAR_SECTION')
  const seen = new Set()
  const out = []
  for (const it of arr(sec && sec.items)) {
    if (out.length >= LIMIT.recsMax) break
    if (!it || it.__typename !== 'PersonalSectionChannel') continue
    const u = it.user && typeof it.user === 'object' ? it.user : null
    const c = it.content && typeof it.content === 'object' ? it.content : null
    if (!u || !c || c.__typename !== 'Stream') continue
    const login = typeof u.login === 'string' ? u.login.toLowerCase() : ''
    if (!CHANNEL_RE.test(login) || seen.has(login)) continue
    seen.add(login)
    const game = c.game && typeof c.game === 'object' ? c.game : null
    out.push({
      login,
      displayName: str(u.displayName, 64) || login,
      avatar: recapImage(u.profileImageURL),
      title: str(c.title, 300) || null,
      game: (game && str(game.displayName, 100)) || null,
      gameId: game && typeof game.id === 'string' && NUMERIC_ID_RE.test(game.id) ? game.id : null,
      viewers:
        typeof c.viewersCount === 'number' && Number.isFinite(c.viewersCount) && c.viewersCount >= 0 ? Math.trunc(c.viewersCount) : null,
      startedAt: typeof c.createdAt === 'string' && M3U8_DATE_RE.test(c.createdAt) ? c.createdAt : null,
      tags: arr(c.freeformTags)
        .map((t) => (t && typeof t.name === 'string' ? t.name.slice(0, 40) : ''))
        .filter(Boolean)
        .slice(0, 10),
    })
  }
  return out
}

async function loadRecs(session) {
  const json = await gql({ query: Q.recs }, session, { lang: uiLanguage() })
  const sections = json.data && json.data.personalSections
  if (!Array.isArray(sections)) {
    throwGqlErrors(json)
    throw new TuError('twitch', 'bad_response')
  }
  const channels = recsChannels(sections)
  mem.recs = { fp: session.fp, at: Date.now(), channels }
  save('recs')
  return { channels }
}

let recsLoading = null

async function opRecsGet(args, session) {
  const now = Date.now()
  const kept = mem.recs
  if (kept && kept.fp === session.fp && Array.isArray(kept.channels) && now >= kept.at && now - kept.at < LIMIT.recsMs) {
    return { channels: kept.channels }
  }
  if (recsLoading && recsLoading.fp === session.fp) return recsLoading.promise
  if (!takeSlot('recs', LIMIT.recsMs)) throw new TuError('rate_limited')
  const promise = loadRecs(session)
  recsLoading = { fp: session.fp, promise }
  try {
    return await promise
  } finally {
    if (recsLoading && recsLoading.promise === promise) recsLoading = null
  }
}

const OPS = {
  'points.get': opPointsGet,
  'points.claim': opPointsClaim,
  'watch.beat': opWatchBeat,
  'predictions.get': opPredictionsGet,
  'predictions.bet': opPredictionsBet,
  'polls.get': opPollsGet,
  'polls.vote': opPollsVote,
  'raid.join': opRaidJoin,
  'drops.get': opDropsGet,
  'drops.claim': opDropsClaim,
  'drops.pulse': opDropsPulse,
  'rewards.get': opRewardsGet,
  'rewards.redeem': opRewardsRedeem,
  'hq.master': opHqMaster,
  'hq.playlist': opHqPlaylist,
  'follow.get': opFollowGet,
  'follow.set': opFollowSet,
  'clips.create': opClipsCreate,
  'drops.inventory': opDropsInventory,
  'events.keep': opEventsKeep,
  'identity.get': opIdentityGet,
  'identity.channel': opIdentityChannel,
  'identity.setGlobal': opIdentitySetGlobal,
  'identity.setChannel': opIdentitySetChannel,
  'proxy.master': opProxyMaster,
  'proxy.settings': opProxySettings,
  'recap.get': opRecapGet,
  'recs.get': opRecsGet,
}

function asResponse(promise) {
  return promise.then(ok, (e) => (e instanceof TuError ? fail(e.code, e.detail) : fail('internal')))
}

async function handleSiteRequest(msg) {
  await loadState()
  const budget = msg.op === 'hq.playlist' ? takeGlobal('hq', LIMIT.hqPerMinute) : takeGlobal()
  if (!budget) return fail('rate_limited')
  if (typeof msg.id !== 'string' || msg.id.length < 1 || msg.id.length > 64) return fail('bad_args', 'id')
  const op = msg.op
  if (typeof op !== 'string' || !has(OP_ARGS, op)) return fail('unknown_op')
  const checked = checkArgs(op, msg.args)
  if (!checked.args) return fail('bad_args', checked.bad)
  const args = checked.args
  const settings = await getSettings()

  if (op === 'hello') {
    const proxies = settings.siteEnabled ? await usableProxySlots().catch(() => []) : []
    return ok({ protocol: PROTOCOL, version: VERSION, enabled: settings.siteEnabled, browser: BROWSER, proxies })
  }
  if (!settings.siteEnabled) {
    if (op === 'status') {
      return ok({ enabled: false, session: null, settings: { autoClaim: settings.autoClaim, allowSpend: settings.allowSpend } })
    }
    return fail('disabled')
  }
  const spend = SPEND_OPS.includes(op)
  if (spend) {
    if (!settings.allowSpend) return fail('spend_disabled')
    if (msg.activation !== true) return fail('needs_activation')
  }
  if (CLICK_OPS.includes(op) && msg.activation !== true) return fail('needs_activation')
  if (op === 'follow.set' && !takeSlot('follow', LIMIT.spendMs)) return fail('rate_limited')
  if (op === 'clips.create' && !takeSlot('clip', LIMIT.clipMs)) return fail('rate_limited')
  if (op.startsWith('identity.set') && !takeSlot('identity', LIMIT.spendMs)) return fail('rate_limited')
  if (op === 'proxy.settings' && !takeSlot('proxySettings', LIMIT.proxySettingsMs)) return fail('rate_limited')
  if (op === 'raid.join') {
    const s = await readSession().catch(() => null)
    const prev = s ? mem.raidJoins[s.fp + ':' + args.raidId] : null
    const now = Date.now()
    if (prev && prev.res && prev.at <= now && now - prev.at < LIMIT.raidKeepMs) return prev.res
    if (!takeSlot('raid:' + args.channel, LIMIT.raidMs)) return fail('rate_limited')
  }
  if (op === 'points.claim' && !takeSlot('claim', LIMIT.claimMs)) return fail('rate_limited')
  if (op === 'watch.beat' && !takeSlot('beat:' + args.channel, LIMIT.beatMs)) return fail('rate_limited')
  if (op === 'drops.claim' && !takeSlot('dropsClaim', LIMIT.dropsClaimMs)) return fail('rate_limited')
  if (op === 'drops.pulse' && !takeSlot('pulse:' + args.channel, LIMIT.pulseMs)) return fail('rate_limited')
  if (spend && !takeSlot('spend', LIMIT.spendMs)) return fail('rate_limited')

  try {
    if (op === 'status') return ok(await opStatus(settings))
    if (NO_SESSION_OPS.includes(op) || (op === 'hq.playlist' && isProxyVariant(mem.hq[args.id]))) {
      return await asResponse(OPS[op](args, null, settings))
    }
    const session = await readSession()
    if (!session) {
      hermesClose()
      return fail('no_session')
    }
    const res = await asResponse(OPS[op](args, session, settings))
    return op === 'raid.join' ? rememberRaid(session.fp + ':' + args.raidId, res) : res
  } catch (e) {
    return e instanceof TuError ? fail(e.code, e.detail) : fail('internal')
  }
}

async function popupState() {
  const settings = await getSettings()
  const out = { version: VERSION, browser: BROWSER, settings, session: { state: 'none' }, integrity: null }
  const s = await readSession()
  if (!s) return out
  try {
    const u = await sessionUser(s)
    out.session = { state: 'ok', login: u.login, userId: u.userId }
  } catch (e) {
    out.session = { state: e instanceof TuError && e.code === 'no_session' ? 'invalid' : 'error' }
  }
  const it = mem.integrity
  if (it && it.fp === s.fp && it.expiresAt > Date.now()) out.integrity = { until: it.expiresAt }
  return out
}

async function runDiagnose() {
  const out = { session: null, integrity: null }
  const s = await readSession()
  if (!s) {
    out.session = { ok: false, code: 'no_session' }
    return out
  }
  try {
    const u = await sessionUser(s, true)
    out.session = { ok: true, login: u.login, userId: u.userId, clientId: u.clientId, token: mask(s.token) }
  } catch (e) {
    const code = e instanceof TuError ? e.code : 'internal'
    out.session = { ok: false, code: code === 'no_session' ? 'invalid' : code, detail: e instanceof TuError ? safeDetail(e.detail) : '' }
    return out
  }
  try {
    const it = await getIntegrity(s, { force: true, manual: true })
    out.integrity = { ok: true, token: mask(it.token), until: it.expiresAt, device: mask(it.deviceId), via: it.via }
  } catch (e) {
    out.integrity = { ok: false, detail: safeDetail(lastMintFail) }
  }
  return out
}

let diagnosing = null

async function handlePopup(msg) {
  await loadState()
  if (msg.cmd === 'state') return popupState()
  if (msg.cmd === 'diagnose') {
    if (!diagnosing)
      diagnosing = runDiagnose().finally(() => {
        diagnosing = null
      })
    return diagnosing
  }
  if (msg.cmd === 'proxyState') {
    return { status: mem.proxyStatus, active: route.slot && Date.now() - route.last < LIMIT.proxyIdleMs ? route.slot : 0, browser: BROWSER }
  }
  if (msg.cmd === 'proxyTest' && typeof msg.slot === 'number') return testProxy(msg.slot)
  return null
}

function fromSite(sender) {
  if (!sender || sender.id !== api.runtime.id) return false
  if (sender.frameId !== 0) return false
  if (!sender.tab || typeof sender.tab.id !== 'number' || sender.tab.incognito) return false
  const origin = originOf(sender.url)
  if (!origin || !SITE_ORIGINS.includes(origin)) return false
  if (typeof sender.origin === 'string' && sender.origin !== origin) return false
  return true
}

function fromExtensionPage(sender) {
  return !!sender && sender.id === api.runtime.id && typeof sender.url === 'string' && sender.url.startsWith(EXTENSION_BASE)
}

api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return false
  if (msg.tuPopup === 1) {
    if (!fromExtensionPage(sender)) return false
    handlePopup(msg).then(sendResponse, () => sendResponse(null))
    return true
  }
  if (msg.tuConnect === 1 && msg.kind === 'site') {
    if (fromSite(sender)) wearSite(sender.tab.id, msg.site)
    return false
  }
  // only what the window shows: the site keeps the accounts
  if (msg.tuConnect === 1 && msg.kind === 'accounts') {
    if (fromSite(sender) && typeof msg.kick === 'string' && /^[\w-]{0,60}$/.test(msg.kick)) {
      api.storage.local.set({ accounts: { kick: msg.kick, youtube: msg.youtube === true } }).catch(() => {})
    }
    return false
  }
  if (msg.tuConnect === 1 && msg.kind === 'op') {
    if (!fromSite(sender)) return false
    handleSiteRequest(msg).then(sendResponse, () => sendResponse(fail('internal')))
    return true
  }
  return false
})

// the button over that tab. the browser puts ours back when the page changes
const SITE_ICONS = { twitch: 'icon', kick: 'kick', youtube: 'youtube' }

function wearSite(tabId, site) {
  if (!Object.prototype.hasOwnProperty.call(SITE_ICONS, site)) return
  const path = {}
  for (const size of [16, 32]) path[size] = '/icons/' + SITE_ICONS[site] + '-' + size + '.png'
  api.action.setIcon({ tabId, path }).catch(() => {})
}

async function siteTabs() {
  let tabs = []
  try {
    tabs = await api.tabs.query({ url: SITE_ORIGINS.map((o) => o + '/*') })
  } catch (e) {
    tabs = []
  }
  return arr(tabs).filter((t) => t && typeof t.id === 'number' && !t.incognito && !t.discarded && SITE_ORIGINS.includes(originOf(t.url)))
}

async function announceToSite() {
  const settings = await getSettings()
  const proxies = settings.siteEnabled ? await usableProxySlots().catch(() => []) : []
  for (const t of await siteTabs()) {
    try {
      const p = api.tabs.sendMessage(t.id, { tuConnect: 1, kind: 'announce', enabled: settings.siteEnabled, proxies }, { frameId: 0 })
      if (p && typeof p.catch === 'function') p.catch(() => {})
    } catch (e) {}
  }
}

// Chrome does not inject content scripts into tabs already open
async function injectIntoSiteTabs() {
  for (const t of await siteTabs()) {
    try {
      await api.scripting.executeScript({ target: { tabId: t.id }, files: ['content.js'] })
    } catch (e) {}
  }
}

// checked at every start: Firefox can lose it when it restarts
const REDIRECTS = [
  {
    id: 'tu-open-on-site',
    setting: 'openOnSite',
    matches: ['https://www.twitch.tv/*', 'https://twitch.tv/*', 'https://m.twitch.tv/*', 'https://clips.twitch.tv/*'],
  },
  { id: 'tu-open-kick', setting: 'openKick', matches: ['https://kick.com/*', 'https://www.kick.com/*'] },
  // only the links to a channel's live: the site has none of its other videos
  {
    id: 'tu-open-youtube',
    setting: 'openYoutube',
    matches: ['www', 'm'].flatMap((host) => ['@*', 'channel/*'].map((path) => `https://${host}.youtube.com/${path}/live*`)),
  },
]

async function syncRedirect(settings) {
  const s = api.scripting
  if (!s || typeof s.getRegisteredContentScripts !== 'function') return
  for (const { id, setting, matches } of REDIRECTS) {
    const on = Boolean(settings && settings.siteEnabled !== false && settings[setting])
    try {
      const current = await s.getRegisteredContentScripts({ ids: [id] })
      if (on && !current.length) {
        await s.registerContentScripts([{ id, matches, js: ['redirect.js'], runAt: 'document_start', allFrames: false }])
      } else if (!on && current.length) {
        await s.unregisterContentScripts({ ids: [id] })
      }
    } catch (e) {}
  }
}

api.runtime.onInstalled.addListener(() => {
  getSettings()
    .then((s) => api.storage.local.set({ settings: s }))
    .catch(() => {})
  injectIntoSiteTabs().catch(() => {})
})

api.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes && changes.settings) {
    announceToSite().catch(() => {})
    const next = changes.settings.newValue
    if (next && next.siteEnabled === false) {
      hermesClose()
      if (route.slot) dropProxyRoute()
    }
    syncRedirect(next).catch(() => {})
  }
  if (area === 'local' && changes && changes[PROXY_KEY]) {
    announceToSite().catch(() => {})
    onProxiesChanged().catch(() => {})
  }
})

for (const ev of [api.permissions && api.permissions.onAdded, api.permissions && api.permissions.onRemoved]) {
  try {
    if (ev && typeof ev.addListener === 'function') {
      ev.addListener(() => {
        announceToSite().catch(() => {})
        getSettings()
          .then(syncRedirect)
          .catch(() => {})
        proxyAllowed()
          .then((yes) => {
            if (!yes && route.slot) dropProxyRoute()
          })
          .catch(() => {})
      })
    }
  } catch (e) {}
}

try {
  if (api.runtime.onStartup) api.runtime.onStartup.addListener(clearStaleProxy)
} catch (e) {}
clearStaleProxy()

getSettings()
  .then(syncRedirect)
  .catch(() => {})

// content scripts must not read these
for (const area of [api.storage.session, api.storage.local]) {
  try {
    if (area && typeof area.setAccessLevel === 'function') {
      const p = area.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
      if (p && typeof p.catch === 'function') p.catch(() => {})
    }
  } catch (e) {}
}

cleanupMintTab().catch(() => {})
