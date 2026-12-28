import { gql } from '../api.js'

const globalBadges = {}
const globalTitles = {}
let globalsPromise = null
const channels = new Map()
const KEEP_UNHELD = 4
const holders = new Map()
let lastLogin = null
const channelOf = (login) => channels.get(login === undefined ? lastLogin : login || null)

function index(list, into, titles) {
  for (const b of list ?? []) {
    if (!b?.setID || !b?.imageURL) continue
    ;(into[b.setID] ??= {})[b.version] = b.imageURL
    if (b.title) (titles[b.setID] ??= {})[b.version] = { title: b.title, description: b.description ?? '' }
  }
}

// Twitch can fail with http 200 and no list: a failure isn't cached
export function loadGlobalBadges() {
  globalsPromise ??= gql('query { badges { setID version title description imageURL(size: DOUBLE) } }')
    .then((d) => {
      if (!Array.isArray(d?.badges)) throw new Error('badges')
      index(d.badges, globalBadges, globalTitles)
    })
    .catch(() => {
      globalsPromise = null
    })
  return globalsPromise
}

export function loadChannelBadges(login, holder = null) {
  const key = login || null
  holders.set(holder, key)
  lastLogin = key
  const known = key ? channels.get(key) : undefined
  if (known) {
    channels.delete(key)
    channels.set(key, known)
  }
  const held = new Set(holders.values())
  const unheld = [...channels.keys()].filter((k) => !held.has(k))
  for (const k of unheld.slice(0, -KEEP_UNHELD)) channels.delete(k)
  if (!key) return Promise.resolve()
  if (known && !known.retry) return known.promise
  const rec = { badges: {}, titles: {}, promise: null, retry: false }
  channels.set(key, rec)
  rec.promise = readChannelBadges(rec, key)
  return rec.promise
}

export function releaseChannelBadges(holder = null) {
  holders.delete(holder)
}

async function readChannelBadges(rec, login) {
  try {
    const d = await gql(
      'query($l: String!) { user(login: $l) { broadcastBadges { setID version title description imageURL(size: DOUBLE) } } }',
      { l: login },
    )
    if (channels.get(login) !== rec) return
    if (!d?.user) throw new Error('badges')
    index(d.user.broadcastBadges, rec.badges, rec.titles)
  } catch {
    if (channels.get(login) === rec) rec.retry = true
  }
}

export function resolveBadge(set, version, login) {
  return channelOf(login)?.badges[set]?.[version] ?? globalBadges[set]?.[version] ?? ''
}

export function badgeInfo(set, version, login) {
  const pick = (titles) => (version ? titles[set]?.[version] : Object.values(titles[set] ?? {})[0])
  const own = channelOf(login)
  return (own ? pick(own.titles) : null) ?? pick(globalTitles) ?? null
}

export function parseBadgeTag(raw, login) {
  if (!raw) return []
  const out = []
  for (const part of raw.split(',')) {
    const [set, version] = part.split('/')
    if (!set || !version) continue
    const url = resolveBadge(set, version, login)
    if (url) out.push({ id: `${set}/${version}`, set, url, title: badgeInfo(set, version, login)?.title ?? '' })
  }
  return out
}
