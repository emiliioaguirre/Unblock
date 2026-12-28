// each one can be hidden, on this device only
import { useSyncExternalStore } from 'react'
import { playerPrefs, subscribePrefs } from './engine'

export const LINKS = [
  { id: 'github', name: 'GitHub', url: 'https://github.com/emiliioaguirre/Unblock' },
  { id: 'sponsor', name: 'GitHub Sponsors', url: 'https://github.com/sponsors/emiliioaguirre' },
]

const hidden = () => playerPrefs().prefs.hiddenHeader as string[]
export const useHiddenLinks = () => useSyncExternalStore(subscribePrefs, hidden)

export function toggleLink(id: string) {
  const { prefs, savePrefs } = playerPrefs()
  prefs.hiddenHeader = hidden().includes(id) ? hidden().filter((x) => x !== id) : [...hidden(), id]
  savePrefs()
}
