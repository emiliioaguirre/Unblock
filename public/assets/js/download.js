import { RELAY_BASE, fixProxiedUrl, tokenInit, vpsRelayOf, withProxyToken, withoutRelay, withoutSofia } from './api.js'
import { lang, t } from './i18n.js'
import { menuQualities, qualityLabel } from './player.js'
import { removeVodAds } from './vodads.js'
import { formatClock, isMobile, toast } from './util.js'

const CONCURRENCY = 4
// without disk access it all stays in memory, and Safari on phones reloads the tab
const MEMORY_LIMIT = !isMobile ? 1.5e9 : (navigator.deviceMemory ?? 4) <= 2 ? 4e8 : 8e8
const MEMORY_HARD_LIMIT = MEMORY_LIMIT * 1.3
export const canStream = typeof window.showSaveFilePicker === 'function'

let job = null
let view = null
const listeners = new Set()

export const pending = () => ['running', 'stopped', 'saving'].includes(job?.state)

window.addEventListener('beforeunload', (e) => {
  if (pending()) {
    e.preventDefault()
    e.returnValue = ''
  }
})

export const getDownload = () => view
export function subscribe(fn) {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

function changed() {
  view = job && {
    name: job.name,
    state: job.state,
    error: job.error,
    partial: job.partial,
    bytes: job.bytes,
    ratio: job.total ? job.done / job.total : 0,
    received: received(job),
    length: job.to - job.from,
    restored: job.restored,
    muted: job.muted,
    skipped: job.skipped,
  }
  for (const fn of listeners) fn()
}

export async function loadPlan(url) {
  const plan = await fetchPlan(url).catch(() => null)
  const alt = plan ? null : offRelay(url)
  return alt ? fetchPlan(alt).catch(() => null) : plan
}

export const isTooBig = (bytes) => !canStream && bytes > MEMORY_LIMIT

let picking = false

export async function start({ plan, quality, start, end, restore, title, streamer }) {
  if (pending() || picking) return
  const from = Math.floor(start)
  const to = Math.ceil(end)
  const segs = plan.segments.filter((s) => s.end > from && s.start < to)
  if (!segs.length) return
  const ext = plan.map ? 'mp4' : 'ts'
  const mime = plan.map ? 'video/mp4' : 'video/mp2t'
  const nameTo = fileNamer({ title, streamer, quality }, ext, from)
  const name = nameTo(to)

  // the file picker must directly follow the click
  let writer
  picking = true
  try {
    writer = await makeWriter(name, mime, ext)
  } catch (e) {
    if (e?.name !== 'AbortError') toast(t('dl_failed_msg'), 'error')
    return
  } finally {
    picking = false
  }

  job = {
    name,
    nameTo,
    from,
    to,
    plan,
    segs,
    writer,
    total: segs.length + (plan.map ? 1 : 0),
    done: 0,
    next: 0,
    mapDone: false,
    tries: { ok: 0, fails: 0, off: !restore },
    fetchedOk: 0,
    bytes: 0,
    restored: 0,
    muted: 0,
    skipped: 0,
    skippedCount: 0,
    partial: false,
    state: 'running',
  }
  return run()
}

async function run() {
  const j = job
  const controller = new AbortController()
  Object.assign(j, { state: 'running', controller, keep: false, error: null, offRelay: false })
  changed()
  let failure = null
  try {
    if (j.plan.map && !j.mapDone) {
      await j.writer.write(await fetchPart(j.plan.map, controller.signal))
      j.mapDone = true
      j.done++
    }
    await fetchAll(j, controller.signal)
    if (j.skippedCount === j.segs.length) throw new Error('segments absents')
  } catch (e) {
    failure = e
  }
  const byUser = controller.signal.aborted
  controller.abort()
  if (!failure) return save(j)
  // the browser already dropped the file, nothing left to keep
  if (j.bytes > 0 && !failure.disk) {
    if (byUser && j.keep) return save(j)
    if (!byUser) {
      j.state = 'stopped'
      j.error = failure.tooBig ? 'too-big' : null
      toast(t('dl_stopped_toast', progressTimes(j)), 'error')
      return changed()
    }
  }
  return drop(j, byUser ? 'cancelled' : 'failed')
}

async function save(j) {
  j.partial = j.next < j.segs.length
  j.state = 'saving'
  changed()
  try {
    await j.writer.close(j.partial ? j.nameTo(j.from + received(j)) : j.name)
  } catch {
    return drop(j, 'failed')
  }
  j.state = 'done'
  toast(
    j.partial ? t('dl_done_part', progressTimes(j)) : t(j.skipped > 0 ? 'dl_done_gaps' : 'dl_done_notif', { d: formatClock(j.skipped) }),
    'success',
  )
  changed()
}

async function drop(j, state) {
  j.state = state
  try {
    await j.writer.abort()
  } catch {}
  if (state === 'failed') toast(t('dl_failed_msg'), 'error')
  changed()
}

const received = (j) => (j.next ? Math.max(0, Math.min(j.segs[j.next - 1].end, j.to) - j.from) : 0)
const progressTimes = (j) => ({ d: formatClock(received(j)), t: formatClock(j.to - j.from) })

async function fetchAll(j, signal) {
  const { segs, writer, tries } = j
  const ready = new Map()
  let next = j.next
  let failure = null

  const one = async (i) => {
    const s = segs[i]
    if (s.original && !tries.off) {
      try {
        const part = await fetchPart(s.original, signal, { retries: 0 })
        tries.ok++
        return { part, kind: 'restored' }
      } catch (e) {
        if (signal.aborted) throw e
        if (++tries.fails >= 3 && !tries.ok) tries.off = true
      }
    }
    try {
      const part = await fetchPart(s.url, signal)
      j.fetchedOk++
      return { part, kind: s.original ? 'muted' : null }
    } catch (e) {
      // the CDN also answers 403 for some missing segments
      const missing = e.status === 404 || e.status === 410 || (e.status === 403 && j.fetchedOk > 0)
      if (signal.aborted || !missing) throw e
      return { part: null, kind: 'skipped' }
    }
  }

  await new Promise((resolve, reject) => {
    let running = 0
    let writing = Promise.resolve()
    const fail = (e) => {
      const first = !failure
      if (first || e.disk) failure = e
      if (first) writing.then(() => reject(failure))
    }
    const flush = async () => {
      while (!failure && ready.has(j.next)) {
        const { part, kind } = ready.get(j.next)
        ready.delete(j.next)
        if (part) {
          await writer.write(part)
          j.bytes += part.size
        }
        if (kind) j[kind] += segs[j.next].duration
        if (kind === 'skipped') j.skippedCount++
        j.next++
        j.done++
        changed()
        if (!canStream && j.bytes > MEMORY_HARD_LIMIT) throw Object.assign(new Error('trop gros'), { tooBig: true })
      }
    }
    const pump = () => {
      if (failure) return
      if (j.next === segs.length && running === 0) return resolve()
      while (running < CONCURRENCY && next < segs.length && next - j.next < CONCURRENCY * 3) {
        const i = next++
        running++
        one(i).then(
          (got) => {
            running--
            ready.set(i, got)
            writing = writing.then(flush).then(pump, fail)
          },
          (e) => {
            running--
            fail(e)
          },
        )
      }
    }
    pump()
  })
}

// blobs, not array buffers: joining copies would double the memory and crash phones
async function fetchPart(url, signal, opts = {}) {
  if (job?.offRelay) url = offRelay(url) ?? url
  try {
    return await fetchTries(url, signal, opts)
  } catch (e) {
    const alt = signal.aborted || e.status !== undefined ? null : offRelay(url)
    if (!alt) throw e
    if (job) job.offRelay = true
    return fetchTries(alt, signal, opts)
  }
}

async function fetchTries(url, signal, { retries = 2 } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      const link = withProxyToken(url)
      const res = await fetch(link, tokenInit(link, { signal }))
      if (res.ok) return await res.blob()
      const err = new Error(`HTTP ${res.status}`)
      err.status = res.status
      throw err
    } catch (e) {
      if (signal.aborted || [403, 404, 410].includes(e.status) || attempt >= retries) throw e
      await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)))
    }
  }
}

function offRelay(url) {
  const base = RELAY_BASE && url ? vpsRelayOf(url) : null
  if (!base) return null
  const moved = (base === RELAY_BASE ? withoutRelay : withoutSofia)({ u: url }).u
  return moved !== url ? moved : null
}

async function makeWriter(name, mime, ext) {
  if (canStream) {
    const handle = await window.showSaveFilePicker({
      suggestedName: name,
      types: [{ description: 'Video', accept: { [mime]: [`.${ext}`] } }],
    })
    const w = await handle.createWritable()
    return {
      write: (part) =>
        w.write(part).catch((e) => {
          throw Object.assign(new Error(e?.message || 'écriture'), { disk: true })
        }),
      close: () => w.close(),
      abort: () => w.abort(),
    }
  }
  const parts = []
  return {
    write: async (part) => {
      parts.push(part)
    },
    close: async (finalName) => {
      const a = document.createElement('a')
      a.href = URL.createObjectURL(new Blob(parts, { type: mime }))
      a.download = finalName
      document.body.appendChild(a)
      a.click()
      a.remove()
      parts.length = 0
      setTimeout(() => URL.revokeObjectURL(a.href), 60_000)
    },
    abort: async () => {
      parts.length = 0
    },
  }
}

export function control(what) {
  if (!job) return
  if (what === 'dismiss' && !pending()) {
    job = null
    return changed()
  }
  if (job.state === 'running' && (what === 'keep' || what === 'cancel')) {
    job.keep = what === 'keep'
    return job.controller.abort()
  }
  if (job.state !== 'stopped') return
  if (what === 'resume') return run()
  if (what === 'keep') return save(job)
  if (what === 'drop') return drop(job, 'cancelled')
}

export const qualitiesOf = (links, variants) => menuQualities(Object.keys(links), variants).filter((q) => q.toLowerCase() !== 'auto')

async function fetchPlan(playlistUrl) {
  const link = withProxyToken(playlistUrl)
  const res = await fetch(link, tokenInit(link))
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const text = await res.text()
  if (!text.startsWith('#EXTM3U')) throw new Error('not a playlist')
  return parsePlan(removeVodAds(text)?.text ?? text, playlistUrl)
}

function parsePlan(text, playlistUrl) {
  const abs = (u) => fixProxiedUrl(new URL(u, playlistUrl).href, playlistUrl)
  const segments = []
  let clock = 0
  let pending = 0
  let map = null
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (line.startsWith('#EXTINF:')) {
      pending = parseFloat(line.slice(8)) || 0
      continue
    }
    if (line.startsWith('#EXT-X-MAP:')) {
      const m = /URI="([^"]+)"/.exec(line)
      if (m) map = abs(m[1])
      continue
    }
    if (!line || line.startsWith('#')) continue
    const url = abs(line)
    // N-unmuted.mp4 has the original sound, and N.mp4 is refused
    const muted = /-(un)?muted\.(ts|mp4)/.test(url) && !/-unmuted\.mp4/.test(url)
    segments.push({
      // -unmuted.ts doesn't exist on the CDN
      url: muted ? url.replace(/-(un)?muted\.(ts|mp4)/, '-muted.$2') : url,
      original: muted ? url.replace(/-(un)?muted\.(ts|mp4)/, '.$2') : null,
      start: clock,
      end: clock + pending,
      duration: pending,
    })
    clock += pending
    pending = 0
  }
  return { segments, map, duration: clock }
}

export function estimateBytes(q) {
  const s = String(q).toLowerCase()
  if (s.includes('audio')) return 160e3 / 8
  if (s.includes('source') || s === 'chunked') return 7e6 / 8
  const m = /(\d+)p(\d+)?/.exec(s)
  if (!m) return 3e6 / 8
  const h = Number(m[1])
  const base = h >= 1080 ? 6e6 : h >= 720 ? 3e6 : h >= 480 ? 1.4e6 : h >= 360 ? 0.7e6 : 0.3e6
  return (Number(m[2] || 30) >= 50 ? base * 1.35 : base) / 8
}

export function formatBytes(n) {
  const [v, unit] = n >= 1e9 ? [n / 1e9, 'gigabyte'] : [n / 1e6, 'megabyte']
  try {
    return new Intl.NumberFormat(lang(), { style: 'unit', unit, maximumFractionDigits: v < 10 ? 1 : 0 }).format(v)
  } catch {
    return `${v.toFixed(1)} ${unit === 'gigabyte' ? 'GB' : 'MB'}`
  }
}

function fileNamer(o, ext, from) {
  const clean = (s) =>
    String(s || '')
      .normalize('NFKD')
      .replace(/[^\w\- ]+/g, '')
      .trim()
      .replace(/\s+/g, '_')
      .slice(0, 60)
  const hms = (x) => formatClock(x).replace(/:/g, '-')
  const streamer = clean(o.streamer)
  const title = clean(o.title)
  const quality = clean(qualityLabel(o.quality))
  return (to) => [streamer, title, `${hms(from)}_${hms(to)}`, quality].filter(Boolean).join('_') + `.${ext}`
}
