// channels from every site in one list
import { searchChannels, type ChannelHit } from './engine'
import { searchKick, type KickHit } from './kick'
import type { AnySite } from './site'
import { searchYoutube, type YoutubeHit } from './youtube'

const MAX = 7
// a slow answer from the others does not hold Twitch's
const WAIT_MS = 800

export type Hit = ChannelHit | KickHit | YoutubeHit

export const isLiveHit = (c: Hit) => c.viewers != null || ('isLive' in c && c.isLive)

/** one from each site in turn, after the exact name: live, then offline */
function mixed(q: string, lists: Hit[][]) {
  // the name can be in another alphabet
  const isExact = (c: Hit) => [c.name, c.login.replace(/^(kick\/|youtube\/@?)/, '')].some((x) => x.toLowerCase() === q.toLowerCase())
  const rank = (c: Hit) => (!isExact(c) ? 2 : isLiveHit(c) ? 0 : 1)
  const longest = Math.max(...lists.map((list) => list.length))
  const all = Array.from({ length: longest }, (_, i) => lists.flatMap((list) => list[i] ?? [])).flat()
  return all.toSorted((a, b) => rank(a) - rank(b)).slice(0, MAX)
}

type Options = {
  /** what shows beside them */
  others?: Promise<unknown[]>
  hasYoutube?: boolean
}

/** `late`: all of them again when Kick or YouTube were slow, or null */
export async function searchAll(q: string, sites: AnySite, { others = Promise.resolve([]), hasYoutube = false }: Options = {}) {
  const slow: Promise<Hit[]>[] = [
    sites !== 'twitch' ? searchKick(q).catch(() => []) : Promise.resolve([]),
    hasYoutube ? searchYoutube(q).catch(() => []) : Promise.resolve([]),
  ]
  const limit = new Promise<Hit[]>((done) => { setTimeout(done, WAIT_MS, []) })
  const [twitch, rest] = await Promise.all([sites === 'kick' ? [] : searchChannels(q).catch(() => []), others])
  const found = await Promise.all(twitch.length || rest.length ? slow.map((list) => Promise.race([list, limit])) : slow)
  return {
    channels: mixed(q, [twitch, ...found]),
    // at the end, or the list would move under the pointer
    late: Promise.all(slow).then((all): Hit[] | null => (all.every((list, i) => list === found[i]) ? null : [...twitch, ...all.flat()])),
  }
}
