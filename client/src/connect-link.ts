// the extension's Connect buttons open /?connect=kick or /?connect=youtube
import { canConnectKick, connectKick, getKickSession } from './kick-session'
import { canImportYoutube, hasImportedYoutube, importYoutube } from './youtube-import'

export function startConnectLink() {
  const url = new URL(location.href)
  const site = url.searchParams.get('connect')
  if (!site) return
  url.searchParams.delete('connect')
  history.replaceState(null, '', url)
  if (site === 'kick' && canConnectKick && !getKickSession()) void connectKick()
  if (site === 'youtube' && canImportYoutube && !hasImportedYoutube()) void importYoutube()
}
