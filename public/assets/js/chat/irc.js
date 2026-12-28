export function parseIRC(raw) {
  let rest = raw
  const tags = {}
  let prefix = null

  if (rest.startsWith('@')) {
    const space = rest.indexOf(' ')
    if (space < 0) return null
    for (const pair of rest.slice(1, space).split(';')) {
      const eq = pair.indexOf('=')
      if (eq < 0) tags[pair] = ''
      else tags[pair.slice(0, eq)] = pair.slice(eq + 1)
    }
    rest = rest.slice(space + 1).trim()
  }

  if (rest.startsWith(':')) {
    const parts = rest.slice(1).split(' ')
    prefix = parts[0] ?? null
    rest = parts.slice(1).join(' ').trim()
  }

  const components = rest.split(' ')
  const command = components.shift()
  if (!command) return null

  const params = []
  for (let i = 0; i < components.length; i++) {
    const c = components[i]
    if (c.startsWith(':')) {
      params.push(components.slice(i).join(' ').slice(1))
      break
    }
    params.push(c)
  }

  return { raw, tags, command, params, prefix }
}

export function prefixNick(msg) {
  if (!msg.prefix) return null
  const nick = msg.prefix.split('!')[0] ?? msg.prefix
  return nick.includes('@') ? null : nick.toLowerCase()
}

export function ircText(msg) {
  return msg.params.length > 1 ? (msg.params[1] ?? null) : null
}

// decoded in one pass: in series, an escaped backslash before an s would become a space
const TAG_ESCAPES = { s: ' ', ':': ';', r: '\r', n: '\n', '\\': '\\' }
export function unescapeTag(value) {
  return String(value).replace(/\\([\s\S]?)/g, (_, c) => TAG_ESCAPES[c] ?? c)
}

// Twitch counts positions in code points, not utf-16 units
export function parseEmoteRanges(raw, text) {
  if (!raw) return []
  const at = []
  let pos = 0
  for (const ch of text) {
    at.push(pos)
    pos += ch.length
  }
  at.push(pos)
  const count = at.length - 1
  const out = []
  for (const part of raw.split('/')) {
    const [id, ranges] = part.split(':')
    if (!id || !ranges) continue
    for (const r of ranges.split(',')) {
      const [a, b] = r.split('-')
      const start = Number(a)
      const end = Number(b)
      if (!Number.isInteger(start) || !Number.isInteger(end)) continue
      if (start < 0 || start > end || end >= count) continue
      out.push({ id, start: at[start], end: at[end + 1] })
    }
  }
  return out.sort((x, y) => x.start - y.start)
}

export function parseGifRanges(raw, text) {
  const value = unescapeTag(raw || '')
  if (!value) return []
  const at = []
  let pos = 0
  for (const ch of text) {
    at.push(pos)
    pos += ch.length
  }
  at.push(pos)
  const count = at.length - 1
  const out = []
  for (const m of value.matchAll(/(\d+)-(\d+)\|[^|]*\|(https:\/\/[^,]+?)(?=,\d+-\d+\||$)/g)) {
    const start = Number(m[1])
    const end = Number(m[2])
    if (start > end || end >= count) continue
    let host = ''
    try {
      host = new URL(m[3]).hostname.toLowerCase()
    } catch {
      continue
    }
    if (host !== 'giphy.com' && !host.endsWith('.giphy.com')) continue
    out.push({ url: m[3], start: at[start], end: at[end + 1] })
  }
  return out
}
