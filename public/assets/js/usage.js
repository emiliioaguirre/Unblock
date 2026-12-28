import { API_URL, noteQuotaHint, quotaPaused } from './api.js'
import { uid } from './util.js'
import { connect, usageFields } from './connect.js'

export const SITE_VERSION = '2026.12.24'
const ID_KEY = 'tu_install_id'
const LAST_KEY = 'tu_last_ping'
const EV_KEY = 'tu_usage_ev'
const ADH_KEY = 'tu_usage_adh'
const PING_EVERY = 60 * 60 * 1000

export function installId() {
  let id = null
  try {
    id = localStorage.getItem(ID_KEY)
  } catch {}
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) {
    id = uid()
    if (!/^[0-9a-f-]{36}$/i.test(id)) {
      id = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0
        return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16)
      })
    }
    try {
      localStorage.setItem(ID_KEY, id)
    } catch {}
  }
  return id
}

function post(body) {
  // no Authorization header or JSON type, so the browser skips the preflight request
  let token = null
  try {
    token = localStorage.getItem(globalThis.TU_CONFIG?.tokenKey || 'twitch_token')
  } catch {}
  return fetch(`${API_URL}/api/ping`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
    body: JSON.stringify(token ? { ...body, auth: token } : body),
    keepalive: true,
  })
}

// with blocked storage, each visit would count as a new person
function storageWorks() {
  try {
    localStorage.setItem('tu_probe', '1')
    const ok = localStorage.getItem('tu_probe') === '1'
    localStorage.removeItem('tu_probe')
    return ok
  } catch {
    return false
  }
}

let warm = null
function visibleFor(ms) {
  warm ??= new Promise((resolve) => {
    let left = ms,
      since = 0,
      timer = null
    const check = () => {
      clearTimeout(timer)
      if (since) {
        left -= Date.now() - since
        since = 0
      }
      if (left <= 0) {
        document.removeEventListener('visibilitychange', check)
        return resolve()
      }
      if (!document.hidden) {
        since = Date.now()
        timer = setTimeout(check, left)
      }
    }
    document.addEventListener('visibilitychange', check)
    check()
  })
  return warm
}

export function count(event, enabled) {
  if (!enabled) return
  try {
    const all = JSON.parse(localStorage.getItem(EV_KEY) || '{}')
    all[event] = (all[event] || 0) + 1
    localStorage.setItem(EV_KEY, JSON.stringify(all))
  } catch {}
}

const AD_SOURCES = new Set(['as', 'pp', 'al', 'al2', 'eu', 'eu2', 'bg', 'custom', 'proxy', 'worker', 'account', 'twitch'])

export function countAdBreak(enabled, { source, roll } = {}) {
  if (!enabled) return
  count('live_ad_break', true)
  try {
    const src = String(source || '')
      .toLowerCase()
      .replace(/^(custom|proxy)[2-5]$/, '$1')
    const key = [
      new Date().toISOString().slice(0, 13),
      src.startsWith('account') ? 'account' : AD_SOURCES.has(src) || /^x[a-z]{2}\d?$/.test(src) ? src : 'other',
      roll === 'pre' || roll === 'mid' ? roll : 'x',
    ].join('|')
    const hours = pendingAdHours()
    hours[key] = (hours[key] || 0) + 1
    localStorage.setItem(ADH_KEY, JSON.stringify(hours))
  } catch {}
}

function pendingAdHours() {
  let all = {}
  try {
    all = JSON.parse(localStorage.getItem(ADH_KEY) || '{}') || {}
  } catch {}
  const oldest = new Date(Date.now() - 48 * 3600_000).toISOString().slice(0, 13)
  return Object.fromEntries(Object.entries(all).filter(([k, n]) => k >= oldest && n > 0))
}

function pendingEvents() {
  try {
    return JSON.parse(localStorage.getItem(EV_KEY) || '{}') || {}
  } catch {
    return {}
  }
}

function clearSent(sent, key = EV_KEY, read = pendingEvents) {
  try {
    const now = read()
    for (const [k, n] of Object.entries(sent)) {
      now[k] = Math.max(0, (now[k] || 0) - n)
      if (!now[k]) delete now[k]
    }
    localStorage.setItem(key, JSON.stringify(now))
  } catch {}
}

let inflight = null
export async function ping(enabled) {
  if (inflight) return inflight
  inflight = pingOnce(enabled).finally(() => {
    inflight = null
  })
  return inflight
}

function usageLang(l) {
  const s = String(l || 'en')
  return /^[a-z]{2}-[A-Z][a-z]{3}$/.test(s) ? s : s.slice(0, 2).toLowerCase()
}

async function pingOnce(enabled) {
  const on = () => (typeof enabled === 'function' ? enabled() : enabled)
  if (!on()) return retryForget(false)
  try {
    localStorage.removeItem(FORGET_KEY)
  } catch {}
  if (navigator.webdriver) return
  if (!storageWorks()) return
  await visibleFor(5 * 60_000)
  if (!on()) return
  let last = 0
  try {
    last = Number(localStorage.getItem(LAST_KEY)) || 0
  } catch {}
  if (Date.now() - last < PING_EVERY) return
  if (quotaPaused()) return
  try {
    const ev = pendingEvents()
    const adh = pendingAdHours()
    const res = await post({
      id: installId(),
      version: SITE_VERSION,
      platform: 'web',
      lang: usageLang(document.documentElement.lang),
      device: matchMedia('(pointer: coarse)').matches ? 'mobile' : 'desktop',
      ...usageFields(connect.state()),
      ...(Object.keys(ev).length ? { ev } : {}),
      ...(Object.keys(adh).length ? { adh } : {}),
    })
    noteQuotaHint(res)
    if (res.ok) {
      try {
        localStorage.setItem(LAST_KEY, String(Date.now()))
      } catch {}
      clearSent(ev)
      clearSent(adh, ADH_KEY, pendingAdHours)
    }
  } catch {}
}

export function pingNow(enabled) {
  try {
    localStorage.removeItem(LAST_KEY)
  } catch {}
  return ping(enabled)
}

const FORGET_KEY = 'tu_usage_forget'

export async function forget() {
  try {
    localStorage.setItem(FORGET_KEY, '1')
    localStorage.removeItem(LAST_KEY)
    localStorage.removeItem(EV_KEY)
    localStorage.removeItem(ADH_KEY)
  } catch {}
  await retryForget()
}

// a ping already on its way would register the id again
async function retryForget(waitPing = true) {
  try {
    if (!localStorage.getItem(FORGET_KEY)) return
  } catch {
    return
  }
  if (waitPing) await inflight?.catch(() => {})
  try {
    const res = await post({ id: installId(), forget: true })
    if (res.ok) localStorage.removeItem(FORGET_KEY)
  } catch {}
}
window.addEventListener('online', () => {
  retryForget()
})
