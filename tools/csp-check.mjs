// node tools/csp-check.mjs, --fix rewrites the policy in the pages
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'

const ROOT = new URL('../', import.meta.url)
const PAGES = ['client/index.html', 'public/index.html']
const PLAYER = 'public/assets/js/player.js'
const JS_DIRS = ['public/assets/js/', 'public/assets/js/chat/']
const META_RE = /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/

const read = (path) => readFileSync(new URL(path, ROOT), 'utf8')
const hash = (text) => `'sha256-${createHash('sha256').update(text.replace(/\r\n?/g, '\n'), 'utf8').digest('base64')}'`

function inlineScripts(html) {
  return [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1])
}

function inlineHandlers(html) {
  const found = new Set()
  const scan = (text) => {
    for (const m of text.matchAll(/ on[a-z]+="([^"]*)"/g)) found.add(m[1])
  }
  scan(html)
  for (const dir of JS_DIRS) {
    for (const f of readdirSync(new URL(dir, ROOT))) if (f.endsWith('.js')) scan(read(dir + f))
  }
  return [...found].sort()
}

function hlsSources() {
  const block = /const HLS_SOURCES = \[([\s\S]*?)\]/.exec(read(PLAYER))
  const list = block ? [...block[1].matchAll(/'(https:\/\/[^']+)'/g)].map((m) => m[1]) : []
  if (!list.length) throw new Error(`${PLAYER} : HLS_SOURCES introuvable`)
  return list
}

export function expectedPolicy(html) {
  const scripts = inlineScripts(html).map(hash)
  const handlers = inlineHandlers(html).map(hash)
  return [
    ["script-src 'self'", ...scripts, ...(handlers.length ? ["'unsafe-hashes'", ...handlers] : []), ...hlsSources()].join(' '),
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
  ].join('; ')
}

const fail = (page, message) => {
  console.error(`::error file=${page}::${message}`)
  process.exit(1)
}
for (const page of PAGES) {
  const html = read(page)
  const meta = META_RE.exec(html)
  if (!meta) fail(page, 'balise <meta http-equiv="Content-Security-Policy"> introuvable')
  // the policy does not cover the scripts before it
  if (html.indexOf('<script') < meta.index) fail(page, 'la balise CSP doit précéder le premier <script>')
  const want = expectedPolicy(html)
  if (meta[1] === want) {
    console.log(
      `${page} : CSP à jour, ${inlineScripts(html).length} scripts en ligne, ${inlineHandlers(html).length} gestionnaires en attribut`,
    )
  } else if (process.argv.includes('--fix')) {
    writeFileSync(new URL(page, ROOT), html.replace(META_RE, `<meta http-equiv="Content-Security-Policy" content="${want}">`))
    console.log('CSP réécrite dans', page)
  } else {
    fail(page, 'la CSP ne correspond plus aux scripts en ligne ou aux gestionnaires (node tools/csp-check.mjs --fix)')
  }
}
