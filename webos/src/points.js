export const MINUTE_MS = 60_000
export const POINTS_MS = 60_000
export const STREAK_MS = 5 * 60_000
export const GAIN_MS = 3000
export const CLAIM_PAUSE_MS = 6 * 3600_000
// each new direct try could send a minute twice: without CORS the answer is unreadable
export const WORKER_STICK_MS = 24 * 3600_000
const SEND_MS = 15_000

export const SPADE_DEFAULT = 'https://spade.twitch.tv/track'
// same hosts as the Worker's /api/spade, which refuses the others
export const SPADE_HOST_RE = /^(?:spade\.twitch\.tv|video-edge-[a-z0-9-]{1,63}\.[a-z0-9-]{1,63}\.abs\.hls\.ttvnw\.net)$/

export const HASH = {
  streak: '7d04fbaa5bb32d193c742caa2c855dfde371a2a8cb25afed5b5c3d45f5ee9278',
  claim: '46aaeebe02c99afdf4fc97c7c0cba964124bf6b0af229395f1f6d1feed05b3d0',
}
export const Q = {
  points: 'query($l: String!) { channel(name: $l) { id self { communityPoints { balance availableClaim { id } } } } }',
  pointsFull:
    'query($l: String!) { channel(name: $l) { id self { communityPoints { balance availableClaim { id } } } communityPointsSettings { isEnabled name image { url2x } } } }',
}

export const persisted = (operationName, variables, sha256Hash) => [
  {
    operationName,
    variables,
    extensions: { persistedQuery: { version: 1, sha256Hash } },
  },
]

export function minuteWatched({ channelId, broadcastId, login, userId }) {
  return [
    {
      event: 'minute-watched',
      properties: {
        channel_id: String(channelId),
        broadcast_id: String(broadcastId),
        channel: String(login),
        user_id: Number(userId),
        player: 'site',
        live: true,
      },
    },
  ]
}

export function base64Utf8(text) {
  const bytes = new TextEncoder().encode(text)
  let bin = ''
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i])
  return btoa(bin)
}

export const spadeForm = (b64) => `data=${encodeURIComponent(b64)}`

export function spadeUrlOk(url) {
  try {
    const u = new URL(url)
    return (
      u.protocol === 'https:' &&
      !u.username &&
      !u.password &&
      !u.port &&
      SPADE_HOST_RE.test(u.hostname) &&
      (u.pathname + u.search).length <= 2000
    )
  } catch {
    return false
  }
}

export function findSpadeUrl(text) {
  const m = /"spade_url"\s*:\s*"(https:[^"]+)"/.exec(text || '')
  const url = m ? m[1].replace(/\\\//g, '/') : null
  return url && spadeUrlOk(url) ? url : null
}

export function findSettingsScript(html) {
  const m = /(https:\/\/[^"']+?\/config\/settings\.[A-Za-z0-9]+\.js)/.exec(html || '')
  if (!m) return null
  try {
    const u = new URL(m[1])
    return u.protocol === 'https:' && (u.hostname === 'static.twitchcdn.net' || u.hostname.endsWith('.twitch.tv')) ? m[1] : null
  } catch {
    return null
  }
}

const CLAIM_ID_RE = /^[A-Za-z0-9_-]{1,100}$/

export function readPoints(json) {
  const ch = json?.data?.channel
  if (ch === null) return { error: 'channel' }
  if (!ch || typeof ch !== 'object') return { error: 'response' }
  const channelId = /^\d{1,20}$/.test(String(ch.id ?? '')) ? String(ch.id) : null
  let look
  if (Object.hasOwn(ch, 'communityPointsSettings')) {
    const s = ch.communityPointsSettings
    const name = typeof s?.name === 'string' && s.name.trim() ? s.name.trim().slice(0, 40) : null
    const url = typeof s?.image?.url2x === 'string' ? s.image.url2x : ''
    look = { enabled: Boolean(s) && s.isEnabled !== false, name, icon: /^https:\/\/[^\s"'<>\\]{1,500}$/.test(url) ? url : null }
  }
  if (!ch.self || typeof ch.self !== 'object') return { error: 'self', channelId, look }
  const cp = ch.self.communityPoints
  const balance = cp && typeof cp.balance === 'number' && Number.isFinite(cp.balance) ? Math.max(0, Math.trunc(cp.balance)) : 0
  const id = cp?.availableClaim?.id
  return { channelId, balance, claimId: typeof id === 'string' && CLAIM_ID_RE.test(id) ? id : null, look }
}

export function readStreak(json, channelId) {
  const list = json?.data?.batchGetWatchStreaks
  if (!Array.isArray(list)) return null
  const item = list.find((i) => i?.channel?.id != null && String(i.channel.id) === String(channelId))
  return item && typeof item.value === 'number' && Number.isFinite(item.value) ? Math.max(0, Math.trunc(item.value)) : 0
}

export function readClaim(r) {
  const c = r?.json?.data?.claimCommunityPoints
  const code = c?.error?.code ? String(c.error.code).slice(0, 60) : ''
  const errors = String(r?.errors || '')
  if (r?.status === 200 && c && typeof c === 'object' && !code && !errors) {
    return {
      ok: true,
      points: typeof c.currentPoints === 'number' && Number.isFinite(c.currentPoints) ? Math.trunc(c.currentPoints) : null,
    }
  }
  const reason = code || errors || (r?.status ? `HTTP ${r.status}` : 'pas de réponse')
  return { ok: false, reason, integrity: /integrity/i.test(`${code} ${errors}`), network: !r?.status }
}

export function predFromHermes(ev) {
  if (!ev?.id) return null
  const created = Date.parse(ev.created_at)
  return {
    id: ev.id,
    title: ev.title ?? '',
    status: ev.status,
    endsAt: Number.isFinite(created) && ev.prediction_window_seconds ? created + ev.prediction_window_seconds * 1000 : null,
    winnerId: ev.winning_outcome_id ?? null,
    outcomes: (ev.outcomes ?? []).map((o) => ({
      id: o.id,
      title: o.title ?? '',
      color: o.color,
      points: o.total_points ?? 0,
      users: o.total_users ?? 0,
    })),
  }
}

const hostOf = (u) => {
  try {
    return new URL(u).host
  } catch {
    return '?'
  }
}
const ok2xx = (s) => s >= 200 && s < 300

export class SpadeSender {
  constructor(o) {
    this.o = o
    this.now = o.now ?? (() => Date.now())
    this.skip = new Map()
    this.noted = new Set()
  }

  note(key, msg) {
    if (this.noted.has(key)) return
    this.noted.add(key)
    this.o.log(msg)
  }

  // AbortSignal.timeout is missing on TVs from 2021 to 2023
  async fetchT(url, init, ms) {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), ms)
    try {
      return await this.o.fetch(url, { ...init, signal: ctrl.signal })
    } finally {
      clearTimeout(timer)
    }
  }

  async send(url, b64) {
    const now = this.now()
    const viaWorker = this.o.workerUntil.get() > now
    if (viaWorker) {
      const r = await this.relay(url, b64)
      if (r) return r
    }
    const d = await this.direct(url, b64)
    if (ok2xx(d.status)) {
      if (viaWorker) {
        this.o.workerUntil.set(0)
        this.o.log('minute-watched : envoi direct rétabli')
      }
      return { status: d.status, relayed: false }
    }
    this.note(
      `direct ${d.status || d.error}`,
      d.status
        ? `minute-watched : ${hostOf(url)} a répondu HTTP ${d.status}`
        : `minute-watched : envoi direct à ${hostOf(url)} impossible (${d.error})`,
    )
    if (viaWorker) return d.status ? { status: d.status, relayed: false } : null
    const r = await this.relay(url, b64)
    if (r && ok2xx(r.status)) {
      this.o.workerUntil.set(now + WORKER_STICK_MS)
      this.note('worker', 'minute-watched : envoyées par le Worker pendant 24 h (envoi direct impossible)')
    }
    return r || (d.status ? { status: d.status, relayed: false } : null)
  }

  async direct(url, b64) {
    try {
      const res = await this.fetchT(
        url,
        {
          method: 'POST',
          mode: 'cors',
          credentials: 'omit',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: spadeForm(b64),
        },
        SEND_MS,
      )
      return { status: res.status }
    } catch (e) {
      return { status: 0, error: e?.name === 'AbortError' ? 'délai dépassé' : 'réseau ou CORS' }
    }
  }

  async relay(url, b64) {
    const body = JSON.stringify({ url, data: b64 })
    for (const base of this.o.bases()) {
      if ((this.skip.get(base) || 0) > this.now()) continue
      let res
      let json = null
      try {
        res = await this.fetchT(
          `${base}/api/spade`,
          {
            method: 'POST',
            credentials: 'omit',
            cache: 'no-store',
            headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
            body,
          },
          SEND_MS,
        )
        json = await res.json().catch(() => null)
      } catch {
        this.note(`worker ${base}`, `Relais des minutes injoignable (${hostOf(base)})`)
        continue
      }
      if (res.status === 200 && json?.ok === true && Number.isFinite(json.status)) return { status: json.status, relayed: true }
      this.note(
        `worker ${base} ${res.status}`,
        `Relais des minutes refusé (HTTP ${res.status} · ${hostOf(base)}${typeof json?.error === 'string' ? ` · ${json.error.slice(0, 60)}` : ''})`,
      )
      if (res.status === 400) return null
      if (res.status === 404) this.skip.set(base, Infinity)
      else if (res.status === 429) {
        const wait = json?.code === 'quota_reserve' && json.retryAfter > 0 ? Math.min(json.retryAfter, 86400) * 1000 : 10 * 60_000
        this.skip.set(base, this.now() + wait)
      }
    }
    return null
  }
}

export class PointsCore {
  constructor(d) {
    this.d = d
    this.now = d.now ?? (() => Date.now())
    this.gen = 0
    this.reset()
  }

  reset() {
    this.ch = null
    this.state = { balance: null, enabled: true, name: null, icon: null, streak: null, chest: null, gain: 0 }
    this.at = { minute: 0, points: 0, streak: 0 }
    this.busy = {}
    this.claimId = null
    this.tries = new Map()
    this.phoneSaid = new Set()
    this.noted = new Set()
    this.gainUntil = 0
    this.minutes = 0
  }

  start({ login, channelId = null, broadcastId, points = true, streak = true }) {
    this.stop()
    this.ch = { login: String(login).toLowerCase(), channelId: channelId ? String(channelId) : null, broadcastId, points, streak }
    const jobs = []
    if (points) jobs.push(this.readPoints(true))
    if (streak) jobs.push(this.readStreak())
    return Promise.all(jobs)
  }

  stop() {
    const had = Boolean(this.ch)
    this.gen++
    this.reset()
    if (had) this.changed()
  }

  get channelId() {
    return this.ch?.channelId ?? null
  }

  tick(playing) {
    const c = this.ch
    if (!c) return Promise.resolve()
    const now = this.now()
    if (this.state.gain && now >= this.gainUntil) {
      this.state.gain = 0
      this.changed()
    }
    if (!playing) return Promise.resolve()
    const jobs = []
    if (c.points && now - this.at.minute >= MINUTE_MS - 500) jobs.push(this.sendMinute())
    if (c.points && now - this.at.points >= POINTS_MS - 500) jobs.push(this.readPoints(false))
    if (c.streak && now - this.at.streak >= STREAK_MS - 500) jobs.push(this.readStreak())
    return Promise.all(jobs)
  }

  view() {
    const c = this.ch
    const s = this.state
    return {
      balance: c?.points && s.balance != null && s.enabled ? s.balance : null,
      name: s.name,
      icon: s.icon,
      gain: c?.points ? s.gain : 0,
      streak: c?.streak && s.streak > 0 ? s.streak : 0,
      chest: c?.points && s.enabled ? s.chest : null,
    }
  }

  changed() {
    this.d.onChange?.(this.view())
  }

  note(key, msg) {
    if (this.noted.has(key) || !this.ch) return
    this.noted.add(key)
    this.d.log(`TV ${this.ch.login} : ${msg}`)
  }

  async sendMinute() {
    const busy = this.busy
    if (busy.minute) return
    busy.minute = true
    this.at.minute = this.now()
    const gen = this.gen
    const c = this.ch
    try {
      const bid = c.broadcastId?.() ?? null
      if (!bid || !/^\d{1,20}$/.test(String(bid)) || !c.channelId) {
        this.note('minute-ids', `pas de minute-watched (${c.channelId ? 'id du direct inconnu' : 'id de la chaîne inconnu'})`)
        return
      }
      const uid = await this.d.userId()
      if (gen !== this.gen) return
      if (!/^\d{1,20}$/.test(String(uid || ''))) {
        this.note('minute-user', 'pas de minute-watched (id du compte inconnu)')
        return
      }
      const url = await this.d.spadeUrl(c.login)
      if (gen !== this.gen) return
      const b64 = base64Utf8(JSON.stringify(minuteWatched({ channelId: c.channelId, broadcastId: bid, login: c.login, userId: uid })))
      const sent = await this.d.spade.send(url, b64)
      if (gen !== this.gen || !sent) return
      if (ok2xx(sent.status)) this.minutes++
      this.d.info?.(`minute-watched ${c.login} : HTTP ${sent.status}${sent.relayed ? ' (par le Worker)' : ''}`)
    } finally {
      busy.minute = false
    }
  }

  async readPoints(full) {
    const busy = this.busy
    if (busy.points) return
    busy.points = true
    this.at.points = this.now()
    const gen = this.gen
    const c = this.ch
    try {
      const r = await this.d.gql({ query: full ? Q.pointsFull : Q.points, variables: { l: c.login } })
      if (gen !== this.gen) return
      if (r.status !== 200 || !r.json) {
        if (r.status) this.note(`points ${r.status}`, `solde illisible (HTTP ${r.status})`)
        return
      }
      const p = readPoints(r.json)
      if (p.channelId) c.channelId = p.channelId
      if (p.look) Object.assign(this.state, p.look)
      if (p.error) {
        this.note(`points ${p.error}`, `solde refusé par Twitch (${r.errors || p.error})`)
        if (p.look) this.changed()
        return
      }
      this.setBalance(p.balance)
      this.chestSeen(p.claimId)
    } finally {
      busy.points = false
    }
  }

  setBalance(n) {
    const s = this.state
    const before = s.balance
    s.balance = n
    if (before != null && n > before) {
      s.gain = n - before
      this.gainUntil = this.now() + GAIN_MS
    }
    this.changed()
  }

  chestSeen(id) {
    const s = this.state
    if (!id) {
      if (this.claimId || s.chest) {
        this.claimId = null
        s.chest = null
        this.changed()
      }
      return
    }
    if (id === this.claimId && s.chest !== 'retry') return
    if (this.busy.claim) return
    this.claimId = id
    this.claim(id)
  }

  async claim(id) {
    const s = this.state
    const c = this.ch
    if (this.d.claimPause.get() > this.now() || !c.channelId) return this.phone(id)
    const busy = this.busy
    busy.claim = true
    const tries = (this.tries.get(id) || 0) + 1
    this.tries.set(id, tries)
    s.chest = 'claiming'
    this.changed()
    const gen = this.gen
    try {
      const before = s.balance
      const r = await this.d.gql(persisted('ClaimCommunityPoints', { input: { channelID: c.channelId, claimID: id } }, HASH.claim), {
        expire: false,
      })
      if (gen !== this.gen) return
      const res = readClaim(r)
      if (res.ok) {
        s.chest = null
        if (res.points != null) this.setBalance(res.points)
        else {
          // Twitch does not always return the balance
          busy.claim = false
          await this.readPoints(false)
          if (gen !== this.gen) return
        }
        const gained = before != null && s.balance != null && s.balance > before ? s.balance - before : null
        this.d.info?.(`coffre ramassé sur ${c.login}${gained ? ` (+${gained})` : ''}`)
        this.d.onNotice?.('chest-ok', gained)
        this.changed()
        return
      }
      if (res.network && tries < 2) {
        s.chest = 'retry'
        this.changed()
        return
      }
      if (res.integrity) this.d.claimPause.set(this.now() + CLAIM_PAUSE_MS)
      this.d.log(
        `TV ${c.login} : coffre refusé par Twitch sans jeton d'intégrité (${res.reason})${res.integrity ? ', plus d’essai pendant 6 h' : ''}`,
      )
      this.phone(id)
    } finally {
      busy.claim = false
    }
  }

  phone(id) {
    this.state.chest = 'phone'
    this.changed()
    if (this.phoneSaid.has(id)) return
    this.phoneSaid.add(id)
    this.d.onNotice?.('chest-phone')
  }

  async readStreak() {
    const busy = this.busy
    if (busy.streak) return
    busy.streak = true
    this.at.streak = this.now()
    const gen = this.gen
    try {
      const r = await this.d.gql(persisted('BatchGetWatchStreaks', {}, HASH.streak))
      if (gen !== this.gen) return
      const id = this.ch.channelId
      if (!id && r.status === 200) return
      const v = r.status === 200 ? readStreak(r.json, id) : null
      if (v == null) {
        this.note('streak', `série de visionnage illisible (${r.errors || (r.status ? `HTTP ${r.status}` : 'pas de réponse')})`)
        return
      }
      if (v !== this.state.streak) {
        this.state.streak = v
        this.changed()
      }
    } finally {
      busy.streak = false
    }
  }
}
