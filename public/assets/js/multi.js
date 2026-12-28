import * as api from './api.js'
import { t } from './i18n.js'
import {
  bufferConfig,
  failedProxy,
  heightOf,
  liveRequestUrl,
  loadHls,
  mediaFixAllowed,
  noteDirectSegmentError,
  recoverMedia,
  menuQualities,
  sortQualities,
} from './player.js'
import { store } from './store.js'
import { $, esc, icon, toast, twitchTime } from './util.js'

// phones and TVs can't decode more than four
export const MULTI_MAX = globalThis.matchMedia?.('(pointer: fine)').matches ? 9 : 4
const KEY = 'tu_multi'
const MAX_RESTARTS = 3
const VOD_RE = /^\d{6,20}$/
const KICK_RE = /^kick\/[\w-]{1,60}$/
const KICK_CHECK_MS = 60_000
const cleanLogin = (raw) => (KICK_RE.test(raw) ? raw : api.cleanLogin(raw))

// load() uses these below, so they must come first
export const keyOf = (e) => (e.vod ? `v:${e.vod}` : e.login)
const text = (v) => (typeof v === 'string' ? v.slice(0, 200) : '')
const vodEntry = (id, o = {}) => ({ vod: String(id), channel: api.cleanLogin(o.channel) ?? '', name: text(o.name), title: text(o.title) })
const labelOf = (e) => (e.vod ? `VOD · ${e.name || e.vod}` : e.name || e.login)

let list = load()
const tiles = new Map()
let audible = null
let hooks = {}
const pendingAt = new Map()
const find = (key) => list.find((x) => keyOf(x) === key)

function load() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '[]')
    if (!Array.isArray(raw)) return []
    return raw
      .map((x) => {
        if (VOD_RE.test(String(x?.vod ?? ''))) return vodEntry(x.vod, x)
        const login = cleanLogin(x?.login)
        return login ? { login, name: text(x.name) || login } : null
      })
      .filter(Boolean)
      .slice(0, MULTI_MAX)
  } catch {
    return []
  }
}
function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(list))
  } catch {}
}

export const has = (login) => list.some((x) => !x.vod && x.login === login)
export const hasVod = (id) => list.some((x) => x.vod === String(id))
export const entries = () => list.slice()
export const isOpen = () => !$('#multi').hidden
const sharePath = () => `/?multi=${list.map(keyOf).join(',')}`

export function positionOf(entry) {
  const tile = tiles.get(keyOf(entry))
  const cur = tile?.video.currentTime || tile?.pos || 0
  if (cur > 0) return cur
  return pendingAt.get(keyOf(entry)) ?? hooks.resume?.(entry.vod) ?? 0
}

export function shareUrl() {
  const parts = list.map((x) => {
    if (!x.vod) return x.login
    const s = Math.floor(positionOf(x))
    return s > 0 ? `v:${x.vod}~${s}` : `v:${x.vod}`
  })
  return `${location.origin}/?multi=${parts.join(',')}`
}

function parseInput(raw) {
  const s = String(raw ?? '').trim()
  const kick = /kick\.com\/([\w-]{1,60})(?:[/?#]|$)/i.exec(s)?.[1]
  if (kick) return { login: `kick/${kick.toLowerCase()}` }
  const link = /(?:videos|\/v)\/v?(\d{6,20})/.exec(s)?.[1]
  const bare = link ? null : /^(\d{8,20})$/.exec(s)?.[1]
  const id = link ?? bare
  if (id) return { vod: id, at: twitchTime(/[?&]t=([^&#\s]+)/.exec(s)?.[1]), bare: Boolean(bare) }
  const login = api.cleanLogin(/twitch\.tv\/([A-Za-z0-9_]{1,25})(?:[/?#]|$)/i.exec(s)?.[1] ?? s)
  return login ? { login } : null
}

export function init(o) {
  hooks = o
  $('#multi-bar')?.addEventListener('click', (e) => {
    const rm = e.target.closest('[data-mb-remove]')
    if (rm) remove(rm.dataset.mbRemove)
  })
  $('#multi-add-form')?.addEventListener('submit', (e) => {
    e.preventDefault()
    const input = $('#multi-add-input')
    if (!addInput(input.value)) return
    input.value = ''
    input.blur()
  })
  const grid = $('#multi-grid')
  grid.addEventListener('click', (e) => {
    const tile = e.target.closest('.mtile')
    if (!tile) return
    const key = tile.dataset.key
    const b = e.target.closest('[data-mt]')?.dataset.mt
    if (b === 'remove') return remove(key)
    if (b === 'earlier') return moveEarlier(key)
    if (b === 'retry') return restart(key)
    if (b === 'replay') return replay(key)
    if (b === 'watch') {
      const entry = find(key)
      if (!entry) return
      const own = tiles.get(key)
      const at = entry.vod && !own?.video.ended ? own?.video.currentTime || own?.pos || pendingAt.get(key) || 0 : 0
      close({ url: false })
      return hooks.onWatch?.(entry, at > 1 ? at : null)
    }
    setAudible(key)
  })
  grid.addEventListener('dblclick', (e) => {
    const tile = e.target.closest('.mtile')
    if (!tile || e.target.closest('[data-mt]')) return
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {})
    else tile.requestFullscreen?.().catch(() => {})
  })
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || !isOpen()) return
    for (const tile of tiles.values()) {
      const v = tile.video
      if (v.paused && v.readyState > 0 && !tile.userPaused && !v.ended) v.play().catch(() => {})
    }
  })
  document.addEventListener('keydown', (e) => {
    if (!isOpen() || e.ctrlKey || e.metaKey || e.altKey) return
    if (e.target.closest?.('input, textarea, [contenteditable]')) return
    if (e.key === 'Escape' && hooks.isPage) return
    if (
      e.key === 'Escape' &&
      $('#multi-chat').querySelector('.chat-info:not([hidden]), .user-card:not([hidden]), .emote-picker:not([hidden])')
    )
      return
    if (e.key === 'Escape' && !document.fullscreenElement) return close()
    // by physical key, digits need Shift on AZERTY
    const n = Number(/^(?:Digit|Numpad)([1-9])$/.exec(e.code)?.[1])
    if (n && n <= list.length) return setAudible(keyOf(list[n - 1]))
    if (e.key === 'm' || e.key === 'M') {
      const tile = tiles.get(audible)
      if (tile) toggleSound(audible)
      return
    }
    if (!tiles.has(audible)) return
    if (e.code === 'KeyK' || (e.code === 'Space' && !e.target.closest?.('button, a'))) {
      e.preventDefault()
      return togglePlay(audible)
    }
    if (tiles.get(audible).entry.vod && (e.code === 'ArrowLeft' || e.code === 'ArrowRight')) {
      e.preventDefault()
      return seekBy(audible, e.code === 'ArrowLeft' ? -10 : 10)
    }
  })
  renderBar()
}

function push(entry) {
  if (list.length >= MULTI_MAX) {
    toast(t('multi_full', { max: MULTI_MAX }), 'error')
    return false
  }
  list.push(entry)
  save()
  renderBar()
  if (isOpen()) {
    sync()
    hooks.onUrl?.(sharePath(), true)
  }
  return true
}

export function toggle(rawLogin, name) {
  const login = cleanLogin(rawLogin)
  if (!login) return
  if (has(login)) {
    remove(login)
    return toast(t('multi_removed'))
  }
  push({ login, name: name || login })
}

export function add(login, name) {
  if (has(cleanLogin(login))) return toast(t('multi_already'))
  toggle(login, name)
}

export function toggleVod(rawId, { name, title, channel, at } = {}) {
  const id = String(rawId ?? '')
  if (!VOD_RE.test(id)) return
  if (hasVod(id)) {
    remove(`v:${id}`)
    return toast(t('multi_removed'))
  }
  const entry = vodEntry(id, { name, title, channel })
  if (at > 0) pendingAt.set(keyOf(entry), at)
  if (!push(entry)) pendingAt.delete(keyOf(entry))
}

export function addVod(id, o = {}) {
  if (hasVod(id)) return toast(t('multi_already'))
  toggleVod(id, o)
}

export function addInput(raw) {
  const what = parseInput(raw)
  if (!what) {
    toast(t('not_found'), 'error')
    return false
  }
  addParsed(what)
  return true
}

async function addParsed(what) {
  // a bare number can also be a channel name
  if (what.vod && what.bare && api.cleanLogin(what.vod)) {
    const meta = await api.getVodMeta(what.vod).catch(() => undefined)
    if (meta === null) return add(api.cleanLogin(what.vod))
  }
  if (what.vod) addVod(what.vod, { at: what.at })
  else add(what.login)
}

export function remove(key) {
  list = list.filter((x) => keyOf(x) !== key)
  pendingAt.delete(key)
  save()
  renderBar()
  if (!isOpen()) return
  if (!list.length) return close()
  sync()
  hooks.onUrl?.(sharePath(), true)
}

function moveEarlier(key) {
  const i = list.findIndex((x) => keyOf(x) === key)
  if (i <= 0) return
  list.splice(i - 1, 2, list[i], list[i - 1])
  save()
  renderBar()
  if (!isOpen()) return
  sync()
  hooks.onUrl?.(sharePath(), true)
}

export function clear() {
  list = []
  save()
  close()
  renderBar()
}

export function openWith(tokens) {
  const next = []
  for (const raw of tokens) {
    const m = /^v:(\d{6,20})(?:~(\d{1,7}))?$/i.exec(String(raw ?? '').trim())
    const login = m ? null : cleanLogin(raw)
    const entry = m ? (find(`v:${m[1]}`) ?? vodEntry(m[1])) : login ? (find(login) ?? { login, name: login }) : null
    if (!entry || next.some((x) => keyOf(x) === keyOf(entry))) continue
    if (m && Number(m[2]) > 0 && !tiles.has(keyOf(entry))) pendingAt.set(keyOf(entry), Number(m[2]))
    next.push(entry)
    if (next.length >= MULTI_MAX) break
  }
  if (!next.length) return
  list = next
  save()
  open({ url: false })
  hooks.onUrl?.(sharePath(), true)
}

function updateVod(entry, meta) {
  entry.channel = api.cleanLogin(meta.owner?.login) ?? entry.channel
  entry.name = text(meta.owner?.displayName) || entry.name
  entry.title = text(meta.title) || entry.title
  if (!list.includes(entry)) return
  save()
  renderBar()
  hooks.onList?.()
  const tile = tiles.get(keyOf(entry))
  if (!tile) return
  $('.mt-name', tile.el).textContent = entry.name || entry.vod
  $('.mt-title', tile.el).textContent = entry.title
}

export function open({ url = true } = {}) {
  if (!list.length) return
  hooks.onOpen?.()
  $('#multi').hidden = false
  document.documentElement.classList.add('multi-open')
  if (!find(audible)) audible = keyOf(list[0])
  sync()
  renderBar()
  if (url) hooks.onUrl?.(sharePath())
}

export function close({ url = true } = {}) {
  if (!isOpen()) return
  if (document.fullscreenElement && $('#multi').contains(document.fullscreenElement)) {
    document.exitFullscreen?.().catch(() => {})
  }
  for (const tile of tiles.values()) destroyTile(tile)
  tiles.clear()
  $('#multi').hidden = true
  document.documentElement.classList.remove('multi-open')
  hooks.onAudible?.(null)
  hooks.onClose?.()
  renderBar()
  if (url) hooks.onUrl?.(null)
}

function sync() {
  const grid = $('#multi-grid')
  const before = tiles.size
  for (const [key, tile] of tiles) {
    if (!find(key)) {
      destroyTile(tile)
      tiles.delete(key)
    }
  }
  // moving a tile already in place makes the video blink
  list.forEach((entry, i) => {
    if (!tiles.has(keyOf(entry))) mountTile(entry)
    const { el } = tiles.get(keyOf(entry))
    if (grid.children[i] === el) return
    // moved in place, so Kick's player goes on
    if (grid.moveBefore) grid.moveBefore(el, grid.children[i] ?? null)
    else grid.insertBefore(el, grid.children[i] ?? null)
  })
  grid.className = `multi-grid n${list.length}`
  const form = $('#multi-add-form')
  if (form) form.hidden = list.length >= MULTI_MAX
  setAudible(find(audible) ? audible : list[0] ? keyOf(list[0]) : null)
  if (tiles.size !== before) refitVodQualities()
  hooks.onList?.()
}

function refitVodQualities() {
  for (const tile of tiles.values()) {
    if (!tile.entry?.vod || !tile.vodLinks || (tile.state !== null && tile.state !== 'loading')) continue
    if (linkFor(tile, tile.vodLinks, tile.vodVariants) === tile.vodUrl) continue
    const next = ++tile.token
    stopMedia(tile)
    setState(tile, 'loading')
    attachVod(tile, tile.vodLinks, tile.vodVariants ?? {}, tile.pos > 0 ? tile.pos : (tile.startAt ?? 0), next)
  }
}

function mountTile(entry) {
  const key = keyOf(entry)
  const el = document.createElement('div')
  el.className = entry.vod ? 'mtile vod' : 'mtile'
  el.dataset.key = key
  el.innerHTML = `
    <video playsinline webkit-playsinline muted></video>
    <div class="mt-state"><span class="spinner"></span></div>
    <div class="mt-top">
      <span class="mt-photo" aria-hidden="true"></span>
      <span class="mt-who">
        <span class="mt-name">${esc(entry.vod ? entry.name || entry.vod : entry.name || entry.login)}</span>
        <span class="mt-title">${esc(entry.title ?? '')}</span>
      </span>
      ${entry.vod ? '<span class="pill vod sm">VOD</span>' : ''}
      <span class="mt-gap"></span>
      <button class="mt-sound" type="button" data-mt="sound" aria-label="${esc(t('unmute'))}"></button>
      <span class="mt-btns">
        <button class="icon-btn xs" type="button" data-mt="earlier" title="${esc(t('multi_earlier'))}">${icon('arrowLeft', 20)}</button>
        <button class="icon-btn xs" type="button" data-mt="watch" title="${esc(t('multi_open'))}">${icon('external', 20)}</button>
        <button class="icon-btn xs" type="button" data-mt="remove" title="${esc(t('multi_remove'))}">${icon('x', 20)}</button>
      </span>
    </div>`
  const tile = { key, entry, el, video: $('video', el), hls: null, timer: null, token: 0, restarts: 0 }
  tiles.set(key, tile)
  $('#multi-grid').appendChild(el)
  hooks.onTile?.(tile)
  start(tile)
}

function restart(key) {
  const tile = tiles.get(key)
  if (!tile) return
  tile.restarts = 0
  start(tile)
}

function start(tile) {
  return tile.entry.vod ? startVod(tile) : startLive(tile)
}

// nothing in Kick's player tells that the live ended
function watchKick(tile, token) {
  let misses = 0
  tile.timer = setInterval(async () => {
    if (document.hidden || tile.video.paused) return
    const now = await hooks.getKick(tile.entry.login).catch(() => null)
    if (tile.token !== token || !now) return
    misses = Object.keys(now.links).length ? 0 : misses + 1
    if (misses > 1) startLive(tile)
  }, KICK_CHECK_MS)
}

async function startLive(tile, { avoid = null, known = null } = {}) {
  const token = ++tile.token
  stopMedia(tile)
  setState(tile, 'loading')
  const isKick = KICK_RE.test(tile.entry.login)
  const res =
    known ??
    (await (isKick ? hooks.getKick(tile.entry.login) : api.openLive(tile.entry.login, { avoid })).catch((e) => ({
      error: e?.status === 404 || e?.status === 400 ? 'missing' : e?.status ? 'failed' : 'network',
    })))
  if (tile.token !== token) return
  const links = res?.links
  if (!links || res.error || !Object.keys(links).length) {
    return setState(tile, res?.error === 'network' ? t('err_network') : res?.error === 'failed' ? t('err_live') : t('multi_offline'), true)
  }
  const url = linkFor(tile, links, res.variants)
  tile.live = res
  tile.liveUrl = url
  tile.source = res.source
  const via = api.proxyBaseOf(url) ?? api.vpsRelayOf(url)
  tile.viaWorker = Boolean(api.RELAY_BASE) && via !== null && via !== api.RELAY_BASE && !api.isRelaySource(res.source)
  const v = tile.video
  v.onplaying = () => {
    if (tile.token !== token) return
    tile.restarts = 0
    setState(tile, null)
  }
  v.onwaiting = () => {
    if (tile.token === token) setState(tile, 'loading')
  }
  if (isKick) {
    v.oncanplay = () => {
      if (tile.token === token) setState(tile, null)
    }
    watchKick(tile, token)
    return play(tile)
  }

  const Hls = await loadHls()
  if (tile.token !== token) return
  if (Hls?.isSupported()) {
    const hls = new Hls({
      xhrSetup: (xhr, reqUrl) => {
        const fixed = liveRequestUrl(reqUrl, url)
        if (fixed !== reqUrl) xhr.open('GET', fixed, true)
      },
      capLevelToPlayerSize: true,
      liveSyncDuration: 4,
      // must stay above liveSyncDuration, or hls.js refuses the config
      liveMaxLatencyDuration: 14,
      ...bufferConfig('live', { tile: true }),
    })
    tile.hls = hls
    tile.directFails = 0
    hls.loadSource(url)
    hls.attachMedia(v)
    hls.on(Hls.Events.MANIFEST_PARSED, () => play(tile))
    hls.on(Hls.Events.FRAG_LOADED, () => {
      tile.directFails = 0
    })
    hls.on(Hls.Events.ERROR, (_e, data) => {
      if (tile.token !== token) return
      if (noteDirectSegmentError(Hls, data, tile) && data.fatal) return hls.startLoad()
      if (!data.fatal) return
      if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaFixAllowed(tile)) return recoverMedia(hls, v)
      const network = data.type === Hls.ErrorTypes.NETWORK_ERROR
      retryLive(tile, token, network && navigator.onLine !== false ? failedProxy(data) : null, network)
    })
  } else if (v.canPlayType('application/vnd.apple.mpegurl')) {
    v.onerror = () =>
      retryLive(tile, token, v.error?.code === 2 && navigator.onLine !== false ? (api.proxyBaseOf(url) ?? api.vpsRelayOf(url)) : null, true)
    v.src = url
    v.addEventListener('loadedmetadata', () => play(tile), { once: true })
    v.load()
  } else {
    setState(tile, t('err_live'), true)
  }
}

window.addEventListener('tu-relay-back', () => {
  for (const tile of tiles.values()) {
    if (tile.viaWorker) {
      startLive(tile)
      continue
    }
    if (!tile.entry?.vod || !tile.vodLinks || tile.userPaused) continue
    const links = api.backToRelay(tile.vodLinks)
    if (JSON.stringify(links) === JSON.stringify(tile.vodLinks)) continue
    const next = ++tile.token
    stopMedia(tile)
    setState(tile, 'loading')
    attachVod(tile, links, tile.vodVariants ?? {}, tile.pos > 0 ? tile.pos : (tile.startAt ?? 0), next)
  }
})

function retryLive(tile, token, down, network) {
  if (tile.token !== token) return
  if (down && (down === api.RELAY_BASE || (down === api.SOFIA_BASE && !api.isRelaySource(tile.source))) && api.markWorkerDown(down)) {
    console.info(`[Unblock] ${down === api.RELAY_BASE ? 'Relais vidéo' : 'Relais de Sofia'} injoignable (multi-live) : la tuile repart.`)
    return startLive(tile)
  }
  if (++tile.restarts > MAX_RESTARTS) return setState(tile, t(network ? 'err_network' : 'err_live'), true)
  setState(tile, 'loading')
  tile.timer = setTimeout(() => startLive(tile, { avoid: down }), 4000)
}

async function startVod(tile) {
  const token = ++tile.token
  tile.viaWorker = false
  stopMedia(tile)
  setState(tile, 'loading')
  const id = tile.entry.vod
  const [res, meta] = await Promise.all([
    api.getVodLinks(id).catch((e) => ({ error: e?.status ? 'missing' : 'network' })),
    tile.meta ?? api.getVodMeta(id).catch(() => null),
  ])
  if (tile.token !== token) return
  if (meta) tile.meta = meta
  const ok = Boolean(res?.links && !res.error && Object.keys(res.links).length)
  if (!tile.counted) {
    tile.counted = true
    hooks.onVodCount?.(ok)
  }
  if (!ok) return setState(tile, res?.error === 'network' ? t('err_network') : t('err_vod'), true)
  if (meta) updateVod(tile.entry, meta)
  if (!tile.started) {
    tile.started = true
    hooks.onVodStart?.(tile.entry, meta)
  }
  let at = tile.pos
  if (!(at > 0)) {
    at = pendingAt.get(tile.key) ?? hooks.resume?.(id) ?? 0
    pendingAt.delete(tile.key)
    const length = meta?.lengthSeconds ?? 0
    if (length && at > length - 30) at = 0
    if (at < 10) at = 0
  }
  attachVod(tile, res.links, res.variants ?? {}, at, token)
}

async function attachVod(tile, links, variants, at, token) {
  tile.vodLinks = links
  tile.vodVariants = variants
  tile.startAt = at
  const url = linkFor(tile, links, variants)
  tile.vodUrl = url
  const v = tile.video
  tile.ready = false
  v.onplaying = () => {
    if (tile.token !== token) return
    tile.restarts = 0
    tile.ready = true
    setState(tile, null)
  }
  v.onwaiting = () => {
    if (tile.token === token) setState(tile, 'loading')
  }
  v.ontimeupdate = () => {
    if (tile.token !== token) return
    if (v.currentTime > 0) tile.pos = v.currentTime
    report(tile)
  }
  v.onended = () => {
    if (tile.token !== token) return
    tile.userPaused = true
    report(tile, true)
    setState(tile, 'ended')
  }

  const Hls = await loadHls()
  if (tile.token !== token) return
  if (Hls?.isSupported()) {
    // a VOD still recording has no declared end, live options would pull it to the edge
    const hls = new Hls({
      xhrSetup: (xhr, reqUrl) => {
        const fixed = liveRequestUrl(reqUrl, url)
        if (fixed !== reqUrl) xhr.open('GET', fixed, true)
      },
      startPosition: at > 1 ? at : 0,
      ...bufferConfig('vod', { tile: true }),
    })
    tile.hls = hls
    hls.loadSource(url)
    hls.attachMedia(v)
    hls.on(Hls.Events.MANIFEST_PARSED, () => play(tile))
    hls.on(Hls.Events.ERROR, (_e, data) => {
      if (!data.fatal || tile.token !== token) return
      if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaFixAllowed(tile)) return recoverMedia(hls, v, tile.pos > 0 ? tile.pos : at)
      const from = tile.pos > 0 ? tile.pos : at
      const down = data.type === Hls.ErrorTypes.NETWORK_ERROR && api.RELAY_BASE && navigator.onLine !== false ? failedProxy(data) : null
      if (down && (down === api.RELAY_BASE || down === api.SOFIA_BASE) && api.markWorkerDown(down)) {
        console.info(
          `[Unblock] ${down === api.RELAY_BASE ? 'Relais vidéo' : 'Relais de Sofia'} injoignable (multi-live) : la tuile passe par son secours.`,
        )
        const next = ++tile.token
        stopMedia(tile)
        setState(tile, 'loading')
        return attachVod(tile, down === api.RELAY_BASE ? api.withoutRelay(links) : api.withoutSofia(links), variants, from, next)
      }
      if (++tile.restarts > MAX_RESTARTS) return setState(tile, t('err_vod'), true)
      setState(tile, 'loading')
      tile.timer = setTimeout(() => start(tile), 4000)
    })
  } else if (v.canPlayType('application/vnd.apple.mpegurl')) {
    v.onerror = () => {
      if (tile.token !== token) return
      const from = tile.pos > 0 ? tile.pos : at
      const down =
        v.error?.code === 2 && api.RELAY_BASE && navigator.onLine !== false ? (api.proxyBaseOf(url) ?? api.vpsRelayOf(url)) : null
      if (down && (down === api.RELAY_BASE || down === api.SOFIA_BASE) && api.markWorkerDown(down)) {
        console.info(
          `[Unblock] ${down === api.RELAY_BASE ? 'Relais vidéo' : 'Relais de Sofia'} injoignable (multi-live) : la tuile passe par son secours.`,
        )
        const next = ++tile.token
        stopMedia(tile)
        setState(tile, 'loading')
        return attachVod(tile, down === api.RELAY_BASE ? api.withoutRelay(links) : api.withoutSofia(links), variants, from, next)
      }
      if (++tile.restarts > MAX_RESTARTS) return setState(tile, t('err_vod'), true)
      setState(tile, 'loading')
      tile.timer = setTimeout(() => start(tile), 4000)
    }
    v.src = url
    v.addEventListener(
      'loadedmetadata',
      () => {
        if (tile.token !== token) return
        if (at > 1) {
          try {
            v.currentTime = at
          } catch {}
        }
        play(tile)
      },
      { once: true },
    )
    v.load()
  } else {
    setState(tile, t('err_vod'), true)
  }
}

const linkFor = (tile, links, variants = {}) =>
  links[tile.quality] ?? (tile.entry.vod ? pickByCount(links, variants) : pickLink(links, variants))

function pickLink(links, variants) {
  const auto = Object.keys(links).find((k) => k.toLowerCase() === 'auto')
  return auto ? links[auto] : pickByCount(links, variants)
}

// never Auto: for a rebuilt VOD it is the source itself, around 9 Mbit/s
function pickByCount(links, variants = {}) {
  const keys = Object.keys(links)
  let want = list.length <= 1 ? 1080 : list.length === 2 ? 720 : list.length <= 4 ? 480 : 360
  const pref = String(store.prefs.qualityPref ?? '')
  if (/^\d+$/.test(pref)) want = Math.min(want, Number(pref))
  else if (pref === 'audio') want = 0
  const video = sortQualities(keys, variants).filter((k) => !/audio|^auto$/i.test(k))
  const h = (k) => heightOf(k, variants, keys)
  const fit = video.find((k) => h(k) > 0 && h(k) <= want)
  return links[fit ?? video[video.length - 1] ?? keys[0]]
}

async function play(tile) {
  const v = tile.video
  const token = tile.token
  v.muted = audible !== tile.key
  // playing never fires here, so the spinner goes once the metadata is in
  if (tile.userPaused) {
    const shown = () => {
      if (tile.token !== token) return
      if (v.currentTime > 0) tile.ready = true
      setState(tile, null)
    }
    if (v.readyState >= 1) shown()
    else v.addEventListener('loadedmetadata', shown, { once: true })
    v.addEventListener('canplay', shown, { once: true })
    return
  }
  try {
    await v.play()
  } catch (err) {
    if (tile.token !== token) return
    // an interrupted play doesn't mean the browser refused the sound
    if (err?.name === 'AbortError') {
      if (!document.hidden) {
        v.addEventListener(
          'canplay',
          () => {
            if (!tile.userPaused && tile.token === token) v.play().catch(() => {})
          },
          { once: true },
        )
      }
      return
    }
    if (v.muted || err?.name !== 'NotAllowedError') return
    v.muted = true
    refreshSound()
    toast(t('multi_sound'))
    try {
      await v.play()
    } catch {}
  }
}

export function setAudible(key) {
  const changed = audible !== key
  audible = key
  for (const [k, tile] of tiles) {
    const v = tile.video
    v.muted = k !== key
    if (k === key && v.paused && tile.hls && !tile.userPaused && !v.ended) v.play().catch(() => {})
  }
  refreshSound()
  if (changed || !$('#multi').classList.contains('chat-ready')) hooks.onAudible?.(find(key) ?? null)
}

export function toggleSound(key) {
  if (audible !== key) return setAudible(key)
  const v = tiles.get(key).video
  v.muted = !v.muted
  refreshSound()
}

function refreshSound() {
  for (const [k, tile] of tiles) {
    const on = k === audible && !tile.video.muted
    tile.el.classList.toggle('audible', k === audible)
    const sound = $('.mt-sound', tile.el)
    sound.innerHTML = icon(on ? 'volume' : 'mute', 15)
    sound.setAttribute('aria-pressed', on)
  }
}

export function togglePlay(key) {
  const tile = tiles.get(key)
  if (!tile) return
  const v = tile.video
  if (v.ended) return tile.entry.vod ? replay(key) : restart(key)
  if (v.paused) {
    tile.userPaused = false
    const edge = tile.entry.vod ? 0 : tile.hls?.liveSyncPosition
    if (edge > v.currentTime) v.currentTime = edge
    v.play().catch((err) => {
      if (v.muted || err?.name !== 'NotAllowedError') return
      v.muted = true
      refreshSound()
      v.play().catch(() => {})
    })
  } else {
    tile.userPaused = true
    v.pause()
    if (tile.entry.vod) report(tile, true)
  }
}

function replay(key) {
  const tile = tiles.get(key)
  if (!tile) return
  tile.userPaused = false
  setState(tile, null)
  try {
    tile.video.currentTime = 0
  } catch {}
  tile.video.play().catch(() => {})
}

export function seekBy(key, delta) {
  const tile = tiles.get(key)
  if (tile) seekTo(key, (tile.video.currentTime || 0) + delta)
}

export function seekTo(key, time) {
  const tile = tiles.get(key)
  if (!tile?.entry.vod) return
  const d = durationOf(tile)
  const to = Math.max(0, d > 1 ? Math.min(time, d - 1) : time)
  if (tile.state === 'ended') setState(tile, null)
  try {
    tile.video.currentTime = to
  } catch {}
}

export function durationOf(tile) {
  const v = tile.video
  if (Number.isFinite(v.duration) && v.duration > 0) return v.duration
  const s = v.seekable
  if (s?.length) return s.end(s.length - 1)
  return tile.meta?.lengthSeconds || 0
}

export function qualitiesOf(key) {
  const tile = tiles.get(key)
  const links = (tile?.entry.vod ? tile.vodLinks : tile?.live?.links) ?? {}
  const url = tile?.entry.vod ? tile.vodUrl : tile?.liveUrl
  const variants = tile?.entry.vod ? tile.vodVariants : tile?.live?.variants
  const keys = menuQualities(Object.keys(links), variants)
  return { keys, variants, current: keys.find((k) => links[k] === url) ?? '' }
}

export function setQuality(key, quality) {
  const tile = tiles.get(key)
  if (!tile || quality === qualitiesOf(key).current) return
  tile.quality = quality
  if (!tile.entry.vod) return startLive(tile, { known: tile.live })
  const token = ++tile.token
  stopMedia(tile)
  setState(tile, 'loading')
  attachVod(tile, tile.vodLinks, tile.vodVariants ?? {}, tile.pos > 0 ? tile.pos : (tile.startAt ?? 0), token)
}

function report(tile, final = false) {
  const t0 = final ? tile.pos || tile.video.currentTime : tile.video.currentTime
  hooks.onVodTime?.(tile.entry, t0 || 0, durationOf(tile), { final, save: Boolean(tile.ready) })
}

function setState(tile, what, retry = false) {
  const box = $('.mt-state', tile.el)
  tile.state = what
  box.hidden = what === null
  if (what === 'loading') box.innerHTML = '<span class="spinner"></span>'
  else if (what === 'ended') {
    box.innerHTML = `<p>${esc(t('multi_vod_ended'))}</p><button class="btn ghost sm" type="button" data-mt="replay">${icon('refresh', 15)}<span>${esc(t('multi_replay'))}</span></button>`
  } else if (what) {
    box.innerHTML = `<p>${esc(what)}</p>${retry ? `<button class="btn ghost sm" type="button" data-mt="retry">${icon('refresh', 15)}<span>${esc(t('refresh'))}</span></button>` : ''}`
  }
  hooks.onState?.(tile)
}

function stopMedia(tile) {
  clearTimeout(tile.timer)
  tile.hls?.destroy()
  tile.hls = null
  const v = tile.video
  v.onplaying = v.onwaiting = v.oncanplay = v.onplay = v.onpause = v.ontimeupdate = v.onended = v.onerror = null
  v.pause()
  v.removeAttribute('src')
  v.load()
}

function destroyTile(tile) {
  if (tile.entry.vod && tile.ready) report(tile, true)
  tile.token++
  stopMedia(tile)
  tile.el.remove()
}

export function renderBar() {
  hooks.onChange?.()
  const bar = $('#multi-bar')
  if (!bar) return
  bar.hidden = !list.length || isOpen()
  $('#multi-bar-list').innerHTML = list
    .map(
      (x) => `
    <span class="mb-chip"${x.title ? ` title="${esc(x.title)}"` : ''}>${esc(labelOf(x))}<button type="button" data-mb-remove="${esc(keyOf(x))}" title="${esc(t('multi_remove'))}">${icon('x', 12)}</button></span>`,
    )
    .join('')
  $('#multi-count').textContent = `${list.length}/${MULTI_MAX}`
  for (const b of document.querySelectorAll('[data-multi-add], [data-multi-vod]')) markButton(b)
}

export function markButton(b) {
  const on = b.dataset.multiVod ? hasVod(b.dataset.multiVod) : has(b.dataset.multiAdd)
  b.classList.toggle('on', on)
  b.title = t(on ? 'multi_remove' : 'multi_add')
  if (b.classList.contains('madd')) b.innerHTML = icon(on ? 'check' : 'plus', 16)
}
