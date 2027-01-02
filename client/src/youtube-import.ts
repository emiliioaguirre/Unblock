// brings the channels you follow on YouTube. our worker reads them once and keeps no access to the account
import { useSyncExternalStore } from 'react'
import { OFFICIAL_URL } from '../../public/assets/js/api.js'
import { toast } from '../../public/assets/js/util.js'
import { lang, t, ui } from './i18n'
import { challengeOf, keepPending, random, takePending, YOUTUBE_PENDING } from './kick-session'
import { read, write } from './lib/storage'
import { addYoutube, MAX_YOUTUBE, type YoutubeSaved } from './lists'
import { canYoutube } from './site'
import { isTv } from './tv/remote'

const DONE_KEY = 'unblock.youtubeImported'
const TIMEOUT_MS = 30_000
const TOAST_MS = 5000

const clientId = (window as { TU_CONFIG?: { youtubeClientId?: string } }).TU_CONFIG?.youtubeClientId
export const canImportYoutube = Boolean(canYoutube && clientId && window.crypto?.subtle && !isTv)

let isDone = read(DONE_KEY, false)
const listeners = new Set<() => void>()
export const hasImportedYoutube = () => isDone
export const subscribeImport = (fn: () => void) => {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}
export const useYoutubeImported = () => useSyncExternalStore(subscribeImport, hasImportedYoutube)

// has to match the one of the app on Google, slash included
const redirectUri = () => `${location.origin}/`

export async function importYoutube() {
  const verifier = random()
  const state = random()
  const challenge = await challengeOf(verifier)
  try { keepPending(YOUTUBE_PENDING, { state, verifier, back: location.href }) } catch { return toast(ui('youtubeFailed')) }
  location.href = `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
    client_id: clientId!, response_type: 'code', redirect_uri: redirectUri(), state, scope: 'https://www.googleapis.com/auth/youtube.readonly',
    code_challenge: challenge, code_challenge_method: 'S256', prompt: 'select_account',
    hl: lang() === 'zh-Hant' ? 'zh-TW' : lang(),
  })}`
}

async function finish(code: string, verifier: string) {
  toast(ui('youtubeReading'), 'info', TIMEOUT_MS)
  try {
    // never a personal Worker: it would get the code
    const res = await fetch(`${OFFICIAL_URL}/api/youtube`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, verifier, redirectUri: redirectUri() }), signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!res.ok) throw new Error(`youtube: ${res.status}`)
    const { channels, total } = (await res.json()) as { channels: YoutubeSaved[]; total: number }
    const { added, left } = addYoutube(channels)
    isDone = true
    write(DONE_KEY, true)
    for (const fn of listeners) fn()
    const isCut = left > 0 || total > channels.length
    toast(isCut ? ui('youtubeAddedMax', { n: String(added), max: String(MAX_YOUTUBE) }) : ui('youtubeAdded', { n: String(added) }), 'info', TOAST_MS)
  } catch {
    toast(ui('youtubeFailed'), 'info', TOAST_MS)
  }
}

/** back from Google's page: before the router reads the address */
export function startYoutubeImport() {
  if (!canImportYoutube) return
  const pending = takePending(YOUTUBE_PENDING)
  if (!pending) return
  const query = new URLSearchParams(location.search)
  const code = query.get('state') === pending.state ? query.get('code') : null
  if (location.pathname === '/') history.replaceState(null, '', pending.back)
  if (code) void finish(code, pending.verifier)
  else toast(t('login_cancelled'))
}
