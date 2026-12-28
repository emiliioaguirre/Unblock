const KEY = 'tu_errlog'
const MAX = 50

function read() {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) || '[]')
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}

export function logError(where, msg) {
  const text = String(msg?.message || msg || '')
    .trim()
    .slice(0, 300)
  if (!text) return
  console.warn(`[${where}]`, text)
  try {
    const list = read()
    const now = Date.now()
    const i = list.slice(0, 5).findIndex((e) => e.w === where && e.m === text && now - e.at < 30_000)
    if (i >= 0) {
      const [same] = list.splice(i, 1)
      same.n = (same.n || 1) + 1
      same.at = now
      list.unshift(same)
    } else {
      list.unshift({ at: now, w: String(where).slice(0, 40), m: text })
    }
    localStorage.setItem(KEY, JSON.stringify(list.slice(0, MAX)))
  } catch {}
}

export const errorCount = () => read().length

export const errorEntries = () => read()

export function clearErrors() {
  try {
    localStorage.removeItem(KEY)
  } catch {}
}

export function errorLines(limit = MAX) {
  const pad = (n) => String(n).padStart(2, '0')
  return read()
    .slice(0, limit)
    .map((e) => {
      const d = new Date(e.at)
      const when = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
      return `${when} · ${e.w} · ${e.m}${e.n > 1 ? ` ×${e.n}` : ''}`
    })
}

export function captureGlobalErrors() {
  addEventListener('error', (e) => {
    if (e.target && e.target !== window) return
    const file = String(e.filename || '')
      .split('/')
      .pop()
    logError('js', `${e.message}${file ? ` (${file}:${e.lineno || 0})` : ''}`)
  })
  addEventListener('unhandledrejection', (e) => {
    if (e.reason?.name === 'AbortError') return
    logError('promise', e.reason)
  })
}
