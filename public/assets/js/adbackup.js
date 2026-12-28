import { EDGE_WINDOW, edgeAdWait } from './hq.js'
import { tokenInit } from './proxytoken.js'

const RETRY_MS = 20_000
const RETRY_MAX_MS = 60_000
const QUICK_AD_MS = 30_000
const STAY_MS = 60_000
const STAY_MAX_MS = 5 * 60_000
const MAX_CHECKS = 20
// asking every relay would take longer than the ad
const MAX_SOURCES = 3
const UNREADABLE_MS = 5000
const READ_TIMEOUT_MS = 4000
const START_READ_MS = 1500
const START_SEARCH_MS = 5000
const MAX_START_SOURCES = 3

// AbortSignal.timeout is missing on 2023 LG TVs
export async function fetchPlaylist(url, timeoutMs = READ_TIMEOUT_MS) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const r = await fetch(url, tokenInit(url, { cache: 'no-store', signal: ctrl.signal }))
    return r.ok ? await r.text() : null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

const marker = (links) => links?.Auto ?? Object.values(links ?? {})[0] ?? null

export function edgeLink(set, prefer = null) {
  const links = set?.links ?? {}
  if (prefer && prefer !== 'Auto' && prefer !== 'audio_only' && links[prefer]) return links[prefer]
  const vids = Object.keys(links).filter((k) => k !== 'Auto' && k !== 'audio_only')
  vids.sort((a, b) => (set.variants?.[b]?.h || 0) - (set.variants?.[a]?.h || 0))
  return vids.length ? links[vids[0]] : null
}

// checked before the first frame: once it plays, the ad has already been seen
export async function cleanStart(first, { fetchAlternate, playlist = fetchPlaylist, now = () => Date.now() }) {
  const adWait = async (set) => {
    const url = edgeLink(set)
    return url ? edgeAdWait(await playlist(url, START_READ_MS), EDGE_WINDOW) : null
  }
  if (!((await adWait(first)) > 0)) return first
  const until = now() + START_SEARCH_MS
  const tried = [first.source || 'twitch']
  while (tried.length <= MAX_START_SOURCES && now() < until) {
    let timer = null
    const late = new Promise((resolve) => (timer = setTimeout(() => resolve(null), until - now())))
    const search = async () => {
      const set = await fetchAlternate(tried)
      return set && { set, wait: await adWait(set) }
    }
    const got = await Promise.race([search().catch(() => null), late])
    clearTimeout(timer)
    const id = got && (got.set.source || 'twitch')
    if (!got || tried.includes(id)) break
    if (got.wait === 0) return got.set
    tried.push(id)
  }
  return first
}

export class AdBackup {
  constructor(o) {
    this.o = o
    this.setT = o.setTimeout ?? ((fn, ms) => setTimeout(fn, ms))
    this.clearT = o.clearTimeout ?? ((id) => clearTimeout(id))
    this.clock = o.now ?? (() => Date.now())
    this.playlist = o.playlist ?? fetchPlaylist
    this.current = null
    this.breakLeft = 0
    this.busy = false
    this.lastTry = 0
    this.lastBackupTry = 0
    this.misses = 0
    this.searchTimer = null
    this.lastReturn = 0
    this.quickAds = 0
    this.checks = 0
    this.timer = null
    this.waitingPlay = false
    this.destroyed = false
  }

  get onBackup() {
    if (!this.current) return false
    if (Object.values(this.o.player.links ?? {}).includes(this.current.auto)) return true
    this.forget()
    return false
  }

  onAdState(left) {
    if (this.destroyed) return
    if (this.onBackup) {
      if (left > 0) this.adOnBackup(left)
      return
    }
    this.breakLeft = left > 0 ? left : 0
    if (left > 0) this.start(left)
    else {
      this.misses = 0
      this.clearSearch()
    }
  }

  async cleanAlternate() {
    const tried = this.current?.alt ? [this.current.alt] : []
    for (let n = 0; n < MAX_SOURCES; n++) {
      const other = this.o.fetchAlternate ? await this.o.fetchAlternate(tried).catch(() => null) : null
      const url = other && edgeLink(other, this.current?.quality ?? this.o.player.quality)
      if (!url || this.destroyed) return null
      const alt = other.source || 'twitch'
      const w = edgeAdWait(await this.playlist(url), EDGE_WINDOW)
      if (w === 0) return { ...other, alt }
      this.o.log?.(w === null ? 'Pause pub : autre source injoignable' : "Pause pub : pub aussi sur l'autre source")
      tried.push(alt)
    }
    return null
  }

  async cleanAutoplay() {
    const set = await this.o.fetchBackup()
    const url = set && edgeLink(set)
    if (this.destroyed) return null
    const w = url ? edgeAdWait(await this.playlist(url), EDGE_WINDOW) : null
    if (w === 0) return { ...set, alt: null }
    this.o.log?.(w === null ? 'Pause pub : flux autoplay injoignable' : 'Pause pub : pub aussi sur le flux autoplay')
    return null
  }

  onPlay() {
    if (this.destroyed) return
    if (this.onBackup) {
      if (this.waitingPlay) {
        this.waitingPlay = false
        this.schedule(1000)
      }
      return
    }
    const left = this.o.player.adBreakLeft?.() ?? 0
    if (left > 0) this.onAdState(left)
  }

  async start(left) {
    const p = this.o.player
    if (this.busy || this.current || !this.o.enabled()) return
    // swapping links would resume a paused video
    if (p.video?.paused) return
    const now = this.clock()
    if (this.lastTry && now - this.lastTry < RETRY_MS) return this.searchLater(RETRY_MS - (now - this.lastTry))
    this.busy = true
    this.lastTry = now
    const main = this.o.main()
    let set = null
    try {
      set = await this.cleanAlternate()
      if (!set && !this.destroyed) set = await this.cleanAutoplay()
    } catch {
      set = null
    } finally {
      this.busy = false
    }
    if (this.destroyed) return
    if (!set) return this.searchLater()
    if (!this.breakLeft || this.current || p.video?.paused || this.o.main().links !== main.links || !this.o.enabled()) return
    this.quickAds = this.lastReturn && this.clock() - this.lastReturn < QUICK_AD_MS ? this.quickAds + 1 : 0
    const quality = p.quality
    const remaining = this.breakLeft || left
    this.misses = 0
    this.play(set, quality, remaining)
  }

  // the player only announces a break when it opens, chained ads extend it silently
  searchLater(wait = 0) {
    this.clearSearch()
    const ms = wait || Math.min(RETRY_MS * 2 ** this.misses++, RETRY_MAX_MS)
    this.o.log?.(`Pause pub : pub gardée, nouvelle recherche dans ${Math.ceil(ms / 1000)} s si elle dure`)
    this.searchTimer = this.setT(() => {
      this.searchTimer = null
      if (this.destroyed || this.onBackup) return
      const left = this.o.player.adBreakLeft?.() ?? 0
      if (left > 0) this.onAdState(left)
    }, ms)
  }

  clearSearch() {
    if (this.searchTimer !== null) this.clearT(this.searchTimer)
    this.searchTimer = null
  }

  play(set, quality, remaining) {
    const p = this.o.player
    const { alt } = set
    // current is set last, or onBackup would think the switch is already undone
    this.forget()
    p.forgetAdBreaks?.()
    p.swapLinks(set.links, set.variants, alt ? { quality } : {})
    this.current = { auto: marker(set.links), quality, alt }
    this.checks = 0
    if (alt) {
      this.o.onSource?.(alt)
      this.o.notify?.(this.o.t('ad_alt_on', { s: this.sourceLabel(alt) }), 'ad_alt_on')
      this.o.log?.(`Pause pub : autre source (${alt}, ${this.label()}, ${remaining} s)`)
    } else {
      this.o.onSource?.(this.o.main().source ?? null)
      this.o.notify?.(this.o.t('hq_ad_fallback', { q: this.label() }), 'hq_ad_fallback')
      this.o.log?.(`Pause pub : flux autoplay de Twitch (${this.label()}, ${remaining} s)`)
    }
    this.schedule(Math.max((remaining + 2) * 1000, Math.min(this.quickAds * STAY_MS, STAY_MAX_MS)))
  }

  async adOnBackup(left) {
    const cur = this.current
    const p = this.o.player
    if (this.busy || p.video?.paused) return
    this.busy = true
    let back = false
    let next = null
    try {
      const url = edgeLink(this.o.main(), cur.quality)
      back = Boolean(url) && edgeAdWait(await this.playlist(url), EDGE_WINDOW) === 0
      const now = this.clock()
      if (!back && this.current === cur && now - this.lastBackupTry >= RETRY_MS) {
        this.lastBackupTry = now
        next = await this.cleanAlternate()
        if (!next && cur.alt) next = await this.cleanAutoplay()
      }
    } catch {
      next = null
    } finally {
      this.busy = false
    }
    if (this.destroyed || this.current !== cur || !this.onBackup) return
    if (p.video?.paused) {
      this.waitingPlay = true
      return
    }
    this.o.log?.(`Pause pub : pub sur le flux de secours aussi (${left} s)`)
    if (back) return this.backToMain()
    if (next && this.o.enabled()) return this.play(next, cur.quality, left)
    this.schedule((left + 1) * 1000)
  }

  onFatal() {
    if (this.destroyed || !this.onBackup) return false
    this.o.log?.('Pause pub : flux de secours arrêté')
    this.backToMain()
    return true
  }

  schedule(ms) {
    this.clearTimer()
    this.timer = this.setT(
      () => {
        this.timer = null
        this.checkReturn()
      },
      Math.max(0, ms),
    )
  }

  clearTimer() {
    if (this.timer !== null) this.clearT(this.timer)
    this.timer = null
  }

  async checkReturn() {
    if (this.destroyed || !this.onBackup) return
    const p = this.o.player
    if (p.video?.paused) {
      this.waitingPlay = true
      return
    }
    if (++this.checks > MAX_CHECKS) {
      this.o.log?.(`Pause pub : pub toujours là après ${MAX_CHECKS} vérifications, retour à la source d'avant`)
      return this.backToMain()
    }
    const url = edgeLink(this.o.main(), this.current.quality)
    const wait = url ? edgeAdWait(await this.playlist(url), EDGE_WINDOW) : null
    if (this.destroyed || !this.onBackup) return
    if (p.video?.paused) {
      this.waitingPlay = true
      return
    }
    if (wait === null) return this.schedule(UNREADABLE_MS)
    const left = wait > 0 ? (p.adBreakLeft?.() ?? 0) : 0
    if (left > 0) return this.adOnBackup(left)
    if (wait > 0) return this.schedule(Math.min(wait + 1, 30) * 1000)
    this.backToMain()
  }

  backToMain() {
    const back = this.current
    if (!back) return
    this.forget()
    this.lastReturn = this.clock()
    const main = this.o.main()
    const p = this.o.player
    p.forgetAdBreaks?.()
    p.swapLinks(main.links, main.variants, { quality: back.quality })
    if (back.alt) {
      this.o.onSource?.(main.source ?? null)
      if (main.source) this.o.notify?.(this.o.t('ad_alt_back', { s: this.sourceLabel(main.source) }), 'ad_alt_back')
    } else this.o.notify?.(this.o.t('hq_ad_back', { q: this.label() }), 'hq_ad_back')
    this.o.log?.("Pause pub : fin, retour à la source d'avant")
  }

  drop() {
    const q = this.current?.quality ?? null
    this.forget()
    return q
  }

  forget() {
    this.clearTimer()
    this.current = null
    this.waitingPlay = false
  }

  sourceLabel(id) {
    const name = this.o.sourceText ? this.o.sourceText(id) : String(id)
    return name.replace(/\s*\([^)]*\)$/, '')
  }

  label() {
    const key = this.o.player.quality
    return this.o.qualityText ? this.o.qualityText(key) : String(key ?? '')
  }

  destroy() {
    this.destroyed = true
    this.clearSearch()
    this.forget()
  }
}
