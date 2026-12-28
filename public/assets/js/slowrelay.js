// playback stalls above 1, and Auto picks qualities that load just under it
export const SLOW_RATIO = 1
export const SLOW_STREAK = 2
export const MIN_SEGMENT_S = 1

export const isSlowSegment = (loadMs, durationS, ratio = SLOW_RATIO) => loadMs > durationS * 1000 * ratio

export function fragTiming(frag) {
  const loading = frag?.stats?.loading
  const loadMs = (Number(loading?.end) || 0) - (Number(loading?.start) || 0)
  const durationS = Number(frag?.duration) || 0
  if (!(loadMs > 0) || !(durationS > 0)) return null
  return { loadMs, durationS, bytes: Number(frag.stats.loaded || frag.stats.total) || 0 }
}

export function slowMeasure(run) {
  const loadMs = run.reduce((n, r) => n + r.loadMs, 0)
  const durationS = run.reduce((n, r) => n + r.durationS, 0)
  const bytes = run.reduce((n, r) => n + (r.bytes || 0), 0)
  return {
    segments: run.length,
    loadMs,
    durationS,
    bytes,
    mbps: bytes > 0 && loadMs > 0 ? (bytes * 8) / (loadMs / 1000) / 1e6 : 0,
    ratio: loadMs / (durationS * 1000),
    each: run.map((r) => r.loadMs / (r.durationS * 1000)),
  }
}

// no address in the log, segments can carry a token
export function slowRelayLine(m, then) {
  const n = m.segments
  const size = m.bytes > 0 ? `${(m.bytes / 1e6).toFixed(1)} Mo en ` : ''
  const rate = m.mbps > 0 ? `${m.mbps.toFixed(1)} Mb/s, ` : ''
  return (
    `relais lent (VOD) : ${n} segment${n > 1 ? 's' : ''} de suite plus lent${n > 1 ? 's' : ''} que leur durée, ` +
    `${size}${(m.loadMs / 1000).toFixed(1)} s pour ${m.durationS.toFixed(1)} s de vidéo (${rate}×${m.each.map((r) => r.toFixed(1)).join(' ×')})` +
    (then ? ` ; ${then}` : '')
  )
}

export class SlowRelayWatch {
  constructor({ ratio = SLOW_RATIO, streak = SLOW_STREAK, minSegment = MIN_SEGMENT_S } = {}) {
    this.ratio = ratio
    this.streak = streak
    this.minSegment = minSegment
    this.run = []
  }

  note({ vod = false, relay = false, loadMs = 0, durationS = 0, bytes = 0 } = {}) {
    if (!vod || !relay) {
      this.run = []
      return null
    }
    if (!(durationS >= this.minSegment) || !(loadMs > 0)) return null
    if (!isSlowSegment(loadMs, durationS, this.ratio)) {
      this.run = []
      return null
    }
    this.run.push({ loadMs, durationS, bytes })
    if (this.run.length < this.streak) return null
    const m = slowMeasure(this.run)
    this.run = []
    return m
  }
}
