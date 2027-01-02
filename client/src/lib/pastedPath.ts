import { clipSlugFrom } from '../../../public/assets/js/api.js'
import { PATHS, routeOf } from '../router'
import { canYoutube } from '../site'
import { youtubeLogin } from '../youtube'

function youtubePath(s: string) {
  const at = /^(?:https?:\/\/)?(?:(?:www\.|m\.)?youtube\.com|(youtu\.be))\/(\S+)$/i.exec(s)
  if (!at || !canYoutube) return null
  const url = new URL(at[2], 'https://youtube.com')
  const [a = '', b = ''] = url.pathname.split('/').filter(Boolean)
  const slug = at[1] ? a : a === 'watch' ? url.searchParams.get('v') ?? '' : ['live', 'channel', 'shorts', 'embed'].includes(a) ? b : ['c', 'user'].includes(a) ? `@${b}` : a
  const href = PATHS.channel(youtubeLogin(slug))
  return routeOf(new URL(href, location.origin))?.page === 'youtube' ? href : null
}

export function pastedPath(text: string): string | null {
  const s = text.trim()
  if (/^\d{8,20}$/.test(s)) return PATHS.video(s, '')
  const clip = clipSlugFrom(s)
  if (clip) return PATHS.clip(clip)
  const kick = /^(?:https?:\/\/)?(?:www\.|player\.)?kick\.com\/([\w-]+)/i.exec(s)?.[1]
  if (kick) return PATHS.channel(`kick/${kick.toLowerCase()}`)
  const youtube = youtubePath(s)
  if (youtube) return youtube
  const path = /^(?:https?:\/\/)?(?:www\.|m\.)?twitch\.tv(\/\S+)$/i.exec(s)?.[1]
  if (!path) return null
  const url = new URL(path, location.origin)
  // "/.//host" becomes "//host", which is another site
  const isOurs = url.origin === location.origin && !url.pathname.startsWith('//')
  return isOurs && routeOf(url) ? url.pathname + url.search : null
}
