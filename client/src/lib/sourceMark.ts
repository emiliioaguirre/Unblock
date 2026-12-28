import { sourceFlag } from '../../../public/assets/js/flags.js'
import { ICONS } from '../icons'
import { socialIcon } from '../socialIcons'

const ROUND = 'grid size-6 shrink-0 place-items-center overflow-hidden rounded-full'

/** a string, because the player's menu is not React */
export function sourceMark(id: string) {
  const flag: string | null = sourceFlag(id)
  if (flag) return `<img src="${flag}" alt="" class="${ROUND} object-cover outline-1 -outline-offset-1 outline-white/10">`
  const [color, size, icon] = id === 'twitch'
    ? ['bg-[#9146ff] text-white', 'size-3.5', socialIcon('https://twitch.tv')!]
    : ['bg-raised text-muted', 'size-4', ICONS[/^(custom|proxy)/.test(id) ? 'radio' : 'globe']]
  return `<span class="${ROUND} ${color}"><svg viewBox="0 0 24 24" aria-hidden="true" class="${size}">${icon}</svg></span>`
}
