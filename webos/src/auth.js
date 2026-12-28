import { HELIX_CLIENT_ID, getMe, validateToken } from '../../public/assets/js/api.js'
import { store } from '../../public/assets/js/store.js'

export const SCOPES = 'user:read:follows chat:read chat:edit'
const REFRESH_KEY = 'tu_tv_refresh'
const USER_KEY = 'tu_tv_user'
const ACCOUNTS_KEY = 'tu_tv_accounts'
const WS_KEY = 'tu_tv_websession'
const MAX_ACCOUNTS = 5
const ID_RE = /^\d{1,20}$/
const ID = 'https://id.twitch.tv/oauth2'

function read(key) {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null')
  } catch {
    return null
  }
}
function write(key, v) {
  try {
    if (v == null) localStorage.removeItem(key)
    else localStorage.setItem(key, JSON.stringify(v))
  } catch {}
}

export let user = store.token ? read(USER_KEY) : null
const listeners = new Set()
export function onAuthChange(fn) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}
const changed = () => {
  for (const fn of listeners) {
    try {
      fn(user)
    } catch {}
  }
}

async function post(path, params) {
  const res = await fetch(`${ID}/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString(),
  })
  const data = await res.json().catch(() => ({}))
  return { status: res.status, data }
}

export async function requestCode() {
  const { status, data } = await post('device', { client_id: HELIX_CLIENT_ID, scopes: SCOPES })
  if (status !== 200 || !data.device_code || !data.user_code) throw new Error(data.message || `HTTP ${status}`)
  return {
    deviceCode: data.device_code,
    userCode: data.user_code,
    uri: data.verification_uri || 'https://www.twitch.tv/activate',
    interval: Math.max(1, Number(data.interval) || 5),
    expiresAt: Date.now() + (Number(data.expires_in) || 1800) * 1000,
  }
}

export async function waitForApproval(code, cancelled) {
  let interval = code.interval
  while (Date.now() < code.expiresAt) {
    await new Promise((r) => setTimeout(r, interval * 1000))
    if (cancelled()) return 'cancelled'
    let r
    try {
      r = await post('token', {
        client_id: HELIX_CLIENT_ID,
        scopes: SCOPES,
        device_code: code.deviceCode,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      })
    } catch {
      continue
    }
    if (cancelled()) return 'cancelled'
    if (r.data.access_token) {
      const other = await adopt(r.data.access_token, r.data.refresh_token)
      if (other === null) return 'failed'
      return other ? 'switched' : 'ok'
    }
    const msg = String(r.data.message || '').toLowerCase()
    if (msg.includes('slow_down')) interval += 5
    else if (msg.includes('expired')) return 'expired'
    else if (msg && !msg.includes('authorization_pending')) return 'failed'
  }
  return 'expired'
}

export function savedAccounts() {
  const list = read(ACCOUNTS_KEY)
  return Array.isArray(list) ? list.filter((a) => a && ID_RE.test(String(a.user?.id || '')) && typeof a.token === 'string' && a.token) : []
}

function activeEntry() {
  if (!user?.id || !store.token) return null
  let ws = null
  try {
    ws = JSON.parse(localStorage.getItem(WS_KEY) || 'null')
  } catch {}
  return { user, token: store.token, refresh: read(REFRESH_KEY), ws: ws && typeof ws === 'object' ? ws : null }
}

export let droppedAccount = null

async function adopt(token, refresh) {
  const prev = activeEntry()
  const before = { token: store.token, refresh: read(REFRESH_KEY) }
  store.token = token
  write(REFRESH_KEY, refresh || null)
  const me = await getMe().catch(() => null)
  if (!me?.id) {
    store.token = before.token
    write(REFRESH_KEY, before.refresh)
    post('revoke', { client_id: HELIX_CLIENT_ID, token }).catch(() => {})
    return null
  }
  user = { id: me.id, login: me.login, name: me.display_name || me.login, avatar: me.profile_image_url || '' }
  write(USER_KEY, user)
  droppedAccount = null
  const other = Boolean(prev && prev.user.id !== user.id)
  if (other) {
    const saved = savedAccounts().find((a) => a.user.id === user.id)
    const list = [prev, ...savedAccounts().filter((a) => a.user.id !== prev.user.id && a.user.id !== user.id)]
    for (const a of list.slice(MAX_ACCOUNTS)) {
      post('revoke', { client_id: HELIX_CLIENT_ID, token: a.token }).catch(() => {})
      droppedAccount = a.user.name || a.user.login || null
    }
    write(ACCOUNTS_KEY, list.slice(0, MAX_ACCOUNTS))
    try {
      if (saved?.ws) localStorage.setItem(WS_KEY, JSON.stringify(saved.ws))
      else localStorage.removeItem(WS_KEY)
    } catch {}
  } else if (user) {
    write(
      ACCOUNTS_KEY,
      savedAccounts().filter((a) => a.user.id !== user.id),
    )
  }
  changed()
  return other
}

export function switchAccount(id) {
  const list = savedAccounts()
  const target = list.find((a) => a.user.id === id)
  if (!target) return false
  const prev = activeEntry()
  const rest = list.filter((a) => a.user.id !== id)
  write(ACCOUNTS_KEY, (prev ? [prev, ...rest] : rest).slice(0, MAX_ACCOUNTS))
  store.token = target.token
  write(REFRESH_KEY, target.refresh || null)
  write(USER_KEY, target.user)
  try {
    if (target.ws) localStorage.setItem(WS_KEY, JSON.stringify(target.ws))
    else localStorage.removeItem(WS_KEY)
  } catch {}
  location.reload()
  return true
}

// its web session is the iPhone's, so it is not revoked
export function removeAccount(id) {
  const target = savedAccounts().find((a) => a.user.id === id)
  if (!target) return
  write(
    ACCOUNTS_KEY,
    savedAccounts().filter((a) => a.user.id !== id),
  )
  post('revoke', { client_id: HELIX_CLIENT_ID, token: target.token }).catch(() => {})
}

async function loadUser() {
  const me = await getMe().catch(() => null)
  if (!me?.id) return
  user = { id: me.id, login: me.login, name: me.display_name || me.login, avatar: me.profile_image_url || '' }
  write(USER_KEY, user)
}

let renewing = null
// Twitch accepts a refresh token only once, so one renewal at a time
export function renew() {
  renewing ??= (async () => {
    const refresh = read(REFRESH_KEY)
    if (!refresh) {
      clear()
      return false
    }
    let r
    try {
      r = await post('token', { client_id: HELIX_CLIENT_ID, grant_type: 'refresh_token', refresh_token: refresh })
    } catch {
      return false
    }
    if (!r.data.access_token) {
      if (r.status === 400 || r.status === 401) clear()
      return false
    }
    store.token = r.data.access_token
    write(REFRESH_KEY, r.data.refresh_token || refresh)
    return true
  })().finally(() => {
    renewing = null
  })
  return renewing
}

export async function restore() {
  const token = store.token
  if (!token) {
    user = null
    return
  }
  const v = await validateToken(token)
  if (v?.offline) return
  if (!v && !(await renew())) return
  if (!user || (v && v.userId !== user.id)) await loadUser()
  changed()
}

export async function withAuth(fn) {
  try {
    return await fn()
  } catch (e) {
    if (e?.status !== 401 || !store.token || !(await renew())) throw e
    return fn()
  }
}

function clear() {
  store.token = null
  write(REFRESH_KEY, null)
  write(USER_KEY, null)
  user = null
  changed()
}

export function logout() {
  const token = store.token
  clear()
  if (token) post('revoke', { client_id: HELIX_CLIENT_ID, token }).catch(() => {})
}

export const canChat = () => Boolean(store.token && user?.login)
