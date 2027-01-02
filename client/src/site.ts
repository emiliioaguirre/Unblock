import { useSyncExternalStore } from 'react'
import { playerPrefs, subscribePrefs } from './engine'
import { cssMs } from './lib/cssMs'
import { moveItems } from './lib/moveItems'

export type Site = 'twitch' | 'kick' | 'youtube'
export type AnySite = Site | 'all'
/** the two that have everything. YouTube goes along with them, never alone */
type Pair = 'twitch' | 'kick' | 'all'

/** its key lives in the worker: a site without one does not offer it */
export const canYoutube = Boolean((window as { TU_CONFIG?: { youtube?: boolean } }).TU_CONFIG?.youtube)

/** never none: an old backup can bring both off */
function pickedSites(): Pair {
  const { prefs } = playerPrefs()
  if (prefs.showKick === false) return 'twitch'
  return prefs.showTwitch === false ? 'kick' : 'all'
}
const isYoutubePicked = () => canYoutube && playerPrefs().prefs.showYoutube !== false
export const useYoutubePicked = () => useSyncExternalStore(subscribePrefs, isYoutubePicked)
/** what the switches say, while the page still catches up */
export const usePickedSites = () => useSyncExternalStore(subscribePrefs, pickedSites)

let held: { pair: Pair; hasYoutube: boolean } | null = null
let release = 0
const listeners = new Set<() => void>()
const tell = () => { for (const fn of listeners) fn() }

/** Twitch, Kick or both */
export const shownSites = () => held?.pair ?? pickedSites()
export function subscribeShown(fn: () => void) {
  const stop = subscribePrefs(fn)
  listeners.add(fn)
  return () => { stop(); listeners.delete(fn) }
}
export const useShownSites = () => useSyncExternalStore(subscribeShown, shownSites)

export const isKickOn = () => shownSites() !== 'twitch'
export const useKickOn = () => useSyncExternalStore(subscribeShown, isKickOn)
export const isYoutubeOn = () => held?.hasYoutube ?? isYoutubePicked()
export const useYoutubeOn = () => useSyncExternalStore(subscribeShown, isYoutubeOn)

export function openSites(): Site[] {
  const pair = shownSites()
  return [...(pair === 'all' ? ['twitch', 'kick'] as const : [pair]), ...(isYoutubeOn() ? ['youtube'] as const : [])]
}
export const useOpenSites = () => useSyncExternalStore(subscribeShown, () => openSites().join()).split(',') as Site[]

/** the menu moves first: redoing the whole page at once would freeze its switch */
export function pickSites(change: () => void) {
  held = { pair: shownSites(), hasYoutube: isYoutubeOn() }
  change()
  clearTimeout(release)
  release = window.setTimeout(() => moveItems(() => {
    held = null
    tell()
  }), cssMs('--toggle-dur'))
}

// not in the address: each visit starts with all of them
const picked: Record<'explore' | 'following', AnySite> = { explore: 'all', following: 'all' }

/** what a page's switch says, or all when that site is off */
export function siteOn(page: keyof typeof picked): AnySite {
  const open = openSites()
  if (open.length === 1) return open[0]
  const site = picked[page]
  return site !== 'all' && open.includes(site) ? site : 'all'
}
export const useSiteOn = (page: keyof typeof picked) => useSyncExternalStore(subscribeShown, () => siteOn(page))
export function pickSiteOn(page: keyof typeof picked, site: AnySite) {
  picked[page] = site
  tell()
}
