// node extension/dev/build-firefox.mjs writes extension-firefox/
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const OUT = resolve(SRC, '..', 'extension-firefox')

// Firefox only knows the data consent from version 140 on
export function firefoxManifest(m) {
  const { service_worker: worker, ...background } = m.background || {}
  // Chrome refuses proxy as an optional permission
  const optional = ['proxy'].filter((p) => (m.permissions || []).includes(p))
  return {
    ...m,
    permissions: (m.permissions || []).filter((p) => !optional.includes(p)),
    ...(optional.length ? { optional_permissions: [...new Set([...(m.optional_permissions || []), ...optional])] } : {}),
    background: { ...background, scripts: [worker || 'background.js'] },
    browser_specific_settings: {
      gecko: {
        id: 'unblock-connect@emilioaguirre.dev',
        strict_min_version: '140.0',
        data_collection_permissions: { required: ['authenticationInfo', 'websiteActivity'] },
      },
    },
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  rmSync(OUT, { recursive: true, force: true })
  mkdirSync(OUT, { recursive: true })
  cpSync(SRC, OUT, {
    recursive: true,
    filter: (p) => !/^[\\/](tests|dev)([\\/]|$)/.test(p.slice(SRC.length)),
  })
  const manifest = JSON.parse(readFileSync(join(SRC, 'manifest.json'), 'utf8'))
  writeFileSync(join(OUT, 'manifest.json'), JSON.stringify(firefoxManifest(manifest), null, 2) + '\n')
  console.log('Version Firefox écrite dans ' + OUT)
}
