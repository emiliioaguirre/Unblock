// node extension/dev/check-site-version.mjs: CONNECT_LATEST must match the manifest
import { readFileSync } from 'node:fs'

const ROOT = new URL('../../', import.meta.url)
const CONNECT_JS = 'public/assets/js/connect.js'
const MANIFEST = 'extension/manifest.json'

function siteLatest(source) {
  const m = /^export const CONNECT_LATEST = (['"])([^'"]*)\1/m.exec(source)
  return m ? m[2] : null
}

const fail = (file, message) => {
  console.error(`::error file=${file}::${message}`)
  process.exit(1)
}

const manifest = JSON.parse(readFileSync(new URL(MANIFEST, ROOT), 'utf8'))
const latest = siteLatest(readFileSync(new URL(CONNECT_JS, ROOT), 'utf8'))
if (!latest) fail(CONNECT_JS, "CONNECT_LATEST introuvable (export const CONNECT_LATEST = '…').")
if (latest !== manifest.version) {
  fail(
    CONNECT_JS,
    `CONNECT_LATEST vaut ${latest}, mais ${MANIFEST} est en ${manifest.version} : ` +
      'les deux doivent sortir ensemble (bandeau de mise à jour du site).',
  )
}
console.log(`CONNECT_LATEST = version du manifeste = ${latest}`)
