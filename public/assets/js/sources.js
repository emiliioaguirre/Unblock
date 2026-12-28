const OWN = globalThis.TU_CONFIG?.liveSources ?? []
export const DEFAULT_SOURCES = OWN.length ? OWN : [{ id: 'bg', url: 'https://bg.twitchunblock.tech' }, { id: 'twitch' }]
const KEY = 'tu_sources'
// only our domain and config.js, so a hijacked Worker can't send anyone elsewhere
const RELAY = /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,40}[a-z0-9])?\.){1,3}twitchunblock\.tech$/
const isRelay = (url) => RELAY.test(url) || OWN.some((s) => s.url === url)
const TAKEN = /^(?:auto|account|worker|unknown|other|custom\d?|proxy\d?|as|pp|al2?|eu2?)$/

export function cleanSources(raw) {
  if (!Array.isArray(raw) || !raw.length || raw.length > 12) return null
  const out = []
  for (const x of raw) {
    const id = typeof x?.id === 'string' ? x.id : ''
    if (!/^[a-z][a-z0-9]{1,11}$/.test(id) || TAKEN.test(id) || out.some((s) => s.id === id)) continue
    if (id === 'twitch') {
      out.push({ id })
      continue
    }
    if (typeof x.url !== 'string' || !isRelay(x.url)) continue
    out.push({
      id,
      url: x.url,
      ...(/^[A-Z]{2}$/.test(x.country || '') ? { country: x.country } : {}),
      ...(typeof x.name === 'string' && x.name.trim() ? { name: x.name.trim().slice(0, 40) } : {}),
    })
  }
  if (!out.some((s) => s.id === 'twitch')) out.push({ id: 'twitch' })
  return out
}

export function storedSources() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || 'null')
    // a list saved before config.js changed would hide the new relays
    const list = OWN.length && v?.own !== JSON.stringify(OWN) ? null : cleanSources(v?.list)
    if (list) return { list, at: Number(v.at) || 0 }
  } catch {}
  return { list: DEFAULT_SOURCES, at: 0 }
}
export function storeSources(list) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ list, at: Date.now(), ...(OWN.length ? { own: JSON.stringify(OWN) } : {}) }))
  } catch {}
}

// clients ignore the unknown source mine, it marks the original order as a real choice
const ORIGIN = ['bg', 'twitch']
const MINE = 'mine'
const isPersonal = (id) => /^(?:custom|proxy)\d?$/.test(id)

export function completeOrder(saved, ids, known = () => false) {
  const at = saved.indexOf(ORIGIN[0])
  const auto = at >= 0 && saved[at + 1] === ORIGIN[1] && saved.filter((id) => !isPersonal(id)).length === ORIGIN.length
  const list = auto ? [...saved.slice(0, at), ...ids, ...saved.slice(at + ORIGIN.length)] : saved
  const out = list.filter((id, i) => (ids.includes(id) || (isPersonal(id) && known(id))) && list.indexOf(id) === i)
  for (const [n, id] of ids.entries()) {
    if (out.includes(id)) continue
    const before = ids
      .slice(0, n)
      .reverse()
      .find((x) => out.includes(x))
    const i = before ? out.indexOf(before) : out.findIndex((x) => ids.includes(x))
    if (i < 0) out.push(id)
    else out.splice(i + 1, 0, id)
  }
  return out
}

export function orderToSave(order, ids) {
  const own = order.filter((id) => !isPersonal(id)).join()
  const at = order.indexOf(ids[0])
  if (own === ids.join() && order.slice(at, at + ids.length).join() === own)
    return [...order.slice(0, at), ...ORIGIN, ...order.slice(at + ids.length)]
  return own === ORIGIN.join() ? [...order, MINE] : order
}
