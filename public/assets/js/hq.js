import { HQ_CODECS } from './connect.js'

export const HQ_MIN_VERSION = '0.2.0'

// never requested on the network, the player's playlist loader recognizes them
const MASTER_PREFIX = 'tuhq://m/'
const VARIANT_PREFIX = 'tuhq://v/'
export const isHqUrl = (u) => typeof u === 'string' && u.startsWith('tuhq://')

export function versionAtLeast(v, min = HQ_MIN_VERSION) {
  const parts = (s) => (typeof s === 'string' && /^\d{1,4}(\.\d{1,5}){0,3}$/.test(s) ? s.split('.').map(Number) : null)
  const a = parts(v)
  const b = parts(min)
  if (!a || !b) return false
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0
    const y = b[i] ?? 0
    if (x !== y) return x > y
  }
  return true
}

export const hqAvailable = (st) => st?.availability === 'on' && Boolean(st.session) && versionAtLeast(st.version)

export const hqCanAsk = (st) => st?.availability === 'on' && st.session !== null && versionAtLeast(st.version)

// hardware decoding only, and hls.js doesn't check HEVC well on Windows
const PROBES = { av1: 'av01.0.12M.08', h265: 'hvc1.1.6.L150.90' }
const CODEC_NAMES = { h264: 'H.264', h265: 'HEVC', av1: 'AV1' }

export async function detectCodecs(env = globalThis) {
  const found = new Set(['h264'])
  const MS = env.MediaSource ?? env.ManagedMediaSource
  const mc = env.navigator?.mediaCapabilities
  for (const fam of ['av1', 'h265']) {
    const type = `video/mp4; codecs="${PROBES[fam]}"`
    try {
      if (typeof MS?.isTypeSupported !== 'function' || !MS.isTypeSupported(type) || typeof mc?.decodingInfo !== 'function') continue
      const r = await mc.decodingInfo({
        type: 'media-source',
        video: { contentType: type, width: 2560, height: 1440, bitrate: 9_000_000, framerate: 60 },
      })
      if (r?.supported === true && r.powerEfficient === true) found.add(fam)
    } catch {}
  }
  return HQ_CODECS.filter((c) => found.has(c))
}

let codecsOnce = null
export const browserCodecs = () => (codecsOnce ??= detectCodecs().catch(() => ['h264']))

export const codecLabel = (list) =>
  [...list]
    .reverse()
    .map((c) => CODEC_NAMES[c] ?? c)
    .join(' · ')

export function videoFamily(codecs) {
  const list = String(codecs || '')
    .split(',')
    .map((c) => c.trim().toLowerCase())
    .filter(Boolean)
  const video = list.find((c) => !/^(mp4a|ac-3|ec-3|opus|flac)/.test(c))
  if (!video) return list.length ? 'audio' : null
  if (/^avc[13]\./.test(video)) return 'h264'
  if (/^(hvc1|hev1)\./.test(video)) return 'h265'
  if (/^av01\./.test(video)) return 'av1'
  return null
}

function defaultCanPlay(type) {
  const MS = globalThis.MediaSource ?? globalThis.ManagedMediaSource
  try {
    return typeof MS?.isTypeSupported === 'function' && MS.isTypeSupported(type)
  } catch {
    return false
  }
}

let masterSeq = 0

export function buildHq(variants, codecs, { canPlay = defaultCanPlay, any = false, maxHeight = 0 } = {}) {
  const kept = []
  for (const v of variants ?? []) {
    const fam = videoFamily(v?.codecs)
    if (!fam) continue
    if (
      fam === 'audio'
        ? !canPlay(`audio/mp4; codecs="${v.codecs}"`)
        : !codecs.includes(fam) || !(v.height > 0) || (maxHeight > 0 && v.height > maxHeight) || !canPlay(`video/mp4; codecs="${v.codecs}"`)
    )
      continue
    kept.push({ ...v, fam })
  }
  const video = kept.filter((v) => v.fam !== 'audio').sort((a, b) => b.height - a.height || b.fps - a.fps || b.bandwidth - a.bandwidth)
  if (!video.length || (!any && !(video[0].height > 1080))) return null
  const base = (v) => v.name || (v.fam === 'audio' ? 'audio_only' : `${v.height}p${v.fps >= 1 ? Math.round(v.fps) : ''}`)
  const count = new Map()
  for (const v of kept) count.set(base(v), (count.get(base(v)) ?? 0) + 1)
  const links = { Auto: `${MASTER_PREFIX}${++masterSeq}` }
  const info = {}
  for (const v of kept) {
    let key = base(v)
    if (count.get(key) > 1 && v.fam !== 'h264' && v.fam !== 'audio') key += ` ${CODEC_NAMES[v.fam]}`
    if (v.source && v.fam !== 'audio') key += ' (Source)'
    let k = key
    for (let n = 2; Object.hasOwn(links, k); n++) k = `${key} ${n}`
    links[k] = `${VARIANT_PREFIX}${v.id}`
    info[k] = { h: v.height, fps: Math.round(v.fps) || 0, bw: v.bandwidth }
  }
  const master = [
    '#EXTM3U',
    ...video.flatMap((v) => [
      `#EXT-X-STREAM-INF:BANDWIDTH=${Math.max(1, v.bandwidth)},RESOLUTION=${v.width}x${v.height},CODECS="${v.codecs}"${v.fps > 0 ? `,FRAME-RATE=${v.fps.toFixed(3)}` : ''}`,
      `${VARIANT_PREFIX}${v.id}`,
    ]),
    '',
  ].join('\n')
  return { links, variants: info, master, top: video[0].height, topId: video[0].id }
}

export function hqMissing({ format, hq, relay, conn, codecs, got }) {
  if (!(format?.height > 1080)) return null
  const q = `${format.height}p${format.fps >= 1 ? Math.round(format.fps) : ''}`
  const fam = videoFamily(format.codec)
  const codec = fam === 'h265' || fam === 'av1' ? CODEC_NAMES[fam] : ''
  const why = (reason, action = null, e = '') => ({ reason, action, q, codec, e })
  if (!hq) return why('setting', 'player')
  if (relay) return why('relay', 'relay')
  if (conn?.availability !== 'on') return why('ext', 'connect')
  if (!versionAtLeast(conn.version)) return why('ext_old', 'connect')
  if (conn.session === null) return why('ext_login', 'connect')
  if (codec && !(codecs || []).includes(fam)) return why('codec')
  if (got?.error === 'timeout') return why('slow')
  if (got?.error) return why('error', 'connect', String(got.error).slice(0, 40))
  return why('not_offered')
}

const AD_CLASS = 'CLASS="twitch-stitched-ad"'
const AD_MAX_MS = 200_000
export const EDGE_WINDOW = 12

export function edgeAdWait(text, windowSec = EDGE_WINDOW) {
  if (typeof text !== 'string' || !text.startsWith('#EXTM3U')) return null
  const attr = (line, name) => {
    const m = line.match(new RegExp(`[:,]${name}=("[^"]*"|[^,\\s]*)`))
    return m ? m[1].replace(/^"|"$/g, '') : ''
  }
  let adEnd = 0
  let edge = 0
  let segStart = NaN
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (line.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) segStart = Date.parse(line.slice(25))
    else if (line.startsWith('#EXTINF:')) {
      const start = Number.isFinite(segStart) ? segStart : edge || NaN
      if (Number.isFinite(start)) edge = start + (parseFloat(line.slice(8)) || 0) * 1000
      segStart = NaN
    } else if (line.startsWith('#EXT-X-DATERANGE') && line.includes(AD_CLASS)) {
      const start = Date.parse(attr(line, 'START-DATE'))
      if (!Number.isFinite(start)) continue
      const endDate = Date.parse(attr(line, 'END-DATE'))
      const duration = parseFloat(attr(line, 'DURATION'))
      const end = Number.isFinite(endDate) ? endDate : Number.isFinite(duration) ? start + duration * 1000 : start + 30_000
      adEnd = Math.max(adEnd, Math.min(end, start + AD_MAX_MS))
    }
  }
  if (!adEnd || !edge) return 0
  return Math.max(0, Math.ceil((adEnd + windowSec * 1000 - edge) / 1000))
}

const MAX_CHECKS = 20
const READ_TRIES = 4
const READ_RETRY_MS = 15_000
const RENEW_WAIT_MS = 3000
const QUICK_AD_MS = 30_000
const STALE_MS = 10 * 60_000
const REFRESH_RETRY_MS = 60_000
const PREPARE_MS = 2500

export class HqLive {
  constructor(o) {
    this.o = o
    this.setT = o.setTimeout ?? ((fn, ms) => setTimeout(fn, ms))
    this.clearT = o.clearTimeout ?? ((id) => clearTimeout(id))
    this.clock = o.now ?? (() => Date.now())
    this.hq = o.hq
    this.hqSource = o.source || 'account'
    this.adFree = null
    this.setAdFree(o.adFree)
    this.onAdFree = false
    this.settled = false
    this.destroyed = false
    this.adFreeBreakEnd = 0
    this.lastReturn = 0
    this.quickAds = 0
    this.checks = 0
    this.readFails = 0
    this.lastReadError = ''
    this.timer = null
    this.waitingPlay = false
    this.refreshing = false
    this.refreshFailedAt = 0
    this.renewing = false
    this.renewedAt = 0
  }

  setAdFree(set) {
    this.adFree = { links: set?.links ?? {}, variants: set?.variants ?? {}, source: set?.source ?? null, at: this.clock() }
    // Twitch without an account has ads too, switching gains nothing
    this.canFallback = Object.keys(this.adFree.links).length > 0 && this.adFree.source !== 'twitch'
  }

  current() {
    return this.onAdFree || this.settled ? this.adFree : this.hq
  }
  sourceId() {
    return this.onAdFree || this.settled ? this.adFree.source : this.hqSource
  }
  get onHq() {
    return !this.onAdFree && !this.settled && !this.destroyed
  }

  text(url) {
    if (this.destroyed) return Promise.reject(new Error('hq: closed'))
    if (url === this.hq.links.Auto) return Promise.resolve(this.hq.master)
    if (typeof url === 'string' && url.startsWith(VARIANT_PREFIX)) {
      return this.o.playlist(url.slice(VARIANT_PREFIX.length)).catch((e) => {
        if (e?.code === 'bad_args' && e?.detail === 'expired') this.renew()
        throw e
      })
    }
    return Promise.reject(new Error('hq: unknown'))
  }

  renew() {
    if (this.renewing || this.destroyed || typeof this.o.renew !== 'function') return
    if (this.renewedAt && this.clock() - this.renewedAt < 60_000) return
    this.renewing = true
    Promise.resolve()
      .then(() => this.o.renew())
      .then(
        (hq) => {
          this.renewing = false
          this.renewedAt = this.clock()
          if (!hq || this.destroyed) return
          this.hq = hq
          if (this.onHq) this.play(this.hq, { keepAds: true })
        },
        () => {
          this.renewing = false
          this.renewedAt = this.clock()
        },
      )
  }

  async edgeText(timeoutMs = 0) {
    let timer = null
    const late =
      timeoutMs > 0
        ? new Promise((resolve) => {
            timer = this.setT(() => resolve(null), timeoutMs)
          })
        : null
    try {
      const ask = this.o.playlist(this.hq.topId).catch((e) => {
        this.lastReadError = String(e?.code || e?.message || e || 'erreur').slice(0, 60)
        if (e?.code === 'bad_args' && e?.detail === 'expired') this.renew()
        return null
      })
      return await (late ? Promise.race([ask, late]) : ask)
    } finally {
      if (timer !== null) this.clearT(timer)
    }
  }

  async prepare({ timeoutMs = PREPARE_MS } = {}) {
    if (!this.canFallback) return true
    const wait = edgeAdWait(await this.edgeText(Math.max(500, Math.min(PREPARE_MS, timeoutMs))))
    if (this.destroyed || wait === null) return false
    if (wait > 0) {
      this.onAdFree = true
      this.schedule((wait + 2) * 1000)
    }
    return true
  }

  onAdState(left) {
    if (this.settled || this.destroyed) return
    if (this.onAdFree) {
      this.adFreeBreakEnd = left > 0 ? this.clock() + left * 1000 : 0
      return
    }
    if (left > 0) this.switchToAdFree(left)
  }

  onPlay() {
    if (this.settled || this.destroyed) return
    if (this.onAdFree) {
      if (this.waitingPlay) {
        this.waitingPlay = false
        this.schedule(1000)
      }
      return
    }
    const left = this.o.player.adBreakLeft?.() ?? 0
    if (left > 0) this.switchToAdFree(left)
  }

  onFatal() {
    if (!this.onHq || !this.canFallback) return false
    this.settle('erreur du lecteur sur le flux du compte')
    return true
  }

  switchToAdFree(left) {
    if (!this.onHq || !this.canFallback) return
    // switching would resume a paused video
    if (this.o.player.video?.paused) return
    const now = this.clock()
    // links older than 10 min may have expired
    if (now - this.adFree.at > STALE_MS) {
      if (this.refreshing || (this.refreshFailedAt && now - this.refreshFailedAt < REFRESH_RETRY_MS)) return
      this.refreshAdFree(() => {
        const l = this.o.player.adBreakLeft?.() ?? 0
        if (l > 0) this.switchToAdFree(l)
      })
      return
    }
    this.quickAds = this.lastReturn && now - this.lastReturn < QUICK_AD_MS ? this.quickAds + 1 : 0
    this.onAdFree = true
    this.adFreeBreakEnd = 0
    this.checks = 0
    this.readFails = 0
    this.play(this.adFree)
    this.o.notify?.(this.o.t('hq_ad_fallback', { q: this.label() }), 'hq_ad_fallback')
    if (this.quickAds >= 2) this.settle('pub revenue deux fois moins de 30 s après le retour')
    else this.schedule((left + 2) * 1000)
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
    if (!this.onAdFree || this.settled || this.destroyed) return
    const p = this.o.player
    if (p.video?.paused) {
      this.waitingPlay = true
      return
    }
    if (this.renewing) return this.schedule(RENEW_WAIT_MS)
    if (++this.checks > MAX_CHECKS) return this.settle(`${MAX_CHECKS} vérifications, pub toujours au bord du flux du compte`)
    if (this.adFreeBreakEnd > this.clock()) return this.schedule(this.adFreeBreakEnd - this.clock() + 2000)
    const text = await this.edgeText()
    if (!this.onAdFree || this.settled || this.destroyed) return
    if (p.video?.paused) {
      this.waitingPlay = true
      return
    }
    if (this.adFreeBreakEnd > this.clock()) return this.schedule(this.adFreeBreakEnd - this.clock() + 2000)
    const wait = edgeAdWait(text)
    if (wait === null) {
      if (++this.readFails < READ_TRIES) return this.schedule(READ_RETRY_MS)
      return this.settle(`liste du compte illisible ${READ_TRIES} fois de suite (${this.lastReadError || 'sans réponse'})`)
    }
    this.readFails = 0
    if (wait > 0) return this.schedule(Math.min(wait + 1, 30) * 1000)
    this.returnToHq()
  }

  returnToHq() {
    this.clearTimer()
    this.onAdFree = false
    this.waitingPlay = false
    this.adFreeBreakEnd = 0
    this.readFails = 0
    this.lastReturn = this.clock()
    this.play(this.hq)
    this.o.notify?.(this.o.t('hq_ad_back', { q: this.label() }), 'hq_ad_back')
  }

  settle(why = '') {
    if (this.settled || this.destroyed) return
    const wasHq = !this.onAdFree
    this.clearTimer()
    this.settled = true
    this.waitingPlay = false
    if (wasHq && Object.keys(this.adFree.links).length) this.play(this.adFree)
    const q = `${this.hq.top}p`
    this.o.log?.(`Qualités supérieures : plus de retour en ${q} pour ce direct${why ? ` (${why})` : ''}`)
    this.o.notify?.(this.o.t('hq_settled', { q }), 'hq_settled')
    this.o.onSettle?.()
  }

  updateAdFree(set) {
    if (this.destroyed) return
    this.setAdFree(set)
    if (this.onAdFree || this.settled) this.play(this.adFree, { keepAds: true })
  }

  refreshAdFree(then) {
    if (this.refreshing || typeof this.o.refreshAdFree !== 'function') return
    this.refreshing = true
    Promise.resolve()
      .then(() => this.o.refreshAdFree())
      .then(
        (set) => {
          this.refreshing = false
          if (this.destroyed || this.settled) return
          if (!set?.links || !Object.keys(set.links).length || set.source === 'twitch') {
            this.refreshFailedAt = this.clock()
            return
          }
          this.setAdFree(set)
          this.refreshFailedAt = 0
          then?.()
        },
        () => {
          this.refreshing = false
          this.refreshFailedAt = this.clock()
        },
      )
  }

  play(set, { keepAds = false } = {}) {
    const p = this.o.player
    if (!keepAds) p.forgetAdBreaks?.()
    p.swapLinks(set.links, set.variants)
    p.setLiveSource?.(set === this.hq ? this.hqSource : set.source)
    this.offerBack()
  }

  offerBack() {
    const p = this.o.player
    if (typeof p.setHqBack !== 'function' || this.hqSource !== 'account') return
    if (this.onHq || this.destroyed) {
      if (p.hqBack?.owner === this) p.setHqBack(null)
      return
    }
    p.setHqBack({ owner: this, q: `${this.hq.top}p`, go: () => this.backToHq() })
  }

  backToHq() {
    if (this.destroyed || this.onHq) return
    if (this.settled) {
      this.settled = false
      this.quickAds = 0
      this.o.onResume?.()
    }
    this.checks = 0
    this.returnToHq()
  }

  label() {
    const key = this.o.player.quality
    const h = this.current().variants?.[key]?.h
    if (/source|chunked/i.test(String(key ?? '')) && h > 0) return `${h}p`
    return this.o.qualityText ? this.o.qualityText(key) : String(key ?? '')
  }

  destroy() {
    this.destroyed = true
    this.clearTimer()
    this.offerBack()
  }
}
