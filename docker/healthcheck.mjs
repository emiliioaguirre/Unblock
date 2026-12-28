// the same image runs the site or the relay, node:http is lighter to load than fetch

import http from 'node:http'

const get = (port, path) =>
  new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path, agent: false, timeout: 8000 }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => {
        if (body.length < 65536) body += chunk
      })
      res.on('end', () => resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, body }))
      res.on('error', reject)
    })
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', reject)
  })

try {
  const r = await get(Number(process.env.RELAY_PORT) || 8788, '/health')
  let j = null
  try {
    j = JSON.parse(r.body)
  } catch {}
  if (j?.relay) process.exit(r.ok ? 0 : 1)
} catch {}

try {
  const r = await get(Number(process.env.PORT) || 8787, '/api/ping')
  process.exit(r.ok ? 0 : 1)
} catch {
  process.exit(1)
}
