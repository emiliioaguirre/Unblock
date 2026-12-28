import { h, table } from './charts.js'

export const MIN = 60_000,
  HOUR = 60 * MIN,
  DAY = 24 * HOUR

export const C = {
  web: '#338ced',
  ios: '#e76624',
  tv: '#00a888',
  android: '#d28e05',
  other: '#6f6f79',
  paris: '#9887ef',
  moldova: '#e24d8b',
  ad: '#eb6263',
  one: '#338ced',
  warn: '#fbb315',
}
export const RAMP = ['#0e3d7e', '#1757ac', '#2370cd', '#338ced', '#6aabf1', '#9dc8f7', '#cce3fd']
export const RAMP_AD = ['#4a1d1e', '#72292b', '#a33c3e', '#d45052', '#eb6263', '#f39a9a', '#fbcfcf']
export const RELAYS = { paris: 'Paris', moldova: 'Moldavie' }
export const DEVICES = [
  ['web', 'Site'],
  ['ios', 'iPhone et iPad'],
  ['tv', 'TV (Apple, LG)'],
  ['android', 'Android'],
  ['other', 'Autre lecteur'],
]
// above this many openings per hour, Twitch starts to put ads on the relay
export const LIMIT = 280

const nf = new Intl.NumberFormat('fr-FR'),
  nf1 = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 })
export const num = (v) => nf.format(Math.round(v))
export const dec1 = (v) => nf1.format(v)
export const dec = (v) => (Math.abs(v) < 10 ? dec1(v) : num(v))
export const pc = (v) => `${dec1(v)} %`
export const ms = (v) => `${num(v)} ms`
export const mbit = (kb) => (kb * 8) / 60 / 1000
export const hourKey = (t) => new Date(t).toISOString().slice(0, 13)
export const hourAt = (k) => Date.parse(`${k}:00:00Z`)
export const midnight = (t) => {
  const d = new Date(t)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}
export const add = (list) => list.reduce((t, v) => t + (v || 0), 0)
export const ymd = (t) => {
  const d = new Date(t)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export const st = { span: 6, day: null, relay: 'all', view: null, kind: 'all', heat: 'p', heatDays: 14, minute: 'v', feed: 'all' }
const KEPT = ['span', 'relay', 'kind', 'heat', 'heatDays', 'minute']
try {
  const saved = JSON.parse(localStorage.getItem('tu_dashboard') || '{}')
  for (const k of KEPT) if (typeof saved[k] === typeof st[k]) st[k] = saved[k]
} catch {}
export const keep = () => {
  try {
    localStorage.setItem('tu_dashboard', JSON.stringify(Object.fromEntries(KEPT.map((k) => [k, st[k]]))))
  } catch {}
}

export const data = { stats: null, hourly: [], active: [], events: [], relays: {}, ok: null, at: 0, token: null }

export const ui = { render() {}, goTo() {} }

export const redraw = []
const openTables = new Set()
export function card({ id, size = 'c6', title, sub, legend, line, tools, draw, rows }) {
  const plot = h('div', { class: 'plot' })
  const btn = rows && h('button', { class: 'tb', type: 'button' }, 'Tableau')
  const el = h(
    'section',
    { class: `card ${size}` },
    h('header', {}, h('div', {}, h('h3', {}, title), sub && h('p', { class: 'sub' }, sub)), btn),
    tools && h('div', { class: 'tools' }, tools),
    legend &&
      h(
        'div',
        { class: `legend${line ? ' ln' : ''}` },
        legend.map(([name, color]) => h('span', {}, h('i', { style: { background: color } }), name)),
      ),
    plot,
  )
  const show = () => {
    const asTable = openTables.has(id)
    if (btn) {
      btn.textContent = asTable ? 'Graphique' : 'Tableau'
      btn.setAttribute('aria-pressed', asTable)
    }
    if (!asTable || !rows) return draw(plot)
    const d = rows()
    plot.replaceChildren(table(d.head, d.rows))
  }
  btn?.addEventListener('click', () => {
    openTables[openTables.has(id) ? 'delete' : 'add'](id)
    show()
  })
  redraw.push(show)
  return el
}
export const none = (text) => (el) => el.replaceChildren(h('p', { class: 'none' }, text))
export const seg = (label, list, cur, pick) =>
  h(
    'div',
    { class: 'seg', role: 'group', 'aria-label': label },
    list.map(([v, name]) => h('button', { type: 'button', 'aria-pressed': String(v === cur), onclick: () => pick(v) }, name)),
  )
