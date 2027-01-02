// YouTube's own player and chat. we only listen to them: its rules allow nothing on top
import { lang } from '../i18n'

const PLAYER = 'https://www.youtube.com'
const PLAYING = 1
const BUFFERING = 3
const HELLO_EVERY_MS = 500

function frameOf(src: string, title: string, className: string) {
  const frame = document.createElement('iframe')
  Object.assign(frame, { src, title, className, allowFullscreen: true, referrerPolicy: 'strict-origin-when-cross-origin' })
  frame.allow = 'autoplay; fullscreen; picture-in-picture; encrypted-media; clipboard-write; web-share'
  return frame
}

let isOn = false
export const isYoutubePlaying = () => isOn

/** `state` reads like a <video>, for the watch time */
export function playYoutube(host: HTMLElement, id: string, title: string) {
  const query = new URLSearchParams({ autoplay: '1', playsinline: '1', rel: '0', enablejsapi: '1', origin: location.origin, hl: lang() })
  const frame = frameOf(`${PLAYER}/embed/${id}?${query}`, title, 'youtube-frame')
  const state = { paused: true, readyState: HTMLMediaElement.HAVE_FUTURE_DATA }
  // it says nothing until greeted, and it does not hear while it loads
  const hello = setInterval(() => frame.contentWindow?.postMessage(JSON.stringify({ event: 'listening', id, channel: 'widget' }), PLAYER), HELLO_EVERY_MS)
  const onMessage = (e: MessageEvent) => {
    if (e.source !== frame.contentWindow || e.origin !== PLAYER || typeof e.data !== 'string') return
    clearInterval(hello)
    let said: { info?: { playerState?: number } | null }
    try { said = JSON.parse(e.data) } catch { return }
    const now = said?.info?.playerState
    if (typeof now !== 'number') return
    state.paused = now !== PLAYING
    isOn = now === PLAYING || now === BUFFERING
  }
  addEventListener('message', onMessage)
  host.replaceChildren(frame)
  return {
    id,
    state,
    stop() {
      clearInterval(hello)
      removeEventListener('message', onMessage)
      isOn = false
      frame.remove()
    },
  }
}

export function openYoutubeChat(host: HTMLElement, id: string) {
  const isDark = () => document.documentElement.dataset.bg !== 'light'
  const srcOf = () => `${PLAYER}/live_chat?${new URLSearchParams({ v: id, embed_domain: location.hostname, ...(isDark() && { dark_theme: '1' }) })}`
  const frame = frameOf(srcOf(), 'Chat', 'min-h-0 w-full flex-1 border-0')
  host.replaceChildren(frame)
  const theme = new MutationObserver(() => { if (frame.src !== srcOf()) frame.src = srcOf() })
  theme.observe(document.documentElement, { attributeFilter: ['data-bg'] })
  return {
    id,
    stop() {
      theme.disconnect()
      frame.remove()
    },
  }
}
