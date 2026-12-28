import { gql } from '../api.js'

const globals = new Map()
const channels = new Map()
const KEEP_UNHELD = 4
const holders = new Map()
let lastChannelId = null
const NO_EMOTES = new Map()
const idOf = (v) => (v ? String(v) : null)
const channelMap = (channelId) => channels.get(channelId === undefined ? lastChannelId : idOf(channelId))?.map ?? NO_EMOTES
const twitchSeen = new Map()
const TWITCH_SEEN_MAX = 1000

let globalsPromise = null
const personal = new Map()

async function getJSON(url) {
  // the timeout only covers the wait for a response, not a slow download
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 8000)
  let res
  try {
    res = await fetch(url, { signal: ctrl.signal })
  } catch {
    return undefined
  } finally {
    clearTimeout(timer)
  }
  if (!res.ok) return res.status >= 500 || res.status === 429 ? undefined : null
  try {
    return await res.json()
  } catch {
    return undefined
  }
}

export function loadGlobalEmotes() {
  globalsPromise ??= (async () => {
    const [bttv, ffz, stv] = await Promise.all([
      getJSON('https://api.betterttv.net/3/cached/emotes/global'),
      getJSON('https://api.frankerfacez.com/v1/set/global'),
      getJSON('https://7tv.io/v3/emote-sets/global'),
    ])
    for (const e of readBTTV(bttv, 'global')) globals.set(e.name, e)
    for (const e of readFFZSets(ffz?.sets, 'global')) globals.set(e.name, e)
    for (const e of read7TV(stv?.emotes, 'global')) globals.set(e.name, e)
    // undefined means the request failed: try again next time
    if ([bttv, ffz, stv].includes(undefined)) globalsPromise = null
  })()
  return globalsPromise
}

export function loadChannelEmotes(channelId, login, holder = null) {
  const id = idOf(channelId)
  holders.set(holder, id)
  lastChannelId = id
  const known = id ? channels.get(id) : undefined
  if (known) {
    channels.delete(id)
    channels.set(id, known)
  }
  const held = new Set(holders.values())
  const unheld = [...channels.keys()].filter((key) => !held.has(key))
  for (const key of unheld.slice(0, -KEEP_UNHELD)) channels.delete(key)
  if (!id) return Promise.resolve()
  if (known && !known.retry) return known.promise
  const rec = { map: new Map(), shadowed: new Map(), promise: null, retry: false }
  channels.set(id, rec)
  rec.promise = readChannelEmotes(rec, id, login)
  return rec.promise
}

export function releaseChannelEmotes(holder = null) {
  holders.delete(holder)
}

async function readChannelEmotes(rec, channelId, login) {
  const [bttv, ffz, stv] = await Promise.all([
    getJSON(`https://api.betterttv.net/3/cached/users/twitch/${channelId}`),
    getJSON(`https://api.frankerfacez.com/v1/room/${login}`),
    getJSON(`https://7tv.io/v3/users/twitch/${channelId}`),
  ])
  if (channels.get(channelId) !== rec) return
  const channel = rec.map
  for (const e of readBTTV(bttv?.channelEmotes, 'channel', login)) channel.set(e.name, e)
  for (const e of readBTTV(bttv?.sharedEmotes, 'channel')) channel.set(e.name, e)
  for (const e of readFFZSets(ffz?.sets, 'channel')) channel.set(e.name, e)
  for (const e of read7TV(stv?.emote_set?.emotes, 'channel')) channel.set(e.name, e)
  if ([bttv, ffz, stv].includes(undefined)) rec.retry = true
}

export async function thirdPartyEmotes(channelId, login) {
  const [bttv, ffz] = await Promise.all([
    getJSON(`https://api.betterttv.net/3/cached/users/twitch/${channelId}`),
    getJSON(`https://api.frankerfacez.com/v1/room/${login}`),
  ])
  return {
    bttv: [...readBTTV(bttv?.channelEmotes, 'channel', login), ...readBTTV(bttv?.sharedEmotes, 'channel')],
    ffz: readFFZSets(ffz?.sets, 'channel'),
  }
}

function readBTTV(arr, scope, login) {
  if (!Array.isArray(arr)) return []
  return arr
    .filter((o) => typeof o?.id === 'string' && typeof o?.code === 'string')
    .map((o) => ({
      id: o.id,
      name: o.code,
      url: `https://cdn.betterttv.net/emote/${o.id}/2x`,
      source: 'bttv',
      scope,
      by: o.user?.displayName || o.user?.name || login || undefined,
      mod: Boolean(o.modifier),
    }))
}

const absURL = (u) => (u.startsWith('//') ? `https:${u}` : u)

function readFFZSets(sets, scope) {
  if (!sets || typeof sets !== 'object') return []
  const out = []
  for (const set of Object.values(sets)) {
    if (!Array.isArray(set?.emoticons)) continue
    for (const o of set.emoticons) {
      // `urls` only holds a still image of animated emotes
      const raw = o?.animated?.['2'] ?? o?.urls?.['2'] ?? o?.urls?.['1']
      if (typeof o?.name !== 'string' || typeof raw !== 'string') continue
      const large = o.animated?.['4'] ?? o.urls?.['4']
      out.push({
        id: String(o.id),
        name: o.name,
        url: absURL(raw),
        source: 'ffz',
        scope,
        large: typeof large === 'string' ? absURL(large) : undefined,
        by: o.owner?.display_name || o.owner?.name || undefined,
        mod: Boolean(o.modifier),
      })
    }
  }
  return out
}

function read7TV(arr, scope) {
  if (!Array.isArray(arr)) return []
  const out = []
  for (const o of arr) {
    const host = o?.data?.host?.url
    if (typeof o?.id !== 'string' || typeof o?.name !== 'string' || typeof host !== 'string') continue
    const orig = o.data.name
    out.push({
      id: o.id,
      name: o.name,
      url: `https:${host}/2x.webp`,
      source: '7tv',
      scope,
      large: `https:${host}/4x.webp`,
      by: o.data.owner?.display_name || undefined,
      orig: typeof orig === 'string' && orig !== o.name ? orig : undefined,
      // data.flags is only the author's suggested setting
      zw: ((o.flags ?? 0) & 1) === 1,
    })
  }
  return out
}

export function findEmote(source, id, channelId) {
  if (!source || !id) return null
  const match = (e) => e.source === source && e.id === id
  for (const e of channelMap(channelId).values()) if (match(e)) return e
  for (const map of personal.values()) for (const e of map.values()) if (match(e)) return e
  for (const e of globals.values()) if (match(e)) return e
  return null
}

export function resolveEmote(name, userId, channelId) {
  return channelMap(channelId).get(name) ?? (userId ? personal.get(String(userId))?.get(name) : null) ?? globals.get(name) ?? null
}

export function twitchEmote(id, name) {
  const existing = twitchSeen.get(name)
  if (existing) {
    twitchSeen.delete(name)
    twitchSeen.set(name, existing)
    return existing
  }
  const emote = {
    id,
    name,
    url: `https://static-cdn.jtvnw.net/emoticons/v2/${id}/default/dark/2.0`,
    source: 'twitch',
  }
  twitchSeen.set(name, emote)
  if (twitchSeen.size > TWITCH_SEEN_MAX) twitchSeen.delete(twitchSeen.keys().next().value)
  return emote
}

// Twitch never echoes our messages: match emotes by name, only in sets the account can use
const ownSets = new Map()
const ownSetOwners = new Map()
// GQL refuses more than 15 aliases per request
const SETS_PER_QUERY = 15

export function loadOwnEmotes(ids) {
  const todo = [...new Set(ids)].filter((id) => /^[\w-]{1,64}$/.test(id) && !ownSets.has(id)).slice(0, 300)
  const parts = []
  for (let i = 0; i < todo.length; i += SETS_PER_QUERY) {
    const part = todo.slice(i, i + SETS_PER_QUERY)
    for (const id of part) ownSets.set(id, null)
    const vars = Object.fromEntries(part.map((id, k) => [`s${k}`, id]))
    const query = `query(${part.map((_, k) => `$s${k}: ID!`).join(', ')}) {
      ${part.map((_, k) => `s${k}: emoteSet(id: $s${k}) { id owner { id login displayName profileImageURL(width: 50) } emotes { id token type } }`).join('\n')}
    }`
    parts.push(
      gql(query, vars)
        .then((data) => {
          if (!data) throw new Error('vide')
          part.forEach((id, k) => {
            const set = data[`s${k}`]
            const map = new Map()
            for (const e of set?.emotes ?? []) {
              if (e?.id && e.token)
                map.set(e.token, {
                  id: e.id,
                  name: e.token,
                  url: `https://static-cdn.jtvnw.net/emoticons/v2/${e.id}/default/dark/2.0`,
                  source: 'twitch',
                  kind: e.type ?? '',
                })
            }
            ownSets.set(id, map)
            ownSetOwners.set(id, readOwner(set?.owner))
          })
          return true
        })
        .catch(() => {
          for (const id of part) if (ownSets.get(id) === null) ownSets.delete(id)
          return false
        }),
    )
  }
  return Promise.all(parts).then((done) => done.includes(true))
}

function readOwner(o) {
  if (!o?.id || typeof o.login !== 'string' || !o.login) return null
  const pic = o.profileImageURL
  return {
    id: String(o.id),
    login: o.login,
    name: o.displayName || o.login,
    avatar: typeof pic === 'string' && pic.startsWith('https://') ? pic : null,
  }
}

const CHANNEL_KINDS = new Set(['SUBSCRIPTIONS', 'FOLLOWER', 'BITS_BADGE_TIERS', 'CHANNEL_POINTS'])

function setOrder(a, b) {
  const x = /^\d{1,15}$/.test(a)
  const y = /^\d{1,15}$/.test(b)
  if (x && y) return Number(a) - Number(b)
  if (x !== y) return x ? -1 : 1
  return a < b ? -1 : a > b ? 1 : 0
}

export function ownEmoteGroups(ids, channelId, channelLogin) {
  const login = String(channelLogin ?? '').toLowerCase()
  const here = (o) =>
    Boolean(o) && ((channelId != null && o.id === String(channelId)) || (Boolean(login) && o.login.toLowerCase() === login))
  const channels = new Map()
  const twitch = []
  const seen = new Set()
  for (const id of [...new Set(ids ?? [])].sort(setOrder)) {
    const map = ownSets.get(id)
    if (!map) continue
    for (const e of map.values()) {
      if (e.kind === 'SMILIES' || !/^\w+$/.test(e.name)) continue
      const owner = CHANNEL_KINDS.has(e.kind) ? (ownSetOwners.get(id) ?? null) : null
      if (e.kind === 'FOLLOWER' && !here(owner)) continue
      if (seen.has(e.id)) continue
      seen.add(e.id)
      if (!owner) {
        twitch.push(e)
        continue
      }
      if (!channels.has(owner.id)) channels.set(owner.id, { ...owner, emotes: [] })
      channels.get(owner.id).emotes.push(e)
    }
  }
  const groups = [...channels.values()].sort(
    (a, b) => Number(here(b)) - Number(here(a)) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
  )
  if (twitch.length) groups.push({ id: 'twitch', login: 'twitch', name: 'Twitch', avatar: null, emotes: twitch })
  return groups
}

export function ownTwitchEmote(name, ids) {
  for (const id of ids ?? []) {
    const e = ownSets.get(id)?.get(name)
    if (e) return e
  }
  return null
}

export function suggestEmotes(prefix, limit = 8, channelId) {
  const kw = prefix.toLowerCase()
  if (!kw) return []
  const starts = []
  const contains = []
  for (const e of pool(channelId)) {
    const n = e.name.toLowerCase()
    if (n.startsWith(kw)) starts.push(e)
    else if (n.includes(kw)) contains.push(e)
  }
  const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
  return [...starts.sort(byName), ...contains.sort(byName)].slice(0, limit)
}

function pool(channelId) {
  const all = new Map()
  for (const [n, e] of channelMap(channelId)) all.set(n, e)
  for (const [n, e] of twitchSeen) if (!all.has(n)) all.set(n, e)
  for (const [n, e] of globals) if (!all.has(n)) all.set(n, e)
  return all.values()
}

export function emoteCatalog(channelId) {
  const channel = channelMap(channelId)
  const seen = new Set(channel.keys())
  const chan = [...channel.values()]
  const global = [...twitchSeen.values(), ...globals.values()].filter((e) => {
    if (seen.has(e.name)) return false
    seen.add(e.name)
    return true
  })
  return { channel: chan, global }
}
let bttvSocket = null
const bttvWatchers = new Map()
const bttvJoined = new Set()
let bttvRetry = 2000

function bttvSend(name, data) {
  if (bttvSocket?.readyState === 1) bttvSocket.send(JSON.stringify({ name, data }))
}

export function joinBttvLive(channelId, holder = null) {
  if (!channelId) return
  bttvWatchers.set(holder, String(channelId))
  bttvSync()
}

export function leaveBttvLive(holder = null) {
  if (!bttvWatchers.delete(holder)) return
  bttvSync()
}

function bttvSync() {
  const want = new Set(bttvWatchers.values())
  if (!want.size) {
    for (const id of bttvJoined) bttvSend('part_channel', { name: `twitch:${id}` })
    bttvJoined.clear()
    const ws = bttvSocket
    bttvSocket = null
    ws?.close()
    return
  }
  if (!bttvSocket || bttvSocket.readyState > 1) return connectBttv()
  if (bttvSocket.readyState !== 1) return
  for (const id of [...bttvJoined]) {
    if (want.has(id)) continue
    bttvSend('part_channel', { name: `twitch:${id}` })
    bttvJoined.delete(id)
  }
  for (const id of want) {
    if (bttvJoined.has(id)) continue
    bttvSend('join_channel', { name: `twitch:${id}` })
    bttvJoined.add(id)
  }
}

function connectBttv() {
  let ws
  try {
    ws = new WebSocket('wss://sockets.betterttv.net/ws')
  } catch {
    return
  }
  bttvSocket = ws
  bttvJoined.clear()
  ws.onopen = () => {
    if (bttvSocket !== ws) return
    bttvRetry = 2000
    bttvSync()
  }
  ws.onmessage = (ev) => onBttvEvent(ev.data)
  ws.onclose = () => {
    if (bttvSocket !== ws) return
    bttvSocket = null
    bttvJoined.clear()
    if (!bttvWatchers.size) return
    setTimeout(() => {
      if (!bttvSocket && bttvWatchers.size) connectBttv()
    }, bttvRetry)
    bttvRetry = Math.min(60_000, bttvRetry * 2)
  }
}

function onBttvEvent(raw) {
  let evt
  try {
    evt = JSON.parse(raw)
  } catch {
    return
  }
  const d = evt?.data ?? {}
  const chan = String(d.channel ?? '')
    .split(':')
    .pop()
  const rec = chan ? channels.get(chan) : null
  if (evt.name === 'lookup_user') {
    if (!d.pro || !d.providerId || !Array.isArray(d.emotes) || !d.emotes.length) return
    const map = new Map(readBTTV(d.emotes, 'personal').map((e) => [e.name, { ...e, personal: true }]))
    if (!map.size) return
    personal.delete(String(d.providerId))
    personal.set(String(d.providerId), map)
    if (personal.size > 500) personal.delete(personal.keys().next().value)
  } else if ((evt.name === 'emote_create' || evt.name === 'emote_update') && rec && d.emote?.id) {
    const channel = rec.map
    const old = [...channel.values()].find((e) => e.source === 'bttv' && e.id === d.emote.id)
    const code = d.emote.code ?? old?.name
    if (!code) return
    if (old) unshadow(rec, old.name)
    const prev = channel.get(code)
    if (prev && prev.source !== 'bttv') rec.shadowed.set(code, prev)
    channel.set(code, {
      id: d.emote.id,
      name: code,
      url: `https://cdn.betterttv.net/emote/${d.emote.id}/2x`,
      source: 'bttv',
      scope: 'channel',
      by: d.emote.user?.displayName || d.emote.user?.name || old?.by,
      mod: old?.mod ?? false,
    })
  } else if (evt.name === 'emote_delete' && rec && d.emoteId) {
    const old = [...rec.map.values()].find((e) => e.source === 'bttv' && e.id === d.emoteId)
    if (old) unshadow(rec, old.name)
  }
}

function unshadow(rec, name) {
  rec.map.delete(name)
  const prev = rec.shadowed.get(name)
  if (prev) {
    rec.map.set(name, prev)
    rec.shadowed.delete(name)
  }
}
