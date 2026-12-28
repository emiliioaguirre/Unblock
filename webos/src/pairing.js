// same protocol in the iPhone app and in the Worker's /api/pair

import { aesGcmDecrypt } from './lib/aesgcm.js'

export const PAIR_VERSION = 1
export const PAIR_TTL_MS = 5 * 60_000
export const PAIR_POLL_MS = 2000
export const PAIR_ID_RE = /^[A-Za-z0-9_-]{22}$/

export function b64urlEncode(bytes) {
  let bin = ''
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i])
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function b64urlDecode(text) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) throw new Error('base64url')
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4)
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

function randomBytes(n) {
  const out = new Uint8Array(n)
  globalThis.crypto.getRandomValues(out)
  return out
}

export const pairQrText = (id, k, workerBase) => `tupair://${PAIR_VERSION}?id=${id}&k=${k}&w=${encodeURIComponent(workerBase)}`

export const pairAad = (id) => new TextEncoder().encode(`tupair/${PAIR_VERSION}/${id}`)

export function newPairing(workerBase, now = Date.now()) {
  const id = b64urlEncode(randomBytes(16))
  const key = randomBytes(32)
  return { id, key, workerBase, qrText: pairQrText(id, b64urlEncode(key), workerBase), expiresAt: now + PAIR_TTL_MS }
}

export function forgetPairing(p) {
  if (!p) return
  if (p.key) p.key.fill(0)
  p.qrText = ''
  p.expiresAt = 0
}

const LOGIN_RE = /^[a-z0-9_]{1,25}$/
const TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/

// `userId` is empty when the iPhone could not reach Twitch
export function parsePayload(text) {
  let o
  try {
    o = JSON.parse(text)
  } catch {
    throw new Error('payload: not JSON')
  }
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error('payload: not an object')
  if (o.v !== PAIR_VERSION) throw new Error('payload: unknown version')
  const token = typeof o.token === 'string' ? o.token.trim() : ''
  if (!TOKEN_RE.test(token)) throw new Error('payload: bad token')
  const login = typeof o.login === 'string' ? o.login.trim().toLowerCase() : ''
  if (!LOGIN_RE.test(login)) throw new Error('payload: bad login')
  const userId = typeof o.userId === 'string' ? o.userId.trim() : typeof o.userId === 'number' ? String(o.userId) : ''
  if (userId && !/^\d{1,20}$/.test(userId)) throw new Error('payload: bad userId')
  const name =
    typeof o.displayName === 'string'
      ? o.displayName
          .replace(/[\u0000-\u001f\u007f]/g, '')
          .trim()
          .slice(0, 60)
      : ''
  const sentAt = Number.isFinite(o.sentAt) ? Number(o.sentAt) : null
  return { token, login, userId, displayName: name || login, sentAt }
}

export async function openBlob(pairing, blob, { subtle = globalThis.crypto?.subtle } = {}) {
  const bytes = b64urlDecode(blob)
  if (bytes.length < 12 + 16) throw new Error('blob: too short')
  const iv = bytes.subarray(0, 12)
  const data = bytes.subarray(12)
  const aad = pairAad(pairing.id)
  let plain = null
  let key = null
  if (subtle) {
    try {
      key = await subtle.importKey('raw', pairing.key, { name: 'AES-GCM' }, false, ['decrypt'])
    } catch {
      key = null
    }
  }
  if (key) plain = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 }, key, data))
  else plain = aesGcmDecrypt(pairing.key, iv, data, aad)
  let text
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(plain)
  } catch {
    throw new Error('payload: not UTF-8')
  } finally {
    plain.fill(0)
  }
  return parsePayload(text)
}
