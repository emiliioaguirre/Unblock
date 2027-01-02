import { getLiveStreams, type Page, type Stream, type StreamSort } from '../engine'
import { getKickLives } from '../kick'
import { openSites, type AnySite } from '../site'
import { getYoutubeLives } from '../youtube'
import { mixPages, soon } from './mixPages'

type Load = (sort: StreamSort, cursor: unknown) => Promise<Page<Stream>>
export const LIVES: Record<AnySite, Load> = {
  twitch: getLiveStreams,
  kick: getKickLives,
  youtube: getYoutubeLives,
  all: (sort, cursor) => mixPages<Stream>(
    openSites().flatMap((site) => {
      // it does not bring the least watched
      if (site === 'youtube' && sort === 'VIEWER_COUNT_ASC') return []
      return site === 'twitch' ? (c: unknown) => getLiveStreams(sort, c) : (c: unknown) => soon(LIVES[site](sort, c))
    }),
    (a, b) => (sort === 'VIEWER_COUNT_ASC' ? a.viewers - b.viewers : b.viewers - a.viewers),
  )(cursor),
}

export const livesKey = (site: AnySite, sort: StreamSort) => (site === 'twitch' ? `live:${sort}` : `${site === 'all' ? openSites().join('+') : site}:live:${sort}`)
