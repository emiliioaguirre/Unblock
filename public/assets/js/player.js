import { lang, sourceName, t } from './i18n.js'
import {
  API_URL,
  RELAY_BASE,
  directUrl,
  paintStoryboard,
  fixProxiedUrl,
  linkMoved,
  liveSourceOrder,
  playbackBase,
  proxyBaseOf,
  proxyLink,
  proxyTokenRefused,
  relayHosts,
  relaysBlocked,
  tokenInit,
  vpsRelayOf,
  withProxyToken,
} from './api.js'
import { probeVodSilence, silenceTargets } from './silence.js'
import { SlowRelayWatch, fragTiming } from './slowrelay.js'
import { $, esc, formatClock, icon, isIOS, toast } from './util.js'
import { logError } from './errlog.js'
import { describeRequest, isDetailed, step as journalStep, trace } from './journal.js'
import { isHqUrl } from './hq.js'
import { removeVodAds } from './vodads.js'

const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]
const SPACE_HOLD_MS = 350
const POINTER_HOLD_MS = 450
const BG_SAVER_MS = 10_000
const HIDE_AFTER = 2800
// checked by the browser, so a hacked CDN can't swap the script
const HLS_INTEGRITY = 'sha384-V5ruNBgmYcC3SJRUQeNykAAAgde5gOFq/Hu0CZj7bygDP0yRIhkvX8+w0u/7mRvr'
// our copy first: school networks and filters can block both CDNs
const HLS_SOURCES = [
  '/assets/vendor/hls.min.js',
  'https://cdn.jsdelivr.net/npm/hls.js@1.5.20/dist/hls.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/hls.js/1.5.20/hls.min.js',
]

const SEG_PROXY_KEY = 'tu_segment_proxy'
const SEG_PROXY_DAYS = 7
const SEG_PROXY_FAILS = 3
const SEG_RECHECK_MS = 10 * 60 * 1000
const SILENCE_PROBE_MS = 4000
export function segmentProxyOn() {
  try {
    return Number(localStorage.getItem(SEG_PROXY_KEY) || 0) > Date.now()
  } catch {
    return false
  }
}
function enableSegmentProxy() {
  try {
    localStorage.setItem(SEG_PROXY_KEY, String(Date.now() + SEG_PROXY_DAYS * 86400000))
  } catch {}
}
export function clearSegmentProxy() {
  try {
    localStorage.removeItem(SEG_PROXY_KEY)
  } catch {}
}
let directRecheckAt = 0
function recheckDirect(url) {
  if (Date.now() - directRecheckAt < SEG_RECHECK_MS) return
  directRecheckAt = Date.now()
  fetch(url, { method: 'HEAD', cache: 'no-store' })
    .then((r) => {
      if (!r.ok) return
      try {
        localStorage.removeItem(SEG_PROXY_KEY)
      } catch {}
      console.info('[Unblock] Le CDN de Twitch répond : segments de nouveau en direct.')
    })
    .catch(() => {})
}
function isDirectSegment(u) {
  try {
    const h = new URL(u).hostname
    return /(^|\.)(ttvnw\.net|twitchcdn\.net)$/.test(h) && !/(^|\.)playlist\.ttvnw\.net$/.test(h)
  } catch {
    return false
  }
}

export function noteDirectSegmentError(Hls, data, counter) {
  // a timeout is a slow network, not a blocked CDN
  if (
    segmentProxyOn() ||
    data.type !== Hls.ErrorTypes.NETWORK_ERROR ||
    !/^frag/i.test(data.details || '') ||
    data.details === (Hls.ErrorDetails?.FRAG_LOAD_TIMEOUT ?? 'fragLoadTimeOut') ||
    data.response?.code ||
    !isDirectSegment(data.frag?.url || data.url || '') ||
    navigator.onLine === false
  )
    return false
  counter.directFails = (counter.directFails || 0) + 1
  if (counter.directFails < SEG_PROXY_FAILS) return false
  counter.directFails = 0
  enableSegmentProxy()
  console.info('[Unblock] Segments directs bloqués : passage par le relais.')
  toast(`${t('relay_on')} ${t(blockHintKey())}`, 'info', 12000)
  return true
}

export function blockHintKey() {
  if (/\bFirefox\//.test(navigator.userAgent || '')) return 'relay_hint_firefox'
  if (navigator.brave) return 'relay_hint_brave'
  return 'relay_hint_blocker'
}

// a Worker over quota looks like code 0, Cloudflare's page has no CORS header
export function failedProxy(data) {
  const url = data?.frag?.url || data?.context?.url || data?.url || ''
  const base = proxyBaseOf(url) ?? vpsRelayOf(url)
  if (!base) return null
  const code = data.response?.code || 0
  if (!code) return base
  if (code === 403 && tokenRefusal(data)) {
    proxyTokenRefused(url)
    return null
  }
  return vpsRelayOf(base) && (code === 403 || code === 429 || code >= 500) ? base : null
}

function tokenRefusal(data) {
  try {
    return Boolean(data?.networkDetails?.getResponseHeader?.('X-TU-Token'))
  } catch {
    return false
  }
}

export function liveRequestUrl(reqUrl, playlistUrl) {
  let fixed = fixProxiedUrl(reqUrl, playlistUrl)
  if (segmentProxyOn() && isDirectSegment(fixed)) {
    recheckDirect(fixed)
    // proxyBaseOf doesn't know the Sofia relay, segments would go through the main Worker
    const base = proxyBaseOf(playlistUrl) ?? (vpsRelayOf(playlistUrl) ? playbackBase() : API_URL)
    fixed = proxyLink(base, fixed)
  }
  return withProxyToken(fixed)
}

// the CDN keeps the original sound of muted segments for a day or two
function unmuteLoader(Hls, player) {
  const Base = Hls.DefaultConfig.loader
  return class UnmuteLoader extends Base {
    constructor(config) {
      super(config)
      this.hlsConfig = config
    }

    load(context, config, callbacks) {
      const all = player.unmute
      const level = context.frag?.level ?? -1
      const u = all ? (all[level] ??= { ok: 0, fails: 0, off: false }) : null
      if (!u || u.off || !/-muted\.(ts|mp4)/.test(context.url)) return super.load(context, config, callbacks)
      const inner = new Base(this.hlsConfig)
      this.inner = inner
      const fallback = () => {
        inner.destroy()
        this.inner = null
        if (++u.fails >= 3 && !u.ok) u.off = true
        super.load(context, config, callbacks)
      }
      inner.load({ ...context, url: context.url.replace(/-muted\.(ts|mp4)/, '.$1') }, config, {
        ...callbacks,
        onSuccess: (response, stats, ctx, details) => {
          Object.assign(this.stats, stats)
          u.ok++
          player.markUnmuted(context.frag)
          callbacks.onSuccess(response, this.stats, context, details)
        },
        onError: () => fallback(),
        onTimeout: () => fallback(),
      })
    }

    abort() {
      this.inner?.abort()
      super.abort()
    }
    destroy() {
      this.inner?.destroy()
      this.inner = null
      super.destroy()
    }
  }
}

// Twitch announces its next two segments as prefetch, hls.js doesn't know them
const LIVE_BEHIND_COMPLETE = 2.5
const LIVE_BEHIND_PLAIN = 4
const PREFETCH_TAG = '#EXT-X-TWITCH-PREFETCH:'
// below 4 s behind live, playback stalls
const MIN_LIVE_DELAY = 4
const LIVE_RELAXED_EXTRA = 6
const LIVE_PROXY_EXTRA = 2
const LIVE_SEGMENT_PROXY_EXTRA = 2
const SLEEP_CHOICES = [0, 15, 30, 60, 90]

// not on iOS: Safari suspends Web Audio in the background and may play HLS muted
export const canCompress = !isIOS && typeof window.AudioContext === 'function'
let audioCtx = null
let audioWaking = null

function wakeAudio() {
  audioWaking ??= new Promise((resolve) => {
    const kinds = ['pointerdown', 'keydown']
    const tryResume = () => {
      audioCtx.resume().then(
        () => {
          for (const k of kinds) window.removeEventListener(k, tryResume, true)
          audioWaking = null
          resolve()
        },
        () => {},
      )
    }
    for (const k of kinds) window.addEventListener(k, tryResume, true)
    tryResume()
  })
  return audioWaking
}
// catch up with jumps, changing the speed makes the sound drift from the image
const LIVE_REALIGN = 2
const LIVE_REALIGN_MS = 10_000
const LIVE_DRIFT = 5
const LIVE_DRIFT_MS = 4000
const LIVE_JUMP_GAP_MS = 30_000
const LIVE_FLOOR_SEEK_MS = 60_000

// hls.js doesn't retry a 4xx, and retrying at once would loop on the Worker's quota
const NET_RETRIES = 3
const MAX_SKIPPED_FRAGS = 30

const MEDIA_FIX_MS = 30_000
const STALL_REBUILD_MS = 30_000
const MAX_REBUILDS = 3
const REBUILD_WINDOW_MS = 5 * 60_000
const VOD_STALL_MS = 25_000
const VOD_WATCH_MS = 5_000

export function mediaFixAllowed(state) {
  const now = Date.now()
  if (now - (state.mediaFixAt || 0) < MEDIA_FIX_MS) return false
  state.mediaFixAt = now
  return true
}

// hls.js leaves the video paused after a repair, and a VOD back at its start position
export function recoverMedia(hls, video, at = -1) {
  const playing = !video.paused
  if (at >= 0) hls.config.startPosition = at
  hls.recoverMediaError()
  if (playing) video.play().catch(() => {})
}

// a channel can stop sending without the live ending, a new instance wouldn't help
const LIVE_HALT_MS = 15_000

export function noteLivePlaylist(state, data, now = Date.now()) {
  const d = data?.details
  if (!d) return false
  const prev = state.livePlaylist
  const moved = !prev || data.level !== prev.level || d.startSN !== prev.startSN || d.endSN > prev.endSN
  state.livePlaylist = {
    level: data.level,
    startSN: d.startSN,
    endSN: moved ? d.endSN : Math.max(prev.endSN, d.endSN),
    readAt: now,
    movedAt: moved ? now : prev.movedAt,
    halt: moved && liveHalted(state, now) ? { from: prev.movedAt, to: now } : prev?.halt,
    ended: d.live === false,
  }
  return moved
}

export function liveHalted(state, now = Date.now()) {
  const p = state.livePlaylist
  if (!p) return false
  return p.ended || (now - p.readAt < LIVE_HALT_MS && now - p.movedAt >= LIVE_HALT_MS)
}

export function liveStallWait(state, now = Date.now()) {
  const since = state.stalledAt
  const p = state.livePlaylist
  let wait = now - since
  if (p?.halt) wait -= Math.max(0, p.halt.to - Math.max(since, p.halt.from))
  if (liveHalted(state, now)) wait -= now - Math.max(since, p.movedAt)
  return Math.max(0, wait)
}

// by default hls.js keeps everything it played, which can crash the page on iPad
const MB = 1000 * 1000
export function bufferConfig(kind, { tile = false, lean = isIOS } = {}) {
  const base = {
    enableID3MetadataCues: false,
    enableEmsgMetadataCues: false,
    enableDateRangeMetadataCues: false,
    preferManagedMediaSource: false,
  }
  if (tile) return { ...base, backBufferLength: 10, maxBufferLength: 12, maxMaxBufferLength: 30, maxBufferSize: (lean ? 10 : 20) * MB }
  if (kind === 'live') {
    return lean
      ? { ...base, backBufferLength: 10, maxBufferLength: 15, maxMaxBufferLength: 30, maxBufferSize: 20 * MB }
      : { ...base, backBufferLength: 30, maxBufferLength: 30, maxMaxBufferLength: 60 }
  }
  return lean
    ? { ...base, backBufferLength: 20, maxBufferLength: 30, maxMaxBufferLength: 60, maxBufferSize: 30 * MB }
    : { ...base, backBufferLength: 90, maxBufferLength: 30, maxMaxBufferLength: 120 }
}

export function usesManagedMediaSource(config) {
  if (typeof window === 'undefined' || !window.ManagedMediaSource) return false
  return config?.preferManagedMediaSource !== false || !window.MediaSource
}

// Safari 27 sends no startstreaming after a seek outside the buffer, the image would freeze
export function guardManagedMediaSource(Hls, hls, video, note = () => {}) {
  const pause = hls.pauseBuffering?.bind(hls)
  const resume = hls.resumeBuffering?.bind(hls)
  if (!pause || !resume) return
  let paused = false
  let timer = 0
  hls.pauseBuffering = () => {
    if (video.seeking) return
    paused = true
    note('mmsPause')
    pause()
  }
  hls.resumeBuffering = () => {
    if (!paused) return
    paused = false
    resume()
  }
  hls.on(Hls.Events.MEDIA_ATTACHED, () => {
    if (!paused) return
    paused = false
    resume()
  })
  const onSeeking = () => {
    if (!paused) return
    clearTimeout(timer)
    timer = setTimeout(() => {
      if (!paused) return
      note('mmsSeek')
      hls.resumeBuffering()
    }, 0)
  }
  video.addEventListener('seeking', onSeeking)
  hls.once(Hls.Events.DESTROYING, () => {
    clearTimeout(timer)
    video.removeEventListener('seeking', onSeeking)
  })
}

const HEALTH_WINDOW_MS = 60_000
const HEALTH_LOG_GAP_MS = 5 * 60_000
const HEALTH_LOG_MAX = 6
const HLS_ISSUES = {
  bufferStalledError: ['calage', 'calages'],
  bufferNudgeOnStall: ['coup de pouce', 'coups de pouce'],
  bufferSeekOverHole: ['trou sauté', 'trous sautés'],
  bufferFullError: ['tampon plein', 'tampons pleins'],
  bufferAppendError: ['ajout refusé', 'ajouts refusés'],
  fragLoadError: ['segment réessayé', 'segments réessayés'],
  fragLoadTimeOut: ['segment lent', 'segments lents'],
  levelLoadError: ['playlist réessayée', 'playlists réessayées'],
  levelLoadTimeOut: ['playlist lente', 'playlists lentes'],
  otherIssue: ['autre', 'autres'],
}
const HEALTH_FIXES = {
  recover: ['sur place', 'sur place'],
  rebuild: ['relance', 'relances'],
  retry: ['nouvel essai', 'nouveaux essais'],
  swap: ['autre relais', 'autres relais'],
  missing: ['segment absent', 'segments absents'],
  audio: ['son remis à neuf', 'sons remis à neuf'],
  codec: ['qualité illisible écartée', 'qualités illisibles écartées'],
}
// without a master playlist, hls.js can't know the codec and skip that quality
const CODEC_ADD_ERROR = 'bufferAddCodecError'
const CODEC_FATAL_ERROR = 'bufferIncompatibleCodecsError'
const counted = (n, [one, many]) => `${n} ${n > 1 ? many : one}`
const HEALTH_BAD = {
  stalls: 2,
  stallMs: 3000,
  dropRatio: 0.02,
  dropMin: 30,
  issues: ['bufferNudgeOnStall', 'bufferSeekOverHole', 'bufferFullError', 'bufferAppendError'],
}

export class PlaybackHealth {
  constructor(now = Date.now(), video = null) {
    this.c = {}
    this.stallFrom = 0
    const q = video?.getVideoPlaybackQuality?.()
    this.frames = { total: 0, dropped: 0, seenTotal: q?.totalVideoFrames || 0, seenDropped: q?.droppedVideoFrames || 0 }
    const start = { at: now, c: {}, total: 0, dropped: 0 }
    this.mark = start
    this.minute = start
    this.bad = false
    this.logged = 0
    this.loggedAt = 0
  }

  add(name, n = 1) {
    this.c[name] = (this.c[name] || 0) + n
  }

  hlsIssue(details) {
    this.add(details in HLS_ISSUES ? details : 'otherIssue')
  }

  stallStart(now = Date.now()) {
    if (this.stallFrom) return
    this.stallFrom = now
    this.add('stalls')
  }

  stallEnd(now = Date.now()) {
    if (!this.stallFrom) return
    this.add('stallMs', Math.max(0, now - this.stallFrom))
    this.stallFrom = 0
  }

  readFrames(video) {
    const q = video?.getVideoPlaybackQuality?.()
    if (!q) return
    const f = this.frames
    const total = q.totalVideoFrames || 0
    const dropped = q.droppedVideoFrames || 0
    if (total < f.seenTotal || dropped < f.seenDropped) f.seenTotal = f.seenDropped = 0
    f.total += total - f.seenTotal
    f.dropped += dropped - f.seenDropped
    f.seenTotal = total
    f.seenDropped = dropped
  }

  newSource(video, now = Date.now()) {
    this.readFrames(video)
    this.frames.seenTotal = this.frames.seenDropped = 0
    this.stallEnd(now)
  }

  snapshot(now) {
    const c = { ...this.c }
    if (this.stallFrom) c.stallMs = (c.stallMs || 0) + Math.max(0, now - this.stallFrom)
    return { at: now, c, total: this.frames.total, dropped: this.frames.dropped }
  }

  static diff(from, to) {
    const c = {}
    for (const k of Object.keys(to.c)) {
      const d = to.c[k] - (from.c[k] || 0)
      if (d > 0) c[k] = d
    }
    return { ms: to.at - from.at, c, total: to.total - from.total, dropped: to.dropped - from.dropped }
  }

  static isBad(d) {
    const c = d.c
    return (
      (c.stalls || 0) >= HEALTH_BAD.stalls ||
      (c.stallMs || 0) >= HEALTH_BAD.stallMs ||
      (d.dropped >= HEALTH_BAD.dropMin && d.dropped >= HEALTH_BAD.dropRatio * d.total) ||
      HEALTH_BAD.issues.some((k) => c[k] > 0) ||
      Object.keys(HEALTH_FIXES).some((k) => c[k] > 0)
    )
  }

  check(now, video, { force = false } = {}) {
    if (!force && now - this.minute.at < HEALTH_WINDOW_MS) return null
    this.readFrames(video)
    const snap = this.snapshot(now)
    if (!force) {
      if (PlaybackHealth.isBad(PlaybackHealth.diff(this.minute, snap))) this.bad = true
      this.minute = snap
      if (!this.bad || this.logged >= HEALTH_LOG_MAX || (this.loggedAt && now - this.loggedAt < HEALTH_LOG_GAP_MS)) return null
      this.logged++
      this.loggedAt = now
    }
    const d = PlaybackHealth.diff(this.mark, snap)
    this.mark = snap
    this.bad = false
    return d
  }
}

const AD_CLASS = 'twitch-stitched-ad'
const AD_KEEP = 20

export function adBreakEnd(breaks, at) {
  const list = [...breaks]
  let end = 0
  for (const b of list) if (b.start <= at && at < b.end) end = Math.max(end, b.end)
  if (!end) return 0
  for (let grown = true; grown;) {
    grown = false
    for (const b of list)
      if (b.start <= end + 1000 && b.end > end) {
        end = b.end
        grown = true
      }
  }
  return end
}

// Chrome plays the sound at the wrong speed when its format changes in the same buffer
const AUDIO_RESET_MS = 8_000
const FORMAT_STALL_MS = 3_000

export function audioFormatOf(init) {
  if (!(init instanceof Uint8Array)) return null
  for (let i = 4; i + 32 <= init.length; i++) {
    if (init[i] !== 0x6d || init[i + 1] !== 0x70 || init[i + 2] !== 0x34 || init[i + 3] !== 0x61) continue
    const at = i - 4
    const size = ((init[at] << 24) | (init[at + 1] << 16) | (init[at + 2] << 8) | init[at + 3]) >>> 0
    if (size < 36 || at + size > init.length) continue
    const box = init.subarray(at, at + size)
    return {
      key: Array.from(box, (b) => b.toString(16).padStart(2, '0')).join(''),
      channels: (box[24] << 8) | box[25],
      rate: (box[32] << 8) | box[33],
    }
  }
  return null
}

// hls.js keeps the sound format of the first TS frame until the next EXT-X-DISCONTINUITY
const AUDIO_FIX_MAX = 3
const ADTS_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350]

export function tsAudioFormatOf(data) {
  const b = data instanceof Uint8Array ? data : new Uint8Array(data ?? 0)
  if (b.length < 376 || b[0] !== 0x47 || b[188] !== 0x47) return null
  const header = (a, i) => {
    if (i + 7 > a.length || a[i] !== 0xff || (a[i + 1] & 0xf6) !== 0xf0) return null
    const rate = ADTS_RATES[(a[i + 2] >> 2) & 15]
    const size = ((a[i + 3] & 3) << 11) | (a[i + 4] << 3) | (a[i + 5] >> 5)
    return rate && size > 7 ? { rate, channels: ((a[i + 2] & 1) << 2) | (a[i + 3] >> 6), size } : null
  }
  let pid = -1
  let es = []
  for (let p = 0; p + 188 <= b.length && b[p] === 0x47; p += 188) {
    const id = ((b[p + 1] & 0x1f) << 8) | b[p + 2]
    if (pid >= 0 && id !== pid) continue
    const af = (b[p + 3] >> 4) & 3
    if (!(af & 1)) continue
    let o = p + 4 + (af & 2 ? 1 + b[p + 4] : 0)
    const first = b[p + 1] & 0x40
    if (pid < 0) {
      if (!first || b[o] || b[o + 1] || b[o + 2] !== 1 || (b[o + 3] & 0xe0) !== 0xc0) continue
      pid = id
    }
    if (first) o += 9 + b[o + 8]
    for (; o < p + 188; o++) es.push(b[o])
    if (es.length < 4096) continue
    break
  }
  for (let i = 0; i + 7 < es.length; i++) {
    const h = header(es, i)
    const next = h && header(es, i + h.size)
    if (next && next.rate === h.rate && next.channels === h.channels) return { rate: h.rate, channels: h.channels }
  }
  return null
}

function audioProbeLoader(Hls, player) {
  const Base = Hls.DefaultConfig.loader
  return class AudioProbeLoader extends Base {
    load(context, config, callbacks) {
      super.load(context, config, {
        ...callbacks,
        onSuccess: (response, stats, ctx, details) => {
          try {
            player.noteRealAudio(context.frag, response?.data)
          } catch {}
          callbacks.onSuccess(response, stats, ctx, details)
        },
      })
    }
  }
}

// in fMP4, hls.js numbers the EXT-X-MAP before the discontinuity that precedes it
export function initSegmentCc(levels, frag) {
  if (!frag) return NaN
  if (frag.sn !== 'initSegment') return frag.cc
  let byUrl = null
  for (const level of levels ?? []) {
    for (const f of level?.details?.fragments ?? []) {
      if (f.initSegment === frag) return f.cc
      if (frag.relurl && f.initSegment?.relurl === frag.relurl) byUrl = f
    }
  }
  return byUrl ? byUrl.cc : NaN
}

const segKey = (frag) => (frag ? `${frag.level}:${frag.sn}` : '')

const audioLabel = (f) =>
  `${(f.rate / 1000).toLocaleString('fr-FR')} kHz ${f.channels === 1 ? 'mono' : f.channels === 2 ? 'stéréo' : `${f.channels} canaux`}`

// the CDN refuses N-unmuted.ts, but N-unmuted.mp4 has the original sound
export function soundSpansOf(fragments) {
  const spans = []
  for (const f of fragments ?? []) {
    if (!/-unmuted\.mp4/.test(f?.relurl || f?.url || '') || !Number.isFinite(f.start)) continue
    const end = f.start + (f.duration || 0)
    const last = spans[spans.length - 1]
    if (last && f.start <= last.end + 0.1) last.end = Math.max(last.end, end)
    else spans.push({ start: f.start, end })
  }
  return spans
}

function prefetchPlaylistLoader(Hls, player) {
  const Base = Hls.DefaultConfig.loader
  return class PrefetchLoader extends Base {
    load(context, config, callbacks) {
      super.load(context, config, {
        ...callbacks,
        onSuccess: (response, stats, ctx, details) => {
          if (typeof response?.data === 'string' && response.data.includes(PREFETCH_TAG)) {
            response.data = player.withPrefetch(response.data)
          }
          callbacks.onSuccess(response, stats, ctx, details)
        },
      })
    }
  }
}

function vodAdsPlaylistLoader(Hls, player) {
  const Base = Hls.DefaultConfig.loader
  return class VodAdsLoader extends Base {
    load(context, config, callbacks) {
      super.load(context, config, {
        ...callbacks,
        onSuccess: (response, stats, ctx, details) => {
          const clean = typeof response?.data === 'string' ? removeVodAds(response.data) : null
          if (clean) {
            response.data = clean.text
            if (!player.vodAdsLogged) {
              player.vodAdsLogged = true
              logError('lecteur', `VOD : ${clean.removed} segments de pub retirés`)
            }
          }
          callbacks.onSuccess(response, stats, ctx, details)
        },
      })
    }
  }
}

// Twitch refuses these playlists to other origins, so the extension reads them
function hqPlaylistLoader(Hls, player, prefetch) {
  const Base = Hls.DefaultConfig.loader
  return class HqLoader extends Base {
    load(context, config, callbacks) {
      if (!isHqUrl(context.url)) {
        if (!prefetch) return super.load(context, config, callbacks)
        return super.load(context, config, {
          ...callbacks,
          onSuccess: (response, stats, ctx, details) => {
            if (typeof response?.data === 'string' && response.data.includes(PREFETCH_TAG))
              response.data = player.withPrefetch(response.data)
            callbacks.onSuccess(response, stats, ctx, details)
          },
        })
      }
      const stats = this.stats
      stats.loading.start = performance.now()
      const job = { context, callbacks, done: false, timer: 0 }
      this.hqJob = job
      const finish = (fn) => {
        if (job.done || this.hqJob !== job) return
        job.done = true
        clearTimeout(job.timer)
        fn()
      }
      job.timer = setTimeout(() => finish(() => callbacks.onTimeout(stats, context, null)), config.timeout || 20_000)
      Promise.resolve()
        .then(() => player.o.hqText(context.url))
        .then(
          (text) =>
            finish(() => {
              let data = String(text)
              if (prefetch && data.includes(PREFETCH_TAG)) data = player.withPrefetch(data)
              const now = performance.now()
              stats.loading.first = Math.max(now, stats.loading.start)
              stats.loading.end = stats.loading.first
              stats.loaded = stats.total = data.length
              callbacks.onSuccess({ url: context.url, data, code: 200 }, stats, context, null)
            }),
          (err) =>
            finish(() => {
              stats.loading.end = performance.now()
              callbacks.onError(
                { code: err?.code === 'offline' ? 404 : 0, text: String(err?.code || err?.message || 'hq') },
                context,
                null,
                stats,
              )
            }),
        )
    }

    abort() {
      const job = this.hqJob
      if (!job) return super.abort()
      if (job.done) return
      job.done = true
      clearTimeout(job.timer)
      this.stats.aborted = true
      job.callbacks.onAbort?.(this.stats, job.context, null)
    }

    destroy() {
      const job = this.hqJob
      if (job) {
        job.done = true
        clearTimeout(job.timer)
      }
      this.hqJob = null
      super.destroy()
    }
  }
}

let hlsPromise = null
export function loadHls() {
  if (window.Hls) return Promise.resolve(window.Hls)
  hlsPromise ??= new Promise((resolve) => {
    const done = (Hls) => {
      if (!Hls) {
        hlsPromise = null
        logError('lecteur', "hls.js : aucune des copies ne s'est chargée (site, jsDelivr, cdnjs)")
      }
      resolve(Hls)
    }
    const next = (i) => {
      if (window.Hls) return done(window.Hls)
      if (i >= HLS_SOURCES.length) return done(null)
      const s = document.createElement('script')
      s.src = HLS_SOURCES[i]
      s.integrity = HLS_INTEGRITY
      s.crossOrigin = 'anonymous'
      s.async = true
      s.onload = () => done(window.Hls ?? null)
      s.onerror = () => {
        s.remove()
        next(i + 1)
      }
      document.head.appendChild(s)
    }
    next(0)
  })
  return hlsPromise
}

const isAutoKey = (k) => String(k).toLowerCase() === 'auto'
const isSourceKey = (k) => /source|chunked/i.test(k)
const isAudioKey = (k) => /audio/i.test(k)
const HEIGHTS = [160, 360, 480, 720, 1080, 1440, 2160]

export function heightOf(key, variants, keys = []) {
  const known = variants?.[key]?.h
  if (known > 0) return known
  const s = String(key)
  if (isAudioKey(s) || isAutoKey(s)) return 0
  const m = s.match(/(\d+)p/i) || s.match(/\d+x(\d+)/)
  if (m) return Number(m[1])
  if (!isSourceKey(s)) return 0
  const best = Math.max(0, ...keys.filter((k) => !isSourceKey(k)).map((k) => heightOf(k, variants)))
  return best ? (HEIGHTS.find((h) => h > best) ?? best) : 1080
}

function fpsOf(key, variants) {
  const known = variants?.[key]?.fps
  if (known > 0) return known
  const m = String(key).match(/\d+p(\d+)?/i)
  return m ? Number(m[1] || 30) : 0
}

export function sortQualities(keys, variants) {
  const score = (k) => {
    if (isAutoKey(k)) return 1e9
    if (isAudioKey(k)) return -1
    return heightOf(k, variants, keys) * 1000 + fpsOf(k, variants) * 2 + (isSourceKey(k) ? 1 : 0)
  }
  return [...keys].sort((a, b) => score(b) - score(a))
}

export const QUALITY_PREFS = ['auto', 'source', '1080', '720', '480', '360', '160', 'audio']
export const validQualityPref = (v) => typeof v === 'string' && (QUALITY_PREFS.includes(v) || /^[1-9]\d{1,3}$/.test(v))

export function pickQuality(keys, pref, variants) {
  if (!keys.length) return null
  const p = validQualityPref(pref) ? pref : 'auto'
  const video = sortQualities(keys, variants).filter((k) => !isAutoKey(k) && !isAudioKey(k))
  const auto = keys.find(isAutoKey)
  const fallback = auto ?? keys[0]
  if (p === 'auto' && auto) return auto
  if (p === 'auto' || p === 'source') return keys.find(isSourceKey) ?? video[0] ?? fallback
  if (p === 'audio') return keys.find(isAudioKey) ?? video[video.length - 1] ?? fallback
  const want = Number(p)
  const h = (k) => heightOf(k, variants, keys)
  return video.find((k) => h(k) === want) ?? video.find((k) => h(k) < want) ?? video[video.length - 1] ?? fallback
}

export function prefFromKey(key, variants, keys) {
  if (isAutoKey(key)) return 'auto'
  if (isSourceKey(key)) return 'source'
  if (isAudioKey(key)) return 'audio'
  const h = heightOf(key, variants, keys)
  return h > 0 ? String(h) : 'auto'
}

// never translated: it names downloads, and cleaning the name removes Cyrillic
export function qualityLabel(k) {
  const s = String(k)
  if (s.toLowerCase() === 'chunked') return 'Source'
  if (s.toLowerCase() === 'audio_only') return 'Audio'
  return s.replace(/^(\d+p)30$/, '$1')
}

export function qualityText(k, variants) {
  if (isAudioKey(k)) return t('q_audio')
  if (isAutoKey(k)) return t('auto')
  const { h, fps } = (isSourceKey(k) && variants?.[k]) || {}
  if (h && !/\d+p/i.test(k)) return `${h}p${fps >= 50 ? Math.round(fps) : ''}`
  return qualityLabel(k.replace(/ \(Source\)$/, ''))
}

// a channel can stream in the same quality Twitch converts to
export function menuQualities(keys, variants) {
  const labels = new Set()
  return sortQualities(keys, variants).filter((k) => {
    const label = qualityText(k, variants)
    return !labels.has(label) && labels.add(label)
  })
}

export const validSpeed = (v) => (SPEEDS.includes(Number(v)) ? Number(v) : 1)

const speedText = (s) => `${s.toLocaleString(lang())}×`

export class Player {
  constructor(root, o) {
    this.root = root
    this.o = o
    this.hls = null
    this.links = {}
    this.kind = 'vod'
    this.quality = null
    this.variants = {}
    this.keepSpeed = false
    this.speedNotice = false
    this.liveSource = null
    this.adBreaks = new Map()
    this.adBreak = null
    this.adSeen = []
    this.adMuted = false
    this.adKeepSound = false
    this.adTimer = null
    this.audioFormats = new Map()
    this.audioPlaying = null
    this.audioResetAt = 0
    this.soundSpans = []
    this.health = null
    this.hideTimer = null
    this.lastTap = 0
    this.tapTimer = null
    this.dragging = false
    this.build()
  }

  build() {
    this.root.classList.add('player')
    this.root.tabIndex = 0
    this.root.innerHTML = `
      <video playsinline webkit-playsinline autopictureinpicture preload="auto"></video>
      <div class="p-spinner" hidden><span></span></div>
      <div class="p-flash" aria-hidden="true"></div>
      <button class="p-unmute" type="button" hidden>${icon('mute', 16)}<span></span></button>
      <div class="p-mutednote" hidden>${icon('mute', 15)}<span class="p-mutednote-text"></span><button type="button" class="p-mutednote-skip">${icon('skipForward', 13)}<span></span></button></div>
      <div class="p-adbreak" hidden role="status"><b class="p-adbreak-title"></b><span class="p-adbreak-sub" aria-live="off"></span><span class="p-adbreak-hint"></span></div>
      <div class="p-ui">
        <div class="p-shade"></div>
        <div class="p-top" hidden>
          <img class="p-top-avatar" alt="" hidden>
          <div class="p-top-text"><div class="p-top-line"><b class="p-top-name"></b><span class="p-top-title"></span></div><span class="p-top-game"></span></div>
        </div>
        <button class="p-big" type="button" aria-label="play">${icon('play', 30)}</button>
        <div class="p-bottom">
          <div class="p-progress" hidden>
            <div class="p-track"><div class="p-buffer"></div><div class="p-played"></div></div>
            <div class="p-knob"></div>
            <div class="p-thumb" hidden aria-hidden="true"></div>
            <div class="p-tip" hidden></div>
          </div>
          <div class="p-bar">
            <button class="p-btn p-play" type="button">${icon('play', 22)}</button>
            <button class="p-btn p-back" type="button" data-i18n-title="back10">${icon('back10', 20)}<b>10</b></button>
            <button class="p-btn p-fwd" type="button" data-i18n-title="fwd10">${icon('fwd10', 20)}<b>10</b></button>
            <div class="p-volume">
              <button class="p-btn p-mute" type="button">${icon('volume', 21)}</button>
              <input class="p-vol" type="range" min="0" max="1" step="0.05" aria-label="volume">
            </div>
            <span class="p-time vod-only"></span>
            <button class="p-live live-only" type="button"><span class="dot"></span><span class="p-live-text"></span></button>
            <button class="p-latency live-only" type="button" data-i18n-title="go_live"></button>
            <button class="p-live p-back-live vod-only behind" type="button" hidden><span class="dot"></span><span class="p-back-live-text"></span></button>
            <button class="p-btn p-chapters vod-only" type="button" hidden data-i18n-title="chapters">${icon('list', 18)}<span class="p-chap-label"></span>${icon('chevronUp', 14)}</button>
            <span class="p-spacer"></span>
            <button class="p-btn p-quality" type="button" data-i18n-title="quality">${icon('settings', 20)}<span class="p-q-label"></span><span class="p-q-speed"></span></button>
            <button class="p-btn p-chat" type="button" data-i18n-title="chat">${icon('chat', 20)}</button>
            <button class="p-btn p-pip" type="button" data-i18n-title="pip">${icon('pip', 20)}</button>
            <button class="p-btn p-theatre" type="button" data-i18n-title="theatre">${icon('theatre', 20)}</button>
            <button class="p-btn p-fs" type="button" data-i18n-title="fullscreen">${icon('maximize', 20)}</button>
          </div>
        </div>
      </div>
      <div class="p-menu" hidden role="menu"></div>`

    const q = (s) => $(s, this.root)
    this.video = q('video')
    this.el = {
      spinner: q('.p-spinner'),
      flash: q('.p-flash'),
      unmute: q('.p-unmute'),
      ui: q('.p-ui'),
      big: q('.p-big'),
      progress: q('.p-progress'),
      buffer: q('.p-buffer'),
      played: q('.p-played'),
      knob: q('.p-knob'),
      tip: q('.p-tip'),
      thumb: q('.p-thumb'),
      play: q('.p-play'),
      back: q('.p-back'),
      fwd: q('.p-fwd'),
      mute: q('.p-mute'),
      vol: q('.p-vol'),
      time: q('.p-time'),
      live: q('.p-live'),
      liveText: q('.p-live-text'),
      latency: q('.p-latency'),
      backLive: q('.p-back-live'),
      quality: q('.p-quality'),
      qLabel: q('.p-q-label'),
      qSpeed: q('.p-q-speed'),
      chat: q('.p-chat'),
      pip: q('.p-pip'),
      fs: q('.p-fs'),
      theatre: q('.p-theatre'),
      chapBtn: q('.p-chapters'),
      chapLabel: q('.p-chap-label'),
      menu: q('.p-menu'),
      mutedNote: q('.p-mutednote'),
      mutedText: q('.p-mutednote-text'),
      mutedSkip: q('.p-mutednote-skip'),
      ad: q('.p-adbreak'),
      adTitle: q('.p-adbreak-title'),
      adSub: q('.p-adbreak-sub'),
      adHint: q('.p-adbreak-hint'),
      top: q('.p-top'),
      topAvatar: q('.p-top-avatar'),
      topName: q('.p-top-name'),
      topGame: q('.p-top-game'),
      topTitle: q('.p-top-title'),
    }
    this.el.topAvatar.addEventListener('error', () => {
      this.el.topAvatar.hidden = true
      this.el.topAvatar.dataset.failed = this.el.topAvatar.getAttribute('src') || ''
    })
    if (typeof ResizeObserver === 'function') {
      new ResizeObserver(() => this.root.style.setProperty('--p-top-h', `${this.el.top.offsetHeight}px`)).observe(this.el.top)
    }

    const v = this.video
    const p = this.o.prefs
    v.volume = p.volume ?? 1
    v.muted = Boolean(p.muted)
    this.el.vol.value = String(v.muted ? 0 : v.volume)

    for (const name of [
      'waiting',
      'playing',
      'pause',
      'seeking',
      'seeked',
      'stalled',
      'ratechange',
      'emptied',
      'ended',
      'resize',
      'error',
    ]) {
      v.addEventListener(name, () => {
        if (!isDetailed()) return
        const at = Number.isFinite(v.currentTime) ? v.currentTime.toFixed(1) : '?'
        let ahead = 0
        try {
          for (let i = 0; i < v.buffered.length; i++) {
            if (v.buffered.start(i) <= v.currentTime + 0.2 && v.buffered.end(i) > v.currentTime) ahead = v.buffered.end(i) - v.currentTime
          }
        } catch {}
        const extra =
          name === 'resize'
            ? ` · ${v.videoWidth}×${v.videoHeight}`
            : name === 'ratechange'
              ? ` · ${v.playbackRate}×`
              : name === 'error'
                ? ` · code ${v.error?.code ?? '?'}`
                : ''
        trace('lecteur', `Vidéo : ${name}`, `${this.kind || '?'} · à ${at} s · tampon ${ahead.toFixed(1)} s${extra}`)
      })
    }
    v.addEventListener('play', () => this.syncPlay())
    v.addEventListener('pause', () => {
      this.stalledAt = 0
      this.health?.stallEnd()
      this.syncPlay()
      this.showUI()
      this.o.onPause?.()
    })
    v.addEventListener('waiting', () => {
      this.el.spinner.hidden = false
      this.passHole()
      if (this.kind === 'live' && !v.paused && !v.seeking && !this.stalledAt) {
        this.stalledAt = Date.now()
        this.stallPos = v.currentTime
        if (this.hls) {
          this.watchStall()
          this.watchFormatStall()
        }
      }
      this.noteStall()
    })
    v.addEventListener('seeking', () => {
      this.startPos = 0
      this.passHole()
    })
    v.addEventListener('seeked', () => {
      this.seekedAt = Date.now()
    })
    v.addEventListener('playing', () => {
      this.startPos = 0
      this.el.spinner.hidden = true
      this.scheduleHide()
      this.playedSinceAttach = true
      this.holdPaused = false
      this.health?.stallEnd()
    })
    v.addEventListener('canplay', () => {
      this.el.spinner.hidden = true
    })
    v.addEventListener('timeupdate', () => this.onTime())
    v.addEventListener('progress', () => this.drawBuffer())
    v.addEventListener('durationchange', () => this.onTime())
    v.addEventListener('volumechange', () => this.syncVolume())
    v.addEventListener('ratechange', () => this.onRateChange())
    v.addEventListener('error', () => this.onMediaError())
    v.addEventListener('playing', () => {
      if (!this.speedNotice) return
      this.speedNotice = false
      if (this.kind === 'vod' && v.playbackRate !== 1) this.flash(speedText(v.playbackRate))
    })
    v.addEventListener('enterpictureinpicture', () => this.root.classList.add('in-pip'))
    v.addEventListener('leavepictureinpicture', () => this.root.classList.remove('in-pip'))
    v.addEventListener('webkitpresentationmodechanged', () => {
      this.root.classList.toggle('in-pip', v.webkitPresentationMode === 'picture-in-picture')
    })

    const on = (el, fn) =>
      el.addEventListener('click', (e) => {
        e.stopPropagation()
        fn(e)
        this.showUI()
      })
    on(this.el.big, () => this.togglePlay())
    on(this.el.play, () => this.togglePlay())
    on(this.el.back, () => this.seekBy(-10))
    on(this.el.fwd, () => this.seekBy(10))
    on(this.el.mute, () => this.toggleMute())
    on(this.el.live, () => this.goLive())
    on(this.el.backLive, () => this.backToLive?.())
    on(this.el.latency, () => this.goLive())
    on(this.el.quality, () => this.toggleMenu())
    on(this.el.chapBtn, () => this.toggleChapters())
    this.video.addEventListener('timeupdate', () => this.updateChapterLabel())
    on(this.el.chat, () => this.o.onToggleChat())
    on(this.el.pip, () => this.togglePiP())
    on(this.el.fs, () => this.toggleFullscreen())
    on(this.el.theatre, () => this.o.onTheatre?.())
    on(this.el.unmute, () => {
      this.video.muted = false
      this.el.unmute.hidden = true
    })
    on(this.el.mutedSkip, () => {
      if (this.el.mutedNote.dataset.mode === 'silent') {
        this.silentNoteClosed = true
        this.updateMutedNote(this.video.currentTime)
        return
      }
      const r = this.mutedAt(this.video.currentTime)
      if (r) this.video.currentTime = Math.min(r.end + 0.5, Number.isFinite(this.video.duration) ? this.video.duration - 1 : r.end + 0.5)
    })
    this.el.mutedNote.addEventListener('click', (e) => e.stopPropagation())
    this.el.vol.addEventListener('input', (e) => {
      e.stopPropagation()
      v.volume = Number(this.el.vol.value)
      v.muted = v.volume === 0
    })
    this.el.vol.addEventListener('click', (e) => e.stopPropagation())
    this.el.menu.addEventListener('click', (e) => this.onMenuClick(e))

    if (!document.pictureInPictureEnabled && !v.webkitSupportsPresentationMode) this.el.pip.hidden = true

    const prog = this.el.progress
    prog.addEventListener('pointerdown', (e) => {
      e.stopPropagation()
      if (e.button !== 0) return
      this.dragging = true
      this.root.classList.add('scrubbing')
      prog.setPointerCapture(e.pointerId)
      this.scrubTo(e)
    })
    prog.addEventListener('pointermove', (e) => {
      this.hoverTip(e)
      if (this.dragging) this.scrubTo(e)
    })
    prog.addEventListener('pointerleave', () => {
      if (!this.dragging) this.hideTip()
    })
    const end = (e) => {
      if (!this.dragging) return
      this.dragging = false
      this.root.classList.remove('scrubbing')
      this.hideTip()
      this.showUI()
      if (e.type === 'pointercancel') {
        this.onTime()
        return
      }
      const target = this.positionFrom(e)
      if (target === null) return
      if (this.kind === 'live') this.rewindLiveTo(this.liveElapsed() - target)
      else this.video.currentTime = target
    }
    prog.addEventListener('pointerup', end)
    prog.addEventListener('pointercancel', end)
    prog.addEventListener('click', (e) => e.stopPropagation())

    this.root.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'mouse') this.showUI()
    })
    this.root.addEventListener('mouseleave', () => this.scheduleHide(600))
    this.root.addEventListener('click', (e) => this.onSurfaceClick(e))
    this.root.addEventListener('pointerdown', (e) => this.onSurfaceDown(e))
    this.root.addEventListener('pointermove', (e) => this.onSurfaceMove(e))
    window.addEventListener('pointerup', (e) => this.onSurfaceUp(e), true)
    window.addEventListener('pointercancel', (e) => this.onSurfaceUp(e), true)
    this.root.addEventListener('contextmenu', (e) => {
      if (this.spaceHold?.pointer != null) e.preventDefault()
    })
    this.root.addEventListener('dblclick', (e) => {
      if (e.target.closest('.p-bottom, .p-menu, .p-big')) return
      if (matchMedia('(pointer: fine)').matches) this.toggleFullscreen()
    })
    document.addEventListener('keydown', (e) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return
      if (this.o.keysActive ? this.o.keysActive() : this.root.contains(document.activeElement)) this.onKey(e)
    })
    document.addEventListener('keyup', (e) => {
      if (e.key === ' ' && this.spaceHold?.pointer == null) this.endSpaceHold(true)
    })
    window.addEventListener('blur', () => this.endSpaceHold(false))
    document.addEventListener('visibilitychange', () => this.onVisibility())

    document.addEventListener('fullscreenchange', () => this.syncFullscreen())
    document.addEventListener('webkitfullscreenchange', () => this.syncFullscreen())

    this.syncVolume()
    this.syncPlay()
  }

  load({ links, variants, kind, startAt = 0, clip = false }) {
    this.links = links
    this.unplayable = new Set()
    this.bgQuality = null
    clearTimeout(this.bgTimer)
    if (document.hidden && this.o.prefs.bgDataSaver) this.bgTimer = setTimeout(() => this.lowerForBackground(), BG_SAVER_MS)
    this.variants = variants && typeof variants === 'object' ? variants : {}
    this.kind = kind
    this.vodAdsLogged = false
    this.keepSpeed = kind === 'vod' && !clip
    this.liveSource = null
    this.qualityNote = null
    this.delayNoted = false
    this.root.dataset.kind = kind
    this.el.progress.hidden = kind !== 'vod'
    this.liveTimeline = null
    this.root.classList.remove('live-timeline')
    this.backToLive = null
    this.el.backLive.hidden = true
    this.setChapters([])
    this.setStoryboard(null)
    this.broadcastStart = null
    this.soundSpans = []
    // reset here, not in setMuted, which runs after load()
    this.unmutedSpans = []
    this.unmutedToldAt = 0
    this.silentVod = false
    this.silentNoteClosed = false
    // links can be rebuilt for the same VOD, so they can't identify the video
    const loadToken = (this.loadToken = (this.loadToken ?? 0) + 1)
    clearTimeout(this.silenceTimer)
    if (kind === 'vod' && !clip) this.silenceTimer = setTimeout(() => this.probeSilence(this.links, loadToken), SILENCE_PROBE_MS)
    this.setMuted([])
    this.endAdBreak()
    this.adBreaks.clear()
    this.adSeen = []
    this.rebuilds = []
    this.mediaFixAt = 0
    this.health = new PlaybackHealth(Date.now(), this.video)
    this.el.liveText.textContent = t('live_now')
    this.el.live.classList.remove('behind')
    this.el.latency.textContent = ''
    // each new source resets playbackRate to defaultPlaybackRate
    const rate = this.keepSpeed ? validSpeed(this.o.prefs.vodSpeed) : 1
    this.video.defaultPlaybackRate = rate
    this.video.playbackRate = rate
    this.speedNotice = this.keepSpeed && rate !== 1
    this.quality = pickQuality(Object.keys(links), this.o.prefs.qualityPref, this.variants)
    this.autoOriginal =
      kind === 'vod' && isAutoKey(this.quality) && Boolean(links.Source) && links.Source !== links.Auto && this.variants.Source?.h > 1080
    this.autoStalls = []
    if (this.autoOriginal) this.quality = 'Source'
    this.updateQualityLabel()
    this.attach(links[this.quality], startAt)
    this.applyCompressor()
    this.showUI()
  }

  applyCompressor() {
    const on = canCompress && Boolean(this.o.prefs.audioCompressor)
    if (!this.audioGraph) {
      if (!on) return
      audioCtx ??= new AudioContext()
      if (audioCtx.state !== 'running') {
        wakeAudio().then(() => this.applyCompressor())
        return
      }
      const comp = audioCtx.createDynamicsCompressor()
      comp.threshold.value = -50
      comp.knee.value = 40
      comp.ratio.value = 12
      comp.attack.value = 0
      comp.release.value = 0.25
      comp.connect(audioCtx.destination)
      this.audioGraph = { src: audioCtx.createMediaElementSource(this.video), comp, on: null }
    }
    const g = this.audioGraph
    if (g.on === on) return
    g.src.disconnect()
    g.src.connect(on ? g.comp : audioCtx.destination)
    g.on = on
  }

  setCompressor(on) {
    this.o.prefs.audioCompressor = on
    this.o.savePrefs()
    this.applyCompressor()
    const v = this.video,
      src = v.currentSrc
    if (on && canCompress && /\.mp4(\?|$)/i.test(src) && !src.includes('/api/proxy?') && v.crossOrigin !== 'anonymous') this.attach(src)
  }

  async attach(url, startAt = 0, { keepPaused = false } = {}) {
    const v = this.video
    const token = (this.attachToken = (this.attachToken ?? 0) + 1)
    this.holdPaused = keepPaused
    this.health?.newSource(v)
    this.playedSinceAttach = false
    this.destroyHls()
    this.el.spinner.hidden = false
    this.relayMove = null
    if (!url) return
    this.netFails = 0
    this.skippedFrags = 0
    this.holes = []
    this.pendingHole = null
    this.startPos = this.kind === 'vod' && startAt > 1 ? startAt : 0
    this.unmute = this.kind === 'vod' ? {} : null
    this.prefetchAhead = 0
    this.behindTarget = undefined
    this.stalledAt = 0
    this.livePlaylist = null
    this.floorCheckAt = 0
    this.floorSeekAt = 0
    this.holdingBehind = false
    this.aligned = false
    this.alignFrom = 0
    this.driftSince = 0
    this.lastRealign = 0

    const start = () => {
      if (token !== this.attachToken) return
      if (startAt > 1 && this.kind === 'vod') {
        try {
          v.currentTime = startAt
        } catch {}
      }
      if (!keepPaused) this.tryPlay()
    }

    // Web Audio plays silence for another origin without CORS, the clip then needs the relay
    if (/\.mp4(\?|$)/i.test(url)) {
      const compress = canCompress && Boolean(this.o.prefs.audioCompressor)
      const relay = () => proxyLink(playbackBase(), url, true)
      if (compress) v.crossOrigin = 'anonymous'
      else v.removeAttribute('crossorigin')
      let host = ''
      try {
        host = new URL(url).hostname
      } catch {}
      const direct = !compress || !/(^|\.)twitchcdn\.net$/i.test(host)
      v.src = direct ? url : relay()
      if (compress && direct) {
        v.addEventListener(
          'error',
          () => {
            if (token !== this.attachToken || v.src !== url) return
            v.src = relay()
            v.load()
          },
          { once: true },
        )
      }
      v.addEventListener('loadedmetadata', start, { once: true })
      v.load()
      return
    }
    v.removeAttribute('crossorigin')

    // native HLS comes last, only hls.js lets us fix addresses on the fly
    const native = Boolean(v.canPlayType('application/vnd.apple.mpegurl'))
    const Hls = await loadHls()
    if (token !== this.attachToken) return

    const hqSource = isHqUrl(url)
    if (Hls?.isSupported()) {
      const master = String(this.quality).toLowerCase() === 'auto'
      const hls = new Hls({
        ...(hqSource
          ? {}
          : {
              xhrSetup: (xhr, reqUrl) => {
                let fixed = liveRequestUrl(reqUrl, url)
                const mv = this.relayMove
                if (mv?.token === token) fixed = linkMoved(fixed, mv.from, mv.to)
                if (fixed !== reqUrl) xhr.open('GET', fixed, true)
                xhr.addEventListener('progress', () => {
                  this.bytesAt = Date.now()
                })
              },
            }),
        ...bufferConfig(this.kind),
        // Twitch declares 6 s segments that last 2 s, so counting in segments stays far behind
        liveSyncDuration: LIVE_BEHIND_PLAIN + this.extraBehind(),
        // without a declared end, hls.js takes a VOD for a live and starts at its edge
        startPosition: this.kind === 'vod' ? (startAt > 1 ? startAt : 0) : -1,
        ...(this.kind === 'vod'
          ? { fLoader: unmuteLoader(Hls, this) }
          : this.kind === 'live'
            ? { fLoader: audioProbeLoader(Hls, this) }
            : {}),
        ...(hqSource
          ? { pLoader: hqPlaylistLoader(Hls, this, this.kind === 'live' && !master) }
          : this.kind === 'live' && !master
            ? { pLoader: prefetchPlaylistLoader(Hls, this) }
            : this.kind === 'vod'
              ? { pLoader: vodAdsPlaylistLoader(Hls, this) }
              : {}),
      })
      this.hls = hls
      this.directFails = 0
      this.audioFormats = new Map()
      this.audioPlaying = null
      this.realAudio = new Map()
      this.audioInit = null
      this.badAudio = new Set()
      if (usesManagedMediaSource(hls.config)) guardManagedMediaSource(Hls, hls, v, (name) => this.health?.add(name))
      journalStep(
        'lecteur',
        'Chargement : nouvelle instance hls.js',
        `${this.kind} · ${hqSource ? 'flux du compte' : describeRequest(url)}${master ? ' · Auto' : ''}`,
      )
      hls.loadSource(url)
      hls.attachMedia(v)
      if (this.kind === 'vod' && !hqSource) this.watchVod(token)
      if (isDetailed()) this.traceHls(Hls, hls, token)
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        // hls.js skips 60 fps levels at first, and never goes up to a lower frame rate
        if (master) {
          const lv = hls.levels || []
          const fps = (l) => l.frameRate || 0
          let best = -1
          lv.forEach((l, i) => {
            if (!(l.height > 0) || l.height > 720) return
            if (lv.some((o) => o.height > l.height && fps(o) > 0 && fps(o) < fps(l))) return
            if (best < 0 || l.height > lv[best].height || (l.height === lv[best].height && l.bitrate > lv[best].bitrate)) best = i
          })
          if (best >= 0) hls.startLevel = best
        }
        if (!keepPaused) this.tryPlay()
      })
      const slowWatch = new SlowRelayWatch()
      hls.on(Hls.Events.FRAG_LOADED, (_e, d) => {
        this.directFails = 0
        this.netFails = 0
        this.skippedFrags = 0
        if (token === this.attachToken && !hqSource) this.noteRelaySpeed(slowWatch, d?.frag, token)
      })
      hls.on(Hls.Events.LEVEL_UPDATED, (_e, d) => {
        if (token !== this.attachToken) return
        if (this.kind !== 'live') {
          this.readSoundSpans(d.details)
          return
        }
        this.readAdBreaks(d.details)
        if (noteLivePlaylist(this, d) && this.streamWait) {
          console.info('[Unblock] Direct : la chaîne envoie de nouveau des segments.')
          this.streamWait = false
          if (this.stalledAt) this.watchStall()
        }
      })
      hls.on(Hls.Events.LEVEL_SWITCHED, (_e, d) => {
        const h = hls.levels?.[d.level]?.height
        this.autoLevel = h ? `${h}p` : ''
        this.updateQualityLabel()
      })
      hls.on(Hls.Events.FRAG_PARSING_INIT_SEGMENT, (_e, d) => {
        if (token === this.attachToken && this.kind === 'live') this.noteAudioFormat(hls, d)
      })
      hls.on(Hls.Events.FRAG_PARSED, (_e, d) => {
        if (token === this.attachToken && this.kind === 'live') this.compareAudio(d?.frag)
      })
      hls.on(Hls.Events.FRAG_CHANGED, (_e, d) => {
        if (token !== this.attachToken || this.kind !== 'live') return
        if (this.badAudio.has(segKey(d?.frag))) this.fixAudio(hls, d.frag, token)
        else this.checkAudioFormat(hls, d?.frag)
      })
      hls.on(Hls.Events.ERROR, (_e, data) => {
        if (!hqSource && noteDirectSegmentError(Hls, data, this) && data.fatal) {
          hls.startLoad()
          return
        }
        if (token !== this.attachToken) return
        if (!data.fatal) {
          if (data.details === CODEC_ADD_ERROR) this.codecRefused = token
          this.health?.hlsIssue(data.details)
          return
        }
        logError('lecteur', `hls.js ${data.type} · ${data.details}${data.response?.code ? ` · HTTP ${data.response.code}` : ''}`)
        if (hqSource && this.o.onFatal) {
          hls.stopLoad()
          setTimeout(() => {
            if (token === this.attachToken && !this.o.onFatal()) this.rebuild(token)
          }, 0)
          return
        }
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && (data.details === CODEC_FATAL_ERROR || this.codecRefused === token)) {
          hls.stopLoad()
          setTimeout(() => {
            if (token === this.attachToken && !this.dropUnplayable()) this.rebuild(token)
          }, 0)
          return
        }
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          let down = navigator.onLine !== false ? failedProxy(data) : null
          const mv = this.relayMove
          if (down && mv?.token === token && down === mv.from) down = mv.to
          if (down && this.o.onWorkerDown?.(down)) return
          if (this.skipMissingFrag(hls, data)) return
          return this.retryLoad(hls, token)
        }
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaFixAllowed(this)) {
          this.health?.add('recover')
          this.audioPlaying = null
          recoverMedia(hls, v, this.kind === 'vod' ? this.resumeAt() : -1)
        } else this.rebuild(token)
      })
    } else if (hqSource && this.o.onFatal) {
      setTimeout(() => {
        if (token === this.attachToken && !this.o.onFatal()) this.o.onError?.()
      }, 0)
    } else if (native && !hqSource) {
      v.src = url
      v.addEventListener('loadedmetadata', start, { once: true })
      v.load()
    } else {
      this.el.spinner.hidden = true
      this.o.onError?.()
    }
  }

  async tryPlay() {
    try {
      await this.video.play()
    } catch (err) {
      if (err?.name !== 'NotAllowedError') return
      if (!this.video.muted) {
        this.autoMuted = true
        this.video.muted = true
      }
      try {
        await this.video.play()
        $('span', this.el.unmute).textContent = t('unmute')
        this.el.unmute.hidden = false
      } catch {
        if (this.autoMuted) {
          this.autoMuted = false
          this.video.muted = false
        }
        this.syncPlay()
      }
    }
  }

  retryLoad(hls, token) {
    this.clearRetry()
    const again = () => {
      this.clearRetry()
      if (token !== this.attachToken || this.hls !== hls) return
      // startLoad does nothing when the playlist was never read
      if (!hls.levels?.length && hls.url) hls.loadSource(hls.url)
      else hls.startLoad()
    }
    if (navigator.onLine === false) {
      this.onlineWait = again
      window.addEventListener('online', again, { once: true })
      return
    }
    if (++this.netFails > NET_RETRIES) {
      console.info('[Unblock] Lecture : erreur réseau persistante, abandon.')
      this.stop()
      this.el.spinner.hidden = true
      this.o.onError?.()
      return
    }
    this.health?.add('retry')
    this.retryTimer = setTimeout(again, 1000 * 2 ** this.netFails)
  }

  clearRetry() {
    clearTimeout(this.retryTimer)
    this.retryTimer = null
    if (this.onlineWait) {
      window.removeEventListener('online', this.onlineWait)
      this.onlineWait = null
    }
  }

  rebuild(token) {
    // the old instance can report more fatal errors before the restart, count them once
    if (token !== this.attachToken || this.rebuildTimer) return
    const now = Date.now()
    this.rebuilds = (this.rebuilds ?? []).filter((at) => now - at < REBUILD_WINDOW_MS)
    if (this.rebuilds.length >= MAX_REBUILDS) {
      this.stop()
      this.el.spinner.hidden = true
      this.o.onError?.()
      return
    }
    this.rebuilds.push(now)
    this.health?.add('rebuild')
    console.info('[Unblock] Lecture bloquée : nouvelle instance de hls.js.')
    this.el.spinner.hidden = false
    // hls.js must not be destroyed while it is still sending this error
    this.rebuildTimer = setTimeout(() => {
      this.rebuildTimer = null
      if (token === this.attachToken)
        this.attach(this.links[this.quality], this.kind === 'vod' ? this.resumeAt() : 0, { keepPaused: this.pausedForReattach() })
    }, 1000)
  }

  watchStall() {
    clearTimeout(this.stallTimer)
    this.streamWait = false
    const token = this.attachToken
    this.stallTimer = setTimeout(() => {
      const v = this.video
      if (token !== this.attachToken || !this.hls || !this.stalledAt || v.paused || v.currentTime !== this.stallPos) return
      if (document.hidden || navigator.onLine === false) {
        this.watchStall()
        return
      }
      if (liveHalted(this)) {
        if (this.o.onHalted?.()) return
        console.info('[Unblock] Direct : plus aucun segment nouveau (coupure de la chaîne), attente.')
        this.streamWait = true
        return
      }
      this.rebuild(token)
    }, STALL_REBUILD_MS)
  }

  watchVod(token) {
    clearInterval(this.vodTimer)
    let pos = -1
    let since = Date.now()
    this.bytesAt = since
    this.vodTimer = setInterval(() => {
      const v = this.video
      if (token !== this.attachToken || !this.hls) {
        clearInterval(this.vodTimer)
        return
      }
      const now = Date.now()
      // ended doesn't always fire, the video can stop just before
      const atEnd = v.ended || (Number.isFinite(v.duration) && v.duration - v.currentTime < 2)
      if (v.paused || atEnd || document.hidden || navigator.onLine === false || this.rebuildTimer) {
        pos = -1
        since = now
        return
      }
      if (v.currentTime !== pos) {
        pos = v.currentTime
        since = now
        return
      }
      if (now - since < VOD_STALL_MS || now - (this.bytesAt || 0) < VOD_STALL_MS) return
      since = now
      logError(
        'lecteur',
        `VOD figée à ${formatClock(v.currentTime)}${v.seeking ? ' (saut en attente)' : ''} : plus rien reçu depuis ${VOD_STALL_MS / 1000} s, relance`,
      )
      this.rebuild(token)
    }, VOD_WATCH_MS)
  }

  skipMissingFrag(hls, data) {
    const f = data.frag
    const code = data.response?.code
    if (this.kind !== 'vod' || !f || !/^frag/i.test(data.details || '') || (code !== 404 && code !== 410)) return false
    if (!Number.isFinite(f.start) || !(f.duration > 0) || ++this.skippedFrags > MAX_SKIPPED_FRAGS) return false
    const hole = { start: f.start, end: f.start + f.duration + 0.05 }
    const d = this.video.duration
    if (Number.isFinite(d) && hole.end >= d - 0.5) {
      const eos = window.Hls?.Events?.BUFFER_EOS
      if (!eos) return false
      let gap = f.start
      for (let moved = true; moved;) {
        moved = false
        for (const x of this.holes)
          if (x.start < gap && Math.abs(x.end - gap) < 0.5) {
            gap = x.start
            moved = true
          }
      }
      // end of stream cuts the duration to what is loaded, so only if playback leads there
      if (!this.loadedUpTo(gap)) return false
      console.info(`[Unblock] VOD : fin introuvable à partir de ${formatClock(gap)}, la vidéo s'arrête là.`)
      this.pendingHole = { start: gap, end: hole.end, final: true }
      this.health?.add('missing')
      hls.trigger(eos, {})
      return true
    }
    console.info(`[Unblock] VOD : segment introuvable à ${formatClock(f.start)}, sauté.`)
    this.health?.add('missing')
    if (!this.holes.some((x) => x.start === hole.start)) this.holes.push(hole)
    this.pendingHole = hole
    this.passHole()
    return true
  }

  loadedUpTo(to) {
    const b = this.video.buffered
    const t = this.resumeAt()
    let end = null
    for (let i = 0; i < b.length; i++) {
      if (b.start(i) - 0.5 <= t || (end !== null && b.start(i) - end < 0.5)) end = b.end(i)
      else break
    }
    return end !== null && Math.abs(end - to) < 0.5
  }

  passHole() {
    const h = this.pendingHole
    if (!h || !this.hls) return
    const v = this.video
    const t0 = v.currentTime
    const b = v.buffered
    let buffered = false
    for (let i = 0; i < b.length; i++) if (b.start(i) - 0.1 <= t0 && t0 < b.end(i) - 0.1) buffered = true
    if (t0 < h.start - 0.5 && buffered) return
    if (h.final && t0 >= h.start - 0.5) return
    this.pendingHole = null
    let to = t0
    for (let moved = true; moved;) {
      moved = false
      for (const x of this.holes)
        if (to >= x.start - 0.5 && to < x.end) {
          to = x.end
          moved = true
        }
    }
    if (to !== t0) v.currentTime = to
    this.hls.startLoad(to)
  }

  onMediaError() {
    const v = this.video
    if (this.hls || !v.currentSrc || v.currentSrc.startsWith('blob:')) return
    logError('lecteur', `vidéo : erreur ${v.error?.code ?? '?'} ${v.error?.message || ''}`)
    this.el.spinner.hidden = true
    const down = v.error?.code === 2 && navigator.onLine !== false ? (proxyBaseOf(v.currentSrc) ?? vpsRelayOf(v.currentSrc)) : null
    if (down && this.o.onWorkerDown?.(down)) return
    this.o.onError?.()
  }

  stop() {
    this.clearRetry()
    this.clearRebuild()
    this.hls?.stopLoad()
    this.video.pause()
  }

  clearRebuild() {
    clearTimeout(this.stallTimer)
    clearInterval(this.vodTimer)
    clearTimeout(this.formatStallTimer)
    clearTimeout(this.rebuildTimer)
    this.rebuildTimer = null
    this.streamWait = false
  }

  destroyHls() {
    this.clearRetry()
    this.clearRebuild()
    if (this.hls) {
      this.hls.destroy()
      this.hls = null
    }
    if (this.autoLevel) {
      this.autoLevel = ''
      this.updateQualityLabel()
    }
  }

  destroy() {
    this.attachToken = (this.attachToken ?? 0) + 1
    this.loadToken = (this.loadToken ?? 0) + 1
    clearTimeout(this.silenceTimer)
    this.destroyHls()
    this.health = null
    this.endAdBreak()
    this.adBreaks.clear()
    this.video.pause()
    this.video.removeAttribute('src')
    this.video.load()
    this.closeMenu()
    if (document.pictureInPictureElement === this.video) document.exitPictureInPicture().catch(() => {})
  }

  swapLinks(links, variants = this.variants, { quality = null } = {}) {
    this.links = Object.fromEntries(Object.entries(links).filter(([k]) => !this.unplayable?.has(k)))
    links = this.links
    this.variants = variants && typeof variants === 'object' ? variants : {}
    if (quality && links[quality]) this.quality = quality
    else if (!links[this.quality]) this.quality = pickQuality(Object.keys(links), this.o.prefs.qualityPref, this.variants)
    this.health?.add('swap')
    this.updateQualityLabel()
    this.attach(links[this.quality], this.kind === 'vod' ? this.resumeAt() : 0, { keepPaused: this.pausedForReattach() })
  }

  traceHls(Hls, hls, token) {
    const mine = () => token === this.attachToken
    const level = (i) => {
      const l = hls.levels?.[i]
      return l ? `${l.height || '?'}p${l.frameRate ? Math.round(l.frameRate) : ''} · ${(l.bitrate / 1e6).toFixed(1)} Mb/s` : '?'
    }
    hls.on(Hls.Events.MANIFEST_PARSED, (_e, d) => {
      if (mine())
        trace(
          'lecteur',
          'Liste maîtresse lue',
          `${d?.levels?.length ?? 0} qualité(s) · ${(d?.levels || []).map((l) => `${l.height || '?'}p`).join(', ')}`,
        )
    })
    hls.on(Hls.Events.LEVEL_LOADED, (_e, d) => {
      if (!mine()) return
      const st = d?.stats
      const ms = st?.loading ? Math.round((st.loading.end || 0) - (st.loading.start || 0)) : null
      trace(
        'lecteur',
        'Playlist lue',
        `${level(d?.level)} · ${d?.details?.fragments?.length ?? '?'} segments${d?.details?.live ? ' · direct' : ''}${ms != null ? ` · ${ms} ms` : ''}`,
      )
    })
    hls.on(Hls.Events.LEVEL_SWITCHING, (_e, d) => {
      if (mine()) trace('lecteur', 'Changement de qualité (hls.js)', level(d?.level))
    })
    let slowAt = 0
    hls.on(Hls.Events.FRAG_LOADED, (_e, d) => {
      if (!mine()) return
      const st = d?.frag?.stats
      const ms = st?.loading ? (st.loading.end || 0) - (st.loading.start || 0) : 0
      const dur = (d?.frag?.duration || 0) * 1000
      if (!dur || ms <= dur || Date.now() - slowAt < 10_000) return
      slowAt = Date.now()
      trace('lecteur', 'Segment lent', `${Math.round(ms)} ms pour ${(dur / 1000).toFixed(1)} s · ${describeRequest(d?.frag?.url || '')}`)
    })
    hls.on(Hls.Events.ERROR, (_e, data) => {
      if (mine() && !data?.fatal)
        trace(
          'lecteur',
          'Erreur réglée par hls.js',
          `${data?.type} · ${data?.details}${data?.response?.code ? ` · HTTP ${data.response.code}` : ''}`,
        )
    })
  }

  noteRelaySpeed(watch, frag, token) {
    if (!this.o.onSlowRelay) return
    const timing = fragTiming(frag)
    if (!timing) return
    const moved = this.relayMove?.token === token
    const m = watch.note({ ...timing, vod: this.kind === 'vod', relay: !moved && proxyBaseOf(frag.url) === RELAY_BASE })
    if (m) this.o.onSlowRelay(m)
  }

  moveRelay(links, from, to) {
    const kept = Object.fromEntries(Object.entries(links ?? {}).filter(([k]) => !this.unplayable?.has(k)))
    if (!this.hls || !from || !to || !kept[this.quality]) {
      const token = this.attachToken
      setTimeout(() => {
        if (token === this.attachToken) this.swapLinks(links)
      }, 0)
      return
    }
    this.links = kept
    this.relayMove = { token: this.attachToken, from, to }
    this.health?.add('swap')
  }

  dropUnplayable() {
    const bad = this.quality
    const url = this.links[bad]
    const keep = Object.fromEntries(Object.entries(this.links).filter(([k, u]) => k !== bad && u !== url))
    const next = pickQuality(Object.keys(keep), this.o.prefs.qualityPref, this.variants)
    if (!next) return false
    this.unplayable ??= new Set()
    for (const k of Object.keys(this.links)) if (!(k in keep)) this.unplayable.add(k)
    console.info(`[Unblock] ${qualityLabel(bad)} : codec que ce navigateur ne lit pas, ${qualityLabel(next)} à la place.`)
    this.links = keep
    this.quality = next
    this.health?.add('codec')
    this.updateQualityLabel()
    this.o.onUnplayable?.(qualityText(bad, this.variants), qualityText(next, this.variants))
    this.attach(keep[next], this.kind === 'vod' ? this.resumeAt() : 0, { keepPaused: this.pausedForReattach() })
    return true
  }

  resumeAt() {
    return this.startPos || this.video.currentTime
  }

  setHqBack(offer) {
    this.hqBack = offer || null
  }

  setQuality(key) {
    if (!this.links[key] || key === this.quality) return
    this.autoOriginal = false
    const at = this.resumeAt()
    const keepPaused = this.pausedForReattach()
    this.quality = key
    this.o.prefs.qualityPref = prefFromKey(key, this.variants, Object.keys(this.links))
    this.o.savePrefs()
    this.updateQualityLabel()
    this.attach(this.links[key], this.kind === 'vod' ? at : 0, { keepPaused })
    this.bgQuality = null
  }

  onVisibility() {
    clearTimeout(this.bgTimer)
    if (document.hidden) {
      if (this.o.prefs.bgDataSaver) this.bgTimer = setTimeout(() => this.lowerForBackground(), BG_SAVER_MS)
      return
    }
    const back = this.bgQuality
    this.bgQuality = null
    if (back && this.links?.[back] && back !== this.quality) this.switchQualityQuietly(back)
  }

  lowerForBackground() {
    if (!document.hidden || !this.links || !this.quality || this.video.paused) return
    if (
      isAudioKey(this.quality) ||
      document.pictureInPictureElement === this.video ||
      this.video.webkitPresentationMode === 'picture-in-picture'
    )
      return
    const usable = Object.keys(this.links).filter((k) => !isAutoKey(k) && !this.unplayable?.has(k))
    const audio = this.o.prefs.bgAudioOnly ? usable.find(isAudioKey) : null
    const keys = sortQualities(
      usable.filter((k) => !isAudioKey(k)),
      this.variants,
    )
    const target = audio ?? keys[keys.length - 1]
    if (!target || target === this.quality) return
    this.bgQuality = this.quality
    this.switchQualityQuietly(target)
  }

  switchQualityQuietly(key) {
    const at = this.resumeAt()
    const keepPaused = this.pausedForReattach()
    this.quality = key
    this.updateQualityLabel()
    this.attach(this.links[key], this.kind === 'vod' ? at : 0, { keepPaused })
  }

  // read before attach(), which empties the video and pauses it
  pausedForReattach() {
    return this.kind === 'vod' && this.video.paused && Boolean(this.playedSinceAttach || this.holdPaused)
  }

  updateQualityLabel() {
    const r = this.video.playbackRate
    this.el.qLabel.textContent = this.quality ? this.menuLabel(this.quality) : ''
    this.el.qSpeed.textContent = this.kind === 'vod' && r !== 1 ? speedText(r) : ''
  }

  setSpeed(s) {
    if (this.kind !== 'vod' || !SPEEDS.includes(s)) return
    const v = this.video
    v.defaultPlaybackRate = s
    v.playbackRate = s
    if (this.keepSpeed && this.o.prefs.vodSpeed !== s) {
      this.o.prefs.vodSpeed = s
      this.o.savePrefs()
    }
    this.updateQualityLabel()
    this.flash(speedText(s))
  }

  stepSpeed(d) {
    const i = SPEEDS.indexOf(validSpeed(this.video.playbackRate))
    this.setSpeed(SPEEDS[Math.max(0, Math.min(SPEEDS.length - 1, i + d))])
  }

  startSpaceHold() {
    const h = this.spaceHold
    if (!h || this.kind !== 'vod') return
    if (h.pointer != null && this.video.paused) {
      this.spaceHold = null
      return
    }
    h.active = true
    h.rate = this.video.playbackRate
    this.video.playbackRate = 2
    this.root.classList.add('speed-hold')
    this.updateQualityLabel()
    this.flash(speedText(2))
    if (h.pointer == null) this.showUI()
  }

  onSurfaceDown(e) {
    if (!e.isPrimary || e.button !== 0 || this.spaceHold || this.kind !== 'vod' || this.video.paused) return
    if (!this.el.menu.hidden) return
    if (e.target.closest('.p-bottom, .p-menu, .p-big, .p-unmute, .p-mutednote, .p-top, button, input, a')) return
    this.spaceHold = {
      timer: setTimeout(() => this.startSpaceHold(), POINTER_HOLD_MS),
      active: false,
      rate: 1,
      pointer: e.pointerId,
      x: e.clientX,
      y: e.clientY,
    }
  }

  onSurfaceMove(e) {
    const h = this.spaceHold
    if (!h || h.active || h.pointer !== e.pointerId) return
    if (Math.hypot(e.clientX - h.x, e.clientY - h.y) > 10) {
      clearTimeout(h.timer)
      this.spaceHold = null
    }
  }

  onSurfaceUp(e) {
    const h = this.spaceHold
    if (!h || h.pointer == null || h.pointer !== e.pointerId) return
    if (h.active) this.holdClickUntil = Date.now() + 400
    this.endSpaceHold(false)
  }

  endSpaceHold(up) {
    const h = this.spaceHold
    if (!h) return
    this.spaceHold = null
    clearTimeout(h.timer)
    if (h.active) {
      this.video.playbackRate = h.rate
      this.root.classList.remove('speed-hold')
      this.updateQualityLabel()
      this.flash(speedText(h.rate))
    } else if (up) {
      this.togglePlay()
      this.showUI()
    }
  }

  onRateChange() {
    if (this.kind !== 'vod') return
    if (this.spaceHold?.active) {
      this.updateQualityLabel()
      return
    }
    const v = this.video
    const r = v.playbackRate
    if (SPEEDS.includes(r)) {
      if (v.defaultPlaybackRate !== r) v.defaultPlaybackRate = r
      if (this.keepSpeed && this.o.prefs.vodSpeed !== r) {
        this.o.prefs.vodSpeed = r
        this.o.savePrefs()
      }
    }
    this.updateQualityLabel()
  }

  setLiveSource(id) {
    this.liveSource = id || null
  }

  setHeading({ name = '', title = '', game = '', avatar = '' } = {}) {
    const { top, topAvatar, topName, topGame, topTitle } = this.el
    topName.textContent = name
    topGame.textContent = game
    topGame.hidden = !game
    topTitle.textContent = title
    topTitle.hidden = !title
    if (avatar && topAvatar.dataset.failed !== avatar) {
      if (topAvatar.getAttribute('src') !== avatar) topAvatar.src = avatar
      topAvatar.hidden = false
    } else topAvatar.hidden = true
    top.hidden = !name && !title
  }

  debugInfo() {
    const v = this.video
    const engine = this.hls ? `hls.js ${window.Hls?.version ?? '?'} ${this.engineName()}` : this.engineName()
    const q = this.quality ? `${this.quality}${this.autoLevel ? `/${this.autoLevel}` : ''}` : null
    const lat = this.kind === 'live' ? this.liveDelay() : 0
    const chDelay = this.kind === 'live' ? this.channelDelay() : 0
    return [
      engine,
      q,
      this.kind === 'live' && this.liveSource ? `src ${this.liveSource}` : null,
      `rate ${v.playbackRate}`,
      lat > 0 ? `delay ${lat.toFixed(1)}s` : null,
      chDelay ? `channel delay ${chDelay}s` : null,
      this.kind === 'live' && this.audioInit ? `audio ${this.audioInit.rate / 1000}k/${this.audioInit.channels}` : null,
      this.audioGraph?.on ? 'compressor' : null,
      this.adBreak ? 'ad break' : null,
      this.healthBrief(),
    ]
      .filter(Boolean)
      .join(' · ')
  }

  engineName() {
    if (this.hls) return usesManagedMediaSource(this.hls.config) ? 'MMS' : 'MSE'
    return /\.mp4(\?|$)/i.test(this.video.currentSrc || '') ? 'mp4' : 'native'
  }

  proxyName() {
    const base = proxyBaseOf(this.links?.[this.quality] || '')
    if (!base) return null
    return base === RELAY_BASE ? 'relais' : base === API_URL ? 'Worker' : 'autre Worker'
  }

  relayName() {
    return this.proxyName() ?? (vpsRelayOf(this.links?.[this.quality] || '') ? 'relais de Sofia' : null)
  }

  bufferState() {
    const v = this.video
    const b = v.buffered
    const t = v.currentTime
    let ahead = 0
    let behind = 0
    for (let i = 0; i < b.length; i++) {
      if (b.start(i) - 0.1 <= t && t <= b.end(i) + 0.1) {
        ahead = Math.max(0, b.end(i) - t)
        behind = Math.max(0, t - b.start(i))
      }
    }
    return { ahead, behind, ranges: b.length }
  }

  noteStall() {
    const v = this.video
    if (!this.health || !this.playedSinceAttach || v.paused || v.seeking || v.ended) return
    if (Date.now() - (this.seekedAt || 0) < 1000) return
    this.health.stallStart()
    this.autoOriginalStall()
  }

  autoOriginalStall(now = Date.now()) {
    if (!this.autoOriginal || !isSourceKey(this.quality) || !this.links?.Auto) return
    this.autoStalls = (this.autoStalls || []).filter((at) => now - at < 60_000).concat(now)
    if (this.autoStalls.length < 2) return
    this.autoOriginal = false
    this.autoStalls = []
    toast(t('q_auto_original_slow'), 'info', 6000)
    this.switchQualityQuietly('Auto')
  }

  watchHealth() {
    const d = this.health?.check(Date.now(), this.video)
    if (d) logError('lecteur', this.healthLine(d))
  }

  flushHealth() {
    if (!this.health || (!this.hls && !this.video.currentSrc)) return
    logError('lecteur', this.healthLine(this.health.check(Date.now(), this.video, { force: true }), true))
  }

  // the log cuts at 300 characters, so the lists go last
  healthLine(d, forced = false) {
    const c = d.c
    const b = this.bufferState()
    const mbps = (bps) => (bps / 1e6).toFixed(1)
    const level = this.hls?.levels?.[this.hls.currentLevel]
    const rate = level?.realBitrate || level?.bitrate || this.variants?.[this.quality]?.bw || 0
    const bw = this.hls?.bandwidthEstimate
    const list = (labels) =>
      Object.entries(labels)
        .filter(([k]) => c[k] > 0)
        .map(([k, label]) => counted(c[k], label))
        .join(', ')
    const fixes = list(HEALTH_FIXES)
    const issues = list(HLS_ISSUES)
    const where = [this.kind, this.engineName(), this.quality ? qualityLabel(this.quality) : null, this.relayName()]
      .filter(Boolean)
      .join(' ')
    const head = `santé${forced ? ' (signalement)' : ''} ${where} à ${formatClock(this.video.currentTime || 0)}, ${Math.max(1, Math.round(d.ms / 60_000))} min`
    const parts = [
      `${c.stalls || 0} décrochage${c.stalls > 1 ? 's' : ''}${c.stalls ? ` (${((c.stallMs || 0) / 1000).toFixed(1)} s)` : ''}`,
      d.total > 0 ? `${((100 * d.dropped) / d.total).toFixed(1)} % d'images perdues (${d.dropped}/${d.total})` : null,
      `tampon +${b.ahead.toFixed(0)}/-${b.behind.toFixed(0)} s${b.ranges > 1 ? ` (${b.ranges} plages)` : ''}`,
      bw > 0 ? `débit ${mbps(bw)}${rate > 0 ? ` pour ${mbps(rate)}` : ''} Mb/s` : null,
      c.mmsPause || c.mmsSeek
        ? `MMS : ${counted(c.mmsPause || 0, ['arrêt', 'arrêts'])}${c.mmsSeek ? `, ${counted(c.mmsSeek, ['reprise au saut', 'reprises au saut'])}` : ''}`
        : null,
      fixes ? `réparations : ${fixes}` : null,
      issues ? `hls.js : ${issues}` : null,
    ]
    return `${head} : ${parts.filter(Boolean).join(' · ')}`
  }

  healthBrief() {
    const h = this.health
    if (!h) return null
    h.readFrames(this.video)
    const s = h.snapshot(Date.now())
    const c = s.c
    const b = this.bufferState()
    const fixes = Object.keys(HEALTH_FIXES).reduce((n, k) => n + (c[k] || 0), 0)
    return [
      `stalls ${c.stalls || 0}${c.stalls ? ` (${Math.round((c.stallMs || 0) / 1000)}s)` : ''}`,
      s.total > 0 ? `drops ${((100 * s.dropped) / s.total).toFixed(1)}%` : null,
      `buf +${Math.round(b.ahead)}/-${Math.round(b.behind)}s`,
      fixes ? `fixes ${fixes}` : null,
      c.mmsPause ? `mms ${c.mmsPause}` : null,
    ]
      .filter(Boolean)
      .join(' · ')
  }

  menuLabel(k) {
    const label = qualityText(k, this.variants)
    return k.toLowerCase() === 'auto' && k === this.quality && this.autoLevel ? `${label} (${this.autoLevel})` : label
  }

  togglePlay() {
    if (this.video.paused) this.tryPlay()
    else this.video.pause()
  }

  seekBy(delta) {
    const v = this.video
    if (this.kind === 'live') {
      if (!v.seekable.length) return
      const start = this.liveStart()
      const end = v.seekable.end(v.seekable.length - 1) - (this.prefetchAhead || 0)
      if (delta < 0 && this.liveTimeline && v.currentTime + delta < start - 0.5) {
        this.rewindLiveTo(this.liveDelay() - delta)
        this.flash(`${delta} s`)
        return
      }
      const ceiling = end - Math.max(1.5, this.behindTarget ?? this.minBehind())
      const to = Math.max(start, Math.min(ceiling, v.currentTime + delta))
      v.currentTime = to
      this.aligned = true
      if (delta < 0) this.holdingBehind = true
      else if (ceiling - to <= 3) this.holdingBehind = false
    } else {
      const d = Number.isFinite(v.duration) ? v.duration : Infinity
      v.currentTime = Math.max(0, Math.min(d - 1, v.currentTime + delta))
    }
    this.flash(delta > 0 ? `+${delta} s` : `${delta} s`)
  }

  liveDelay() {
    if (this.kind !== 'live') return 0
    let playing = null
    const pd = this.hls?.playingDate
    if (pd instanceof Date && Number.isFinite(pd.getTime())) playing = pd.getTime()
    else if (typeof this.video.getStartDate === 'function') {
      const start = this.video.getStartDate()?.getTime()
      if (Number.isFinite(start) && start > 0) playing = start + this.video.currentTime * 1000
    }
    let delay = playing ? (Date.now() - playing) / 1000 : this.hls?.latency
    if (!Number.isFinite(delay) || delay < 0) return 0
    return Math.min(delay, 90)
  }

  // Twitch dates segments on arrival but publishes them after the channel's delay
  channelDelay() {
    if (this.kind !== 'live' || !this.hls) return 0
    const lv = this.hls.levels?.[this.hls.currentLevel] ?? this.hls.levels?.[this.hls.loadLevel]
    const det = lv?.details
    const frags = det?.fragments
    if (!det?.live || !frags?.length) return 0
    const at = det.advancedDateTime || Date.now()
    let edge = 0
    for (const f of frags) {
      const end = (f.programDateTime || 0) + (f.duration || 0) * 1000
      if (f.programDateTime && end <= at + 1500 && end > edge) edge = end
    }
    if (!edge) return 0
    const age = (at - edge) / 1000
    return age >= 10 && age <= 900 ? Math.round(age / 5) * 5 : 0
  }

  // others in chat get the channel's delay too, so only our distance to the edge counts
  chatDelay() {
    if (this.kind !== 'live') return 0
    const v = this.video
    let behind = this.hls ? this.hls.latency - (this.prefetchAhead || 0) : NaN
    // hls.js only measures again when playback resumes
    if (behind > 0 && this.stalledAt) behind += liveStallWait(this) / 1000
    if (!(behind > 0) && v.seekable.length && v.currentTime > 0)
      behind = v.seekable.end(v.seekable.length - 1) - (this.prefetchAhead || 0) - v.currentTime
    if (!Number.isFinite(behind) || behind < 0) return 0
    return Math.min(behind, 60)
  }

  goLive() {
    const v = this.video
    if (this.hls?.liveSyncPosition) v.currentTime = this.hls.liveSyncPosition
    else if (v.seekable.length) v.currentTime = Math.max(0, v.seekable.end(v.seekable.length - 1) - MIN_LIVE_DELAY - 2)
    this.holdingBehind = false
    this.aligned = true
    this.driftSince = 0
    this.lastRealign = Date.now()
    if (v.paused) this.tryPlay()
  }

  minBehind() {
    return (this.prefetchAhead ? LIVE_BEHIND_COMPLETE : LIVE_BEHIND_PLAIN) + this.extraBehind()
  }

  extraBehind() {
    if (this.o.prefs?.lowLatency === false) return LIVE_RELAXED_EXTRA
    return (this.proxyName() ? LIVE_PROXY_EXTRA : 0) + (segmentProxyOn() ? LIVE_SEGMENT_PROXY_EXTRA : 0)
  }

  liveLag() {
    const sync = this.hls?.liveSyncPosition
    return Number.isFinite(sync) ? sync - this.video.currentTime : NaN
  }

  alignLive() {
    const v = this.video
    if (this.aligned || !this.hls || v.paused) return
    const now = Date.now()
    this.alignFrom ||= now
    const sync = this.hls.liveSyncPosition
    const b = v.buffered
    let range = -1
    for (let i = 0; i < b.length; i++) if (b.start(i) - 0.1 <= v.currentTime && v.currentTime < b.end(i)) range = i
    if (range >= 0 && this.liveLag() > LIVE_REALIGN && b.end(range) - 0.5 > sync) {
      console.info(`[Unblock] Direct : recalage de ${this.liveLag().toFixed(1)} s au démarrage.`)
      v.currentTime = sync
      this.aligned = true
      this.lastRealign = now
    } else if (now - this.alignFrom > LIVE_REALIGN_MS) this.aligned = true
  }

  holdLiveFloor() {
    const v = this.video
    if (this.kind !== 'live' || !this.hls || v.paused) return
    const now = Date.now()
    if (now - (this.floorCheckAt || 0) < 2000) return
    if (now - (this.floorCheckAt || 0) > 4000) this.driftSince = 0
    this.floorCheckAt = now

    const lag = this.liveLag()
    if (this.holdingBehind && lag < 3) this.holdingBehind = false
    if (this.holdingBehind || !(lag > LIVE_DRIFT)) this.driftSince = 0
    else {
      this.driftSince ||= now
      if (now - this.driftSince >= LIVE_DRIFT_MS && now - (this.lastRealign || 0) > LIVE_JUMP_GAP_MS) {
        console.info(`[Unblock] Direct : dérive de ${lag.toFixed(1)} s, retour au direct.`)
        this.goLive()
        return
      }
    }

    const total = this.liveDelay()
    const behind = this.chatDelay()
    if (!(total > 0) || !(behind > 0)) return
    // impossible unless the device clock is late, the floor would then jump back in a loop
    if (total < behind - 0.5) return
    const publish = Math.max(0, total - behind)
    const min = this.minBehind()
    const want = Math.min(8 + this.extraBehind(), Math.max(min, MIN_LIVE_DELAY + 0.5 - publish))
    if (Math.abs(want - (this.behindTarget ?? min)) > 0.4) {
      this.behindTarget = want
      this.hls.config.liveSyncDuration = (this.prefetchAhead || 0) + want
    }
    if (total < MIN_LIVE_DELAY - 0.2 && now - (this.floorSeekAt || 0) > LIVE_FLOOR_SEEK_MS) {
      this.floorSeekAt = now
      v.currentTime = Math.max(0, v.currentTime - (MIN_LIVE_DELAY + 0.5 - total))
    }
  }

  toggleMute() {
    const v = this.video
    if (v.muted || v.volume === 0) {
      v.muted = false
      if (v.volume === 0) v.volume = 0.5
    } else v.muted = true
    this.el.unmute.hidden = true
  }

  flash(text) {
    const f = this.el.flash
    f.textContent = text
    f.classList.remove('show')
    void f.offsetWidth
    f.classList.add('show')
  }

  syncPlay() {
    const paused = this.video.paused
    this.root.classList.toggle('paused', paused)
    const ic = icon(paused ? 'play' : 'pause', 22)
    this.el.play.innerHTML = ic
    this.el.play.title = t(paused ? 'play' : 'pause')
    this.el.big.innerHTML = icon(paused ? 'play' : 'pause', 30)
  }

  syncVolume() {
    const v = this.video
    const muted = v.muted || v.volume === 0
    this.el.mute.innerHTML = icon(muted ? 'mute' : 'volume', 21)
    this.el.mute.title = t(muted ? 'unmute' : 'mute')
    if (document.activeElement !== this.el.vol) this.el.vol.value = String(muted ? 0 : v.volume)
    this.el.vol.style.setProperty('--fill', `${(muted ? 0 : v.volume) * 100}%`)
    if (this.adMuted && !v.muted) {
      this.adMuted = false
      this.adKeepSound = true
    }
    if (!v.muted) this.autoMuted = false
    if (!muted) this.el.unmute.hidden = true
    this.o.prefs.volume = v.volume
    // muted by an ad or by autoplay rules isn't a choice, so it isn't saved
    this.o.prefs.muted = this.adMuted || this.autoMuted ? false : v.muted
    this.o.savePrefs()
  }

  onTime() {
    const v = this.video
    const cur = v.currentTime
    if (this.stalledAt && cur !== this.stallPos) this.stalledAt = 0
    if (this.kind === 'vod') {
      const d = v.duration
      if (!this.dragging) {
        const at = this.resumeAt()
        if (Number.isFinite(d) && d > 0) {
          this.el.time.textContent = `${formatClock(at)} / ${formatClock(d)}${this.clockSuffix(at)}`
          this.drawPosition(at / d)
        } else this.el.time.textContent = formatClock(at)
      }
    } else {
      let behind = 0
      if (this.hls?.liveSyncPosition) behind = this.hls.liveSyncPosition - cur
      else if (v.seekable.length) behind = v.seekable.end(v.seekable.length - 1) - cur - 6
      const atEdge = behind < 8
      this.el.live.classList.toggle('behind', !atEdge)
      this.el.liveText.textContent = atEdge ? t('live_now') : `${t('live_now')} −${formatClock(behind)}`
      this.el.live.title = atEdge ? '' : t('go_live')
      const lat = this.liveDelay()
      this.el.latency.textContent = lat > 0 ? `${lat.toFixed(1)} s` : ''
      const chDelay = this.channelDelay()
      const latTitle = chDelay ? `${t('go_live')} · ${t('channel_delay_note', { s: chDelay })}` : t('go_live')
      if (this.el.latency.title !== latTitle) this.el.latency.title = latTitle
      if (chDelay && !this.delayNoted) {
        this.delayNoted = true
        this.o.onChannelDelay?.(chDelay)
      }
      if (this.liveTimeline && !this.dragging) {
        const total = this.liveElapsed()
        this.drawPosition((total - lat) / total)
      }
      this.alignLive()
      this.holdLiveFloor()
      this.checkAdBreak()
    }
    if (this.kind === 'vod') {
      this.updateMutedNote(cur)
      if (this.pendingHole) this.passHole()
    }
    this.watchHealth()
    this.o.onTime?.(cur, v.duration)
  }

  withPrefetch(text) {
    const lines = text.split('\n')
    const durs = lines
      .filter((l) => l.startsWith('#EXTINF:'))
      .map((l) => parseFloat(l.slice(8)))
      .filter((d) => d > 0)
    const dur = durs.length ? durs[durs.length - 1] : 2
    let added = 0
    const out = lines.map((l) => {
      if (!l.startsWith(PREFETCH_TAG)) return l
      added++
      return `#EXTINF:${dur.toFixed(3)},live\n${l.slice(PREFETCH_TAG.length).trim()}`
    })
    const ahead = added * dur
    if (ahead !== this.prefetchAhead && this.hls) {
      this.prefetchAhead = ahead
      this.hls.config.liveSyncDuration = ahead + (this.behindTarget ?? this.minBehind())
    }
    return out.join('\n')
  }

  readAdBreaks(details) {
    for (const r of Object.values(details?.dateRanges ?? {})) {
      if (r?.class !== AD_CLASS) continue
      const start = r.startDate?.getTime()
      const end = r.endDate?.getTime()
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue
      const rt = String(r.attr?.['X-TV-TWITCH-AD-ROLL-TYPE'] ?? '').toUpperCase()
      const roll = rt === 'PREROLL' ? 'pre' : rt === 'MIDROLL' ? 'mid' : (this.adBreaks.get(r.id)?.roll ?? '')
      this.adBreaks.delete(r.id)
      this.adBreaks.set(r.id, { start, end, roll })
    }
    while (this.adBreaks.size > AD_KEEP) this.adBreaks.delete(this.adBreaks.keys().next().value)
    this.checkAdBreak()
  }

  checkAdBreak() {
    if (this.kind !== 'live') {
      this.endAdBreak()
      return
    }
    if (!this.adBreaks.size && !this.adBreak) return
    const pd = this.hls?.playingDate
    const at = pd instanceof Date ? pd.getTime() : NaN
    if (!Number.isFinite(at)) return
    const end = adBreakEnd(this.adBreaks.values(), at) || (this.adBreak ? adBreakEnd(this.adBreaks.values(), at + 1000) : 0)
    if (!end) {
      this.endAdBreak()
      return
    }
    const v = this.video
    if (!this.adBreak) {
      let seen = this.adSeen.find((s) => s.start <= end && at <= s.end + 1000)
      if (!seen) {
        seen = { start: at, end }
        this.adSeen.push(seen)
        if (this.adSeen.length > AD_KEEP) this.adSeen.shift()
        let first = null
        for (const b of this.adBreaks.values()) {
          if (b.start <= at + 1000 && at < b.end && (!first || b.start < first.start)) first = b
        }
        this.o.onAdBreak?.({ source: this.liveSource, roll: first?.roll ?? '' })
      }
      this.adBreak = { end, seen }
      console.info(`[Unblock] Direct : pause pub de la chaîne, ${Math.round((end - at) / 1000)} s.`)
      this.el.adTitle.textContent = t('ad_break_title')
      this.el.adHint.textContent = t('ad_break_site_hint')
      this.el.ad.hidden = false
      if (!this.adKeepSound && !v.muted) {
        this.adMuted = true
        v.muted = true
      }
      // outside the hls.js event that calls this
      setTimeout(() => {
        if (this.adBreak) this.o.onAdState?.(this.adBreakLeft())
      }, 0)
    }
    this.adBreak.end = end
    this.adBreak.seen.end = Math.max(this.adBreak.seen.end, end)
    const sub = t('ad_break_sub', { n: Math.max(1, Math.ceil((end - at) / 1000)) })
    if (this.el.adSub.textContent !== sub) this.el.adSub.textContent = sub
    clearTimeout(this.adTimer)
    this.adTimer = setTimeout(() => this.endAdBreak(), end - at + 5000)
  }

  endAdBreak() {
    clearTimeout(this.adTimer)
    this.adTimer = null
    if (!this.adBreak) return
    this.adBreak = null
    this.adKeepSound = false
    this.el.ad.hidden = true
    if (this.adMuted) {
      this.adMuted = false
      this.video.muted = false
    }
    this.o.onAdState?.(0)
  }

  adBreakLeft() {
    if (!this.adBreak) return 0
    const pd = this.hls?.playingDate
    const at = pd instanceof Date ? pd.getTime() : NaN
    return Number.isFinite(at) ? Math.max(1, Math.ceil((this.adBreak.end - at) / 1000)) : 1
  }

  forgetAdBreaks() {
    this.endAdBreak()
    this.adBreaks.clear()
  }

  noteAudioFormat(hls, d) {
    const tracks = d?.tracks || {}
    const fmt = audioFormatOf(tracks.audio?.initSegment || tracks.audiovideo?.initSegment)
    const cc = initSegmentCc(hls.levels, d?.frag)
    if (fmt) this.audioInit = fmt
    if (!fmt || !Number.isFinite(cc)) return
    this.audioFormats.set(cc, { cc, ...fmt })
    while (this.audioFormats.size > 8) this.audioFormats.delete(this.audioFormats.keys().next().value)
    if (this.stalledAt) this.watchFormatStall()
  }

  noteRealAudio(frag, data) {
    if (!frag || frag.sn === 'initSegment') return
    const fmt = tsAudioFormatOf(data)
    if (!fmt) return
    this.realAudio.set(segKey(frag), fmt)
    while (this.realAudio.size > 40) this.realAudio.delete(this.realAudio.keys().next().value)
  }

  compareAudio(frag) {
    const key = segKey(frag)
    const real = this.realAudio?.get(key)
    const said = this.audioInit
    if (!real || !said) return
    // mp4a only has 16 bits for the rate, 96 kHz overflows
    if ((real.rate & 0xffff) === said.rate && (!real.channels || real.channels === said.channels)) {
      this.badAudio.delete(key)
      return
    }
    this.badAudio.add(key)
    while (this.badAudio.size > 40) this.badAudio.delete(this.badAudio.values().next().value)
  }

  fixAudio(hls, frag, token) {
    const now = Date.now()
    if (now - this.audioResetAt < AUDIO_RESET_MS) return
    this.audioFixes = (this.audioFixes ?? []).filter((at) => now - at < REBUILD_WINDOW_MS)
    if (this.audioFixes.length >= AUDIO_FIX_MAX) return
    const again = now - (this.audioFixes[this.audioFixes.length - 1] ?? 0) < MEDIA_FIX_MS
    this.audioFixes.push(now)
    this.audioResetAt = now
    this.health?.add('audio')
    logError(
      'lecteur',
      `son du direct : lu comme ${audioLabel(this.audioInit)} au lieu de ${audioLabel(this.realAudio.get(segKey(frag)))}, ${again ? 'nouvelle instance' : 'lecteur remis à neuf'}`,
    )
    this.badAudio.clear()
    this.audioPlaying = null
    setTimeout(() => {
      if (this.hls !== hls || token !== this.attachToken) return
      if (again) this.attach(this.links[this.quality], 0, { keepPaused: this.pausedForReattach() })
      else recoverMedia(hls, this.video, -1)
    }, 400)
  }

  checkAudioFormat(hls, frag) {
    if (!Number.isFinite(frag?.cc)) return
    const fmt = this.audioFormats.get(frag.cc)
    if (!fmt) return
    const was = this.audioPlaying
    this.audioPlaying = fmt
    if (!was || was.cc === fmt.cc || was.key === fmt.key) return
    const now = Date.now()
    if (now - this.audioResetAt < AUDIO_RESET_MS) return
    this.audioResetAt = now
    this.health?.add('audio')
    logError('lecteur', `son du direct : ${audioLabel(was)} → ${audioLabel(fmt)}, lecteur remis à neuf`)
    setTimeout(() => {
      if (this.hls === hls) recoverMedia(hls, this.video, -1)
    }, 400)
  }

  audioFormatAhead() {
    const now = this.audioPlaying
    if (!now) return null
    for (const f of this.audioFormats.values()) if (f.cc > now.cc && f.key !== now.key) return f
    return null
  }

  watchFormatStall() {
    const ahead = this.audioFormatAhead()
    if (!ahead) return
    clearTimeout(this.formatStallTimer)
    const token = this.attachToken
    const was = this.audioPlaying
    this.formatStallTimer = setTimeout(() => {
      const v = this.video
      if (token !== this.attachToken || !this.hls || !this.stalledAt || v.paused || v.currentTime !== this.stallPos) return
      if (document.hidden || navigator.onLine === false) return
      this.health?.add('audio')
      logError('lecteur', `son du direct : image figée avant ${audioLabel(ahead)} (après ${audioLabel(was)}), relance`)
      this.rebuild(token)
    }, FORMAT_STALL_MS)
  }

  readSoundSpans(details) {
    const spans = soundSpansOf(details?.fragments)
    if (JSON.stringify(spans) === JSON.stringify(this.soundSpans)) return
    this.soundSpans = spans
    this.drawMuted()
    this.updateMutedNote(this.video.currentTime)
  }

  setMuted(list) {
    this.muted = (list ?? []).map((r) => ({ start: r.start, end: r.end }))
    this.drawMuted()
    this.updateMutedNote(this.video.currentTime)
    if (!this.mutedDurHooked) {
      this.mutedDurHooked = true
      this.video.addEventListener('durationchange', () => this.drawMuted())
    }
  }

  remainingMuted() {
    let out = this.muted ?? []
    for (const s of [...(this.unmutedSpans ?? []), ...(this.soundSpans ?? [])]) {
      out = out.flatMap((r) => {
        if (s.end <= r.start || s.start >= r.end) return [r]
        const parts = []
        if (s.start > r.start + 0.5) parts.push({ start: r.start, end: s.start })
        if (s.end < r.end - 0.5) parts.push({ start: s.end, end: r.end })
        return parts
      })
    }
    return out
  }

  mutedAt(t0) {
    return this.remainingMuted().find((r) => t0 >= r.start && t0 < r.end) ?? null
  }

  markUnmuted(frag) {
    if (!frag || !Number.isFinite(frag.start)) return
    const span = { start: frag.start, end: frag.start + (frag.duration || 0) }
    this.unmutedSpans = (this.unmutedSpans ?? []).filter((s) => {
      if (s.end < span.start - 0.1 || s.start > span.end + 0.1) return true
      span.start = Math.min(span.start, s.start)
      span.end = Math.max(span.end, s.end)
      return false
    })
    this.unmutedSpans.push(span)
    this.drawMuted()
    if (Date.now() - (this.unmutedToldAt || 0) > 60000) {
      this.unmutedToldAt = Date.now()
      this.flash(t('vod_unmuted'))
    }
  }

  drawMuted() {
    const track = this.el.progress.querySelector('.p-track')
    for (const n of track.querySelectorAll('.p-mutedseg')) n.remove()
    const d = this.video.duration
    if (!Number.isFinite(d) || d <= 0) return
    for (const r of this.remainingMuted()) {
      const seg = document.createElement('i')
      seg.className = 'p-mutedseg'
      seg.style.left = `${(r.start / d) * 100}%`
      seg.style.width = `${Math.max(0.2, ((Math.min(r.end, d) - r.start) / d) * 100)}%`
      track.appendChild(seg)
    }
  }

  updateMutedNote(cur) {
    const silent = this.kind === 'vod' && this.silentVod && !this.silentNoteClosed
    const r = !silent && this.kind === 'vod' ? this.mutedAt(cur) : null
    const mode = silent ? 'silent' : r ? 'muted' : ''
    const note = this.el.mutedNote
    if (!mode) {
      note.hidden = true
      note.dataset.mode = ''
      return
    }
    if (note.hidden || note.dataset.mode !== mode) {
      note.dataset.mode = mode
      this.el.mutedText.textContent = t(silent ? 'vod_no_sound' : 'vod_muted_here')
      note.title = silent ? t('vod_no_sound_hint') : ''
      this.el.mutedSkip.innerHTML = silent ? icon('x', 13) : `${icon('skipForward', 13)}<span></span>`
      if (!silent) $('span', this.el.mutedSkip).textContent = t('vod_muted_skip')
      this.el.mutedSkip.setAttribute('aria-label', t(silent ? 'close' : 'vod_muted_skip'))
      note.hidden = false
    }
  }

  // the CDN only lets twitch.tv read it from a page, so it goes through the relay
  async probeSilence(links, token) {
    const link = Object.values(links ?? {}).find((l) => typeof l === 'string' && silenceTargets(directUrl(l)).length)
    if (!link) return
    const base = proxyBaseOf(link) ?? vpsRelayOf(link)
    const wrap = (u) => (base ? proxyLink(base, u, true) : u)
    const verdict = await probeVodSilence({ raw: directUrl(link), wrap, fetchImpl: (u, init) => fetch(u, tokenInit(u, init)) }).catch(
      () => 'unknown',
    )
    if (token !== this.loadToken || verdict !== 'silent') return
    this.silentVod = true
    logError('lecteur', 'VOD sans son chez Twitch : piste audio vide (silence à 10, 50 et 90 %)')
    this.updateMutedNote(this.video.currentTime)
  }

  drawPosition(ratio) {
    const r = Math.max(0, Math.min(1, ratio))
    this.el.played.style.width = `${r * 100}%`
    this.el.knob.style.left = `${r * 100}%`
  }

  drawBuffer() {
    const v = this.video
    if (this.kind !== 'vod' || !v.buffered.length || !Number.isFinite(v.duration)) return
    let end = 0
    for (let i = 0; i < v.buffered.length; i++) {
      if (v.buffered.start(i) <= v.currentTime + 1) end = Math.max(end, v.buffered.end(i))
    }
    this.el.buffer.style.width = `${(end / v.duration) * 100}%`
  }

  positionFrom(e) {
    const d = this.kind === 'live' ? (this.liveTimeline ? this.liveElapsed() : NaN) : this.video.duration
    if (!Number.isFinite(d) || d <= 0) return null
    const rect = this.el.progress.getBoundingClientRect()
    const r = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
    return r * d
  }

  setLiveTimeline(timeline) {
    this.liveTimeline = this.kind === 'live' && timeline?.startedAt > 0 ? timeline : null
    this.el.progress.hidden = this.kind !== 'vod' && !this.liveTimeline
    this.root.classList.toggle('live-timeline', Boolean(this.liveTimeline))
  }

  liveElapsed() {
    return Math.max(1, (Date.now() - (this.liveTimeline?.startedAt || Date.now())) / 1000)
  }

  // with hls.js, seekable always starts at 0
  liveStart() {
    const v = this.video
    const start = v.seekable.length ? v.seekable.start(0) : 0
    // the first segment leaves the playlist at the next load
    const kept = [this.hls?.loadLevel, this.hls?.currentLevel].map((i) => {
      const frags = this.hls?.levels?.[i]?.details?.fragments
      return (frags?.[1] ?? frags?.[0])?.start ?? 0
    })
    return Math.max(start, ...kept)
  }

  liveMaxBehind() {
    const v = this.video
    const back = v.seekable.length ? Math.max(0, v.currentTime - this.liveStart()) : 0
    return this.liveDelay() + back
  }

  rewindLiveTo(behind) {
    const v = this.video
    const delay = this.liveDelay()
    if (behind <= delay + 3) {
      this.goLive()
      return
    }
    if (behind <= this.liveMaxBehind() + 0.5) {
      const floor = v.seekable.length ? this.liveStart() : 0
      v.currentTime = Math.max(floor, v.currentTime - (behind - delay))
      this.aligned = true
      this.holdingBehind = true
      return
    }
    if (this.liveTimeline?.onRewind?.(behind)) return
    if (v.seekable.length) {
      v.currentTime = this.liveStart()
      this.aligned = true
      this.holdingBehind = true
    }
  }

  setBackToLive(fn) {
    this.backToLive = this.kind === 'vod' && typeof fn === 'function' ? fn : null
    this.el.backLive.hidden = !this.backToLive
    this.el.backLive.querySelector('.p-back-live-text').textContent = t('back_to_live')
  }

  scrubTo(e) {
    const target = this.positionFrom(e)
    if (target === null) return
    if (this.kind === 'live') {
      this.drawPosition(target / this.liveElapsed())
      this.hoverTip(e)
      return
    }
    this.drawPosition(target / this.video.duration)
    this.el.time.textContent = `${formatClock(target)} / ${formatClock(this.video.duration)}${this.clockSuffix(target)}`
    this.hoverTip(e)
  }

  setChapters(list) {
    this.chapters = list ?? []
    for (const n of this.el.progress.querySelectorAll('.p-chap')) n.remove()
    this.el.chapBtn.hidden = this.chapters.length < 2
    this.el.chapLabel.textContent = ''
    this.updateChapterLabel()
    // the last chapter of a VOD still recording has no length
    const d = this.video.duration
    const total = Math.max(Number.isFinite(d) ? d : 0, ...this.chapters.map((c) => c.start + c.duration))
    if (this.chapters.length < 2 || !total) return
    if (!this.chapDurHooked) {
      this.chapDurHooked = true
      this.video.addEventListener('durationchange', () => {
        if (this.chapters?.length > 1) this.setChapters(this.chapters)
      })
    }
    for (const c of this.chapters.slice(1)) {
      if (c.start >= total - 1) continue
      const mark = document.createElement('i')
      mark.className = 'p-chap'
      mark.style.left = `${(c.start / total) * 100}%`
      this.el.progress.appendChild(mark)
    }
  }

  hoverTip(e) {
    const target = this.positionFrom(e)
    if (target === null) return
    const rect = this.el.progress.getBoundingClientRect()
    const chap = this.chapters?.length > 1 ? this.chapters.findLast((c) => c.start <= target) : null
    const behind = this.kind === 'live' ? this.liveElapsed() - target : NaN
    const time = behind < 1 ? t('live_now') : `${behind >= 1 ? `−${formatClock(behind)}` : formatClock(target)}${this.clockSuffix(target)}`
    this.el.tip.textContent = chap ? `${time} · ${chap.title}` : time
    this.el.tip.hidden = false
    const half = Math.min(this.el.tip.offsetWidth / 2, rect.width / 2)
    const x = Math.max(half, Math.min(rect.width - half, e.clientX - rect.left))
    this.el.tip.style.left = `${x}px`
    this.hoverThumb(target, e, rect)
  }

  hideTip() {
    this.el.tip.hidden = true
    this.el.thumb.hidden = true
  }

  setStoryboard(sb) {
    this.storyboard = sb ?? null
    this.storyboardWarm = false
    this.el.thumb.hidden = true
  }

  hoverThumb(target, e, rect) {
    const sb = this.storyboard
    if (!sb || this.kind === 'live') {
      this.el.thumb.hidden = true
      return
    }
    if (!this.storyboardWarm) {
      this.storyboardWarm = true
      for (const u of sb.sheets.slice(0, 2)) new Image().src = u
    }
    const coarse = matchMedia('(pointer: coarse)').matches
    const width = Math.round(Math.min(coarse ? 160 : 200, rect.width * 0.4))
    if (width < 80) {
      this.el.thumb.hidden = true
      return
    }
    const f = paintStoryboard(this.el.thumb, sb, target, width)
    const half = f.width / 2 + 2
    const x = Math.max(half, Math.min(rect.width - half, e.clientX - rect.left))
    this.el.thumb.style.left = `${x}px`
    this.el.thumb.hidden = false
  }

  showUI() {
    this.root.classList.add('ui')
    this.scheduleHide()
  }

  scheduleHide(delay = HIDE_AFTER) {
    clearTimeout(this.hideTimer)
    this.hideTimer = setTimeout(() => {
      if (this.video.paused || this.dragging || !this.el.menu.hidden) return
      // on touch screens, hover sticks to the last button touched
      if (matchMedia('(hover: hover)').matches && this.root.matches(':hover') && this.root.querySelector('.p-bottom:hover')) return
      this.root.classList.remove('ui')
    }, delay)
  }

  onSurfaceClick(e) {
    if (Date.now() < (this.holdClickUntil ?? 0)) return
    if (e.target.closest('.p-bottom, .p-menu, .p-big, .p-unmute')) return
    if (!this.el.menu.hidden) {
      this.closeMenu()
      return
    }
    const touch = !matchMedia('(pointer: fine)').matches
    if (!touch) {
      if (this.o.prefs.clickPause !== false) this.togglePlay()
      this.showUI()
      return
    }

    const now = Date.now()
    const rect = this.root.getBoundingClientRect()
    const side = e.clientX - rect.left < rect.width / 2 ? -10 : 10
    if (now - this.lastTap < 300) {
      clearTimeout(this.tapTimer)
      this.seekBy(side)
      this.lastTap = 0
      return
    }
    this.lastTap = now
    clearTimeout(this.tapTimer)
    this.tapTimer = setTimeout(() => {
      if (this.root.classList.contains('ui') && !this.video.paused) this.root.classList.remove('ui')
      else this.showUI()
    }, 260)
  }

  onKey(e) {
    if (e.target.closest('input, textarea, [contenteditable]')) return
    if (e.key === 'Escape' && !this.el.menu.hidden) {
      this.closeMenu()
      return
    }
    if (e.key === ' ' && this.kind === 'vod' && !this.video.paused) {
      e.preventDefault()
      if (!e.repeat && !this.spaceHold) {
        this.spaceHold = { timer: setTimeout(() => this.startSpaceHold(), SPACE_HOLD_MS), active: false, rate: 1 }
      }
      return
    }
    const k = e.key.toLowerCase()
    const handled = {
      ' ': () => this.togglePlay(),
      k: () => this.togglePlay(),
      f: () => this.toggleFullscreen(),
      m: () => this.toggleMute(),
      c: () => this.o.onToggleChat(),
      t: () => this.o.onTheatre?.(),
      '?': () => this.o.onHelp?.(),
      0: () => {
        if (this.kind === 'vod') this.video.currentTime = 0
      },
      arrowleft: () => this.seekBy(-10),
      arrowright: () => this.seekBy(10),
      j: () => this.seekBy(-10),
      l: () => this.seekBy(10),
      // rounded, or 1 - 10 × 0.1 never reaches 0
      arrowup: () => {
        this.video.muted = false
        this.video.volume = Math.min(1, Math.round((this.video.volume + 0.1) * 100) / 100)
      },
      arrowdown: () => {
        this.video.volume = Math.max(0, Math.round((this.video.volume - 0.1) * 100) / 100)
      },
      '<': this.kind === 'vod' ? () => this.stepSpeed(-1) : null,
      '>': this.kind === 'vod' ? () => this.stepSpeed(1) : null,
    }[k]
    if (!handled) return
    e.preventDefault()
    handled()
    this.showUI()
  }

  toggleMenu() {
    if (!this.el.menu.hidden && this.el.menu.dataset.kind !== 'chapters') return this.closeMenu()
    const keys = menuQualities(Object.keys(this.links), this.variants)
    const rate = this.video.playbackRate
    let html = `<div class="p-menu-title">${esc(t('quality'))}</div>`
    const chDelay = this.kind === 'live' ? this.channelDelay() : 0
    if (chDelay) html += `<div class="p-q-why">${icon('info', 15)}<div><p>${esc(t('channel_delay_note', { s: chDelay }))}</p></div></div>`
    const note = this.kind === 'live' ? this.qualityNote : null
    if (note) {
      const act =
        note.action === 'relay'
          ? `<button type="button" data-relay-off="1">${esc(t('hq_why_retry_direct'))}</button>`
          : note.action
            ? `<button type="button" data-settings="${esc(note.action)}">${esc(t(note.action === 'player' ? 'hq_why_open_setting' : 'hq_why_open_connect'))}</button>`
            : ''
      html += `<div class="p-q-why">${icon('info', 15)}<div><p>${esc(note.text)}</p>${act}</div></div>`
      if (note.label) html += `<button type="button" class="p-q-off" disabled><span>${esc(note.label)}</span></button>`
    }
    if (this.kind === 'live' && this.hqBack)
      html += `<button type="button" data-hq-back="1"><span>${esc(t('hq_back_item', { q: this.hqBack.q }))}</span></button>`
    html += keys
      .map(
        (k) => `<button type="button" data-q="${esc(k)}" class="${k === this.quality ? 'on' : ''}">
      <span>${esc(this.menuLabel(k))}</span>${k === this.quality ? icon('check', 16) : ''}</button>`,
      )
      .join('')
    if (this.kind === 'live' && this.o.onSource) {
      const order = liveSourceOrder(this.o.prefs)
      const current = this.liveSource ?? order[0]
      html += `<div class="p-menu-title">${esc(t('live_source'))}${this.liveSource ? ` · ${esc(sourceName(this.liveSource))}` : ''}</div>`
      if (relaysBlocked())
        html += `<div class="p-q-why">${icon('info', 15)}<div><p>${esc(t('relays_blocked_menu', { hosts: relayHosts().join(', ') }))}</p></div></div>`
      html += order
        .map(
          (id) => `<button type="button" data-src="${id}" class="${id === current ? 'on' : ''}">
        <span>${esc(sourceName(id))}</span>${id === current ? icon('check', 16) : ''}</button>`,
        )
        .join('')
    }
    if (this.kind === 'vod') {
      html += `<div class="p-menu-title">${esc(t('speed'))}</div><div class="p-speeds">`
      html += SPEEDS.map(
        (s) =>
          `<button type="button" data-s="${s}" class="${s === rate ? 'on' : ''}"${s === 1 ? ` title="${esc(t('normal'))}"` : ''}>${speedText(s)}</button>`,
      ).join('')
      html += '</div>'
    }
    if (this.kind === 'vod' && this.broadcastStart && this.video.duration > 0) {
      const at = new Date(this.broadcastStart + this.video.currentTime * 1000)
      const hhmm = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`
      html += `<div class="p-menu-title">${esc(t('vod_goto_time'))}</div>
        <div class="p-goto"><input type="time" class="text-input p-goto-time" value="${hhmm}" aria-label="${esc(t('vod_goto_time'))}"><button type="button" data-goto="1">${esc(t('vod_goto_btn'))}</button></div>`
    }
    if (canCompress) {
      const comp = Boolean(this.o.prefs.audioCompressor)
      html += `<div class="p-menu-title" title="${esc(t('audio_comp_sub'))}">${esc(t('audio_comp'))}</div><div class="p-speeds">`
      html += [false, true]
        .map(
          (on) =>
            `<button type="button" data-comp="${on ? 1 : 0}" class="${on === comp ? 'on' : ''}">${esc(t(on ? 'comp_on' : 'comp_off'))}</button>`,
        )
        .join('')
      html += '</div>'
    }
    const left = this.sleepLeft()
    html += `<div class="p-menu-title">${esc(t('sleep_timer'))}${left ? ` · ${esc(t('sleep_left', { m: left }))}` : ''}</div><div class="p-speeds">`
    html += SLEEP_CHOICES.map(
      (m) =>
        `<button type="button" data-sleep="${m}" class="${(m ? left && m === this.sleepMinutes : !left) ? 'on' : ''}">${m ? `${m} min` : esc(t('sleep_off'))}</button>`,
    ).join('')
    html += '</div>'
    html += `<button type="button" class="p-menu-report" data-settings="chat">${icon('chat', 15)}<span>${esc(t('set_chat_open'))}</span></button>`
    html += `<button type="button" class="p-menu-report" data-settings="menu">${icon('settings', 15)}<span>${esc(t('set_all'))}</span></button>`
    html += `<button type="button" class="p-menu-report" data-report="1">${icon('bug', 15)}<span>${esc(t('report_problem'))}</span></button>`
    this.el.menu.innerHTML = html
    this.el.menu.hidden = false
    this.showUI()
  }

  toggleChapters() {
    if (!this.el.menu.hidden && this.el.menu.dataset.kind === 'chapters') return this.closeMenu()
    const cur = this.currentChapter()
    let html = `<div class="p-menu-title">${esc(t('chapters'))}</div>`
    html += this.chapters
      .map(
        (c) => `<button type="button" data-c="${c.start}" class="${c === cur ? 'on' : ''}">
      <span class="p-chap-row"><b>${esc(formatClock(c.start))}</b> ${esc(c.title)}</span>${c === cur ? icon('check', 16) : ''}</button>`,
      )
      .join('')
    this.el.menu.innerHTML = html
    this.el.menu.dataset.kind = 'chapters'
    this.el.menu.hidden = false
    this.el.menu.querySelector('.on')?.scrollIntoView({ block: 'nearest' })
    this.showUI()
  }

  currentChapter() {
    const t0 = this.video.currentTime
    let cur = null
    for (const c of this.chapters ?? []) if (c.start <= t0 + 0.5) cur = c
    return cur
  }

  updateChapterLabel() {
    if (!(this.chapters?.length > 1)) return
    const cur = this.currentChapter()
    const label = cur?.title ?? ''
    if (this.el.chapLabel.textContent !== label) this.el.chapLabel.textContent = label
  }

  closeMenu() {
    this.el.menu.hidden = true
    delete this.el.menu.dataset.kind
    this.scheduleHide()
  }

  setQualityNote(note) {
    this.qualityNote = note || null
  }

  setBroadcastStart(ms) {
    this.broadcastStart = this.kind === 'vod' && Number.isFinite(ms) ? ms : null
  }

  clockSuffix(t0) {
    const start = this.kind === 'vod' ? this.broadcastStart : this.liveTimeline?.startedAt
    if (!start || !Number.isFinite(t0)) return ''
    return ` · ${new Date(start + Math.max(0, t0) * 1000).toLocaleTimeString(lang(), { hour: '2-digit', minute: '2-digit' })}`
  }

  gotoClock(hhmm) {
    const m = /^(\d{1,2}):(\d{2})/.exec(hhmm || '')
    const d = this.video.duration
    if (!m || !this.broadcastStart || !(d > 0)) return false
    const target = new Date(this.broadcastStart)
    target.setHours(Number(m[1]), Number(m[2]), 0, 0)
    let at = (target.getTime() - this.broadcastStart) / 1000
    if (at < -60) at += 86_400
    at = Math.max(0, at)
    if (at > d) {
      this.flash(t('vod_goto_out'))
      return false
    }
    this.video.currentTime = at
    return true
  }

  setSleep(minutes) {
    clearTimeout(this.sleepTimer)
    this.sleepMinutes = minutes > 0 ? minutes : 0
    this.sleepUntil = this.sleepMinutes ? Date.now() + this.sleepMinutes * 60_000 : 0
    if (!this.sleepUntil) return
    this.sleepTimer = setTimeout(() => {
      this.sleepUntil = 0
      this.sleepMinutes = 0
      this.video.pause()
      this.o.onSleep?.()
    }, this.sleepMinutes * 60_000)
  }

  sleepLeft() {
    return this.sleepUntil > Date.now() ? Math.ceil((this.sleepUntil - Date.now()) / 60_000) : 0
  }

  onMenuClick(e) {
    e.stopPropagation()
    const b = e.target.closest('button')
    if (!b) return
    if (b.dataset.report) {
      this.closeMenu()
      this.o.onReport?.()
      return
    }
    if (b.dataset.settings) {
      this.closeMenu()
      this.o.onSettings?.(b.dataset.settings)
      return
    }
    if (b.dataset.relayOff) {
      this.closeMenu()
      clearSegmentProxy()
      this.o.onReload?.()
      return
    }
    if (b.dataset.goto) {
      if (!this.gotoClock(this.el.menu.querySelector('.p-goto-time')?.value)) return
      this.closeMenu()
      return
    }
    if (b.dataset.src) {
      this.closeMenu()
      const id = b.dataset.src
      if (id !== this.liveSource || id !== liveSourceOrder(this.o.prefs)[0]) this.o.onSource?.(id)
      return
    }
    if (b.dataset.hqBack) {
      const back = this.hqBack
      this.closeMenu()
      back?.go()
      return
    }
    if (b.dataset.q) this.setQuality(b.dataset.q)
    if (b.dataset.s) this.setSpeed(Number(b.dataset.s))
    if (b.dataset.sleep !== undefined) this.setSleep(Number(b.dataset.sleep))
    if (b.dataset.comp !== undefined) this.setCompressor(b.dataset.comp === '1')
    if (b.dataset.c) {
      this.video.currentTime = Number(b.dataset.c)
      this.updateChapterLabel()
    }
    this.closeMenu()
  }

  async togglePiP() {
    const v = this.video
    try {
      if (v.webkitSupportsPresentationMode && typeof v.webkitSetPresentationMode === 'function') {
        v.webkitSetPresentationMode(v.webkitPresentationMode === 'picture-in-picture' ? 'inline' : 'picture-in-picture')
      } else if (document.pictureInPictureElement) await document.exitPictureInPicture()
      else await v.requestPictureInPicture()
    } catch {}
  }

  get isFullscreen() {
    return Boolean(document.fullscreenElement || document.webkitFullscreenElement)
  }

  async toggleFullscreen() {
    const target = this.o.fullscreenTarget
    try {
      if (this.isFullscreen) {
        await (document.exitFullscreen?.() ?? document.webkitExitFullscreen?.())
      } else if (target.requestFullscreen) {
        await target.requestFullscreen({ navigationUI: 'hide' })
        screen.orientation?.lock?.('landscape').catch(() => {})
      } else if (target.webkitRequestFullscreen) {
        target.webkitRequestFullscreen()
      } else if (isIOS && this.video.webkitEnterFullscreen) {
        // iPhone only has the video's own fullscreen, without the chat
        this.video.webkitEnterFullscreen()
      }
    } catch {}
  }

  syncFullscreen() {
    const fs = this.isFullscreen
    this.el.fs.innerHTML = icon(fs ? 'minimize' : 'maximize', 20)
    this.el.fs.title = t(fs ? 'exit_fullscreen' : 'fullscreen')
    if (!fs) screen.orientation?.unlock?.()
  }

  setChatOpen(open) {
    this.el.chat.classList.toggle('on', open)
  }
}
