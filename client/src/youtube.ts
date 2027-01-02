// YouTube's channels and lives, asked through our worker: the key has a daily quota
import { useCallback, useMemo } from 'react'
import { API_URL } from '../../public/assets/js/api.js'
import type { About, Channel, ChannelHit, Page, Stream } from './engine'
import { lang } from './i18n'
import { isKick } from './kick'
import { askOnce } from './lib/keep'
import { useAsync } from './lib/useAsync'
import { useYoutubeSaved, type YoutubeSaved } from './lists'
import { useYoutubeOn, type Site } from './site'
import { noteLive } from './twitch-lists'

const TIMEOUT_MS = 15_000
const LIVES_EVERY_MS = 180_000
// what the worker takes at once
const PER_ASK = 15
const GAMING = 20

const PREFIX = 'youtube/'
/** its login everywhere else: also its path here. `slug` is an @handle, a channel id or a video id */
export const youtubeLogin = (slug: string) => `${PREFIX}${slug}`
export const isYoutube = (login: string) => login.startsWith(PREFIX)
export const siteOfLogin = (login: string): Site => (isYoutube(login) ? 'youtube' : isKick(login) ? 'kick' : 'twitch')

// YouTube's own names for them
const CATEGORIES: Record<number, string> = {
  1: 'Film & Animation', 2: 'Autos & Vehicles', 10: 'Music', 15: 'Pets & Animals', 17: 'Sports', 19: 'Travel & Events', 20: 'Gaming',
  22: 'People & Blogs', 23: 'Comedy', 24: 'Entertainment', 25: 'News & Politics', 26: 'Howto & Style', 27: 'Education', 28: 'Science & Technology', 29: 'Nonprofits & Activism',
}

type RawStream = { video: string; title: string; category: number; viewers: number; startedAt: string | null; thumb: string; canEmbed: boolean }
type RawChannel = { id: string; slug: string; name: string; avatar: string; lastEnd: string | null; stream: RawStream | null }
type RawWhole = RawChannel & { about: string; followers: number | null }

async function ask<T>(query: Record<string, string>): Promise<T> {
  const res = await fetch(`${API_URL}/api/youtube?${new URLSearchParams(query)}`, { signal: AbortSignal.timeout(TIMEOUT_MS) })
  if (!res.ok) throw new Error(`youtube: ${res.status}`)
  return res.json() as Promise<T>
}

function streamOf(c: RawChannel, s: RawStream): Stream {
  return {
    login: youtubeLogin(c.slug), name: c.name, avatar: c.avatar, title: s.title, game: CATEGORIES[s.category] ?? '', gameId: '',
    viewers: s.viewers, thumb: s.thumb, startedAt: s.startedAt, tags: [],
  }
}

const channelOf = (c: RawChannel): Channel =>
  ({ login: youtubeLogin(c.slug), name: c.name, avatar: c.avatar, lastEnd: c.lastEnd, stream: c.stream && streamOf(c, c.stream) })

export type YoutubePage = Channel & {
  id: string
  slug: string
  about: About
  /** what plays. null: it is not live */
  video: { id: string; isLive: boolean; canEmbed: boolean } | null
}

const pageOf = (c: RawWhole, s: RawStream | null, isLive: boolean): YoutubePage => ({
  ...channelOf(c),
  id: c.id,
  slug: c.slug,
  stream: s && streamOf(c, s),
  about: { description: c.about, followers: c.followers, socials: [], panels: [] },
  video: s && { id: s.video, isLive, canEmbed: s.canEmbed },
})

const VIDEO_ID = /^[\w-]{11}$/

/** null: there is no such channel or video */
export async function getYoutube(slug: string): Promise<YoutubePage | null> {
  if (VIDEO_ID.test(slug)) {
    const { channel, video } = await ask<{ channel: RawWhole | null; video: (RawStream & { isLive: boolean }) | null }>({ video: slug })
    return channel && pageOf(channel, video, Boolean(video?.isLive))
  }
  const { channel } = await ask<{ channel: RawWhole | null }>({ channel: slug })
  if (!channel) return null
  noteLive([channelOf(channel)])
  return pageOf(channel, channel.stream, true)
}

export type YoutubeHit = ChannelHit & { isLive: boolean }

/** the one with that exact name, and those others already opened */
export async function searchYoutube(q: string): Promise<YoutubeHit[]> {
  if (q.length < 3) return []
  const { channels } = await askOnce(`youtube:search:${q}`, () => ask<{ channels: RawChannel[] }>({ find: q }))
  return channels.map((c) => ({ login: youtubeLogin(c.slug), name: c.name, avatar: c.avatar, viewers: null, isLive: Boolean(c.stream) }))
}

const topOf = (language: string) => askOnce(`youtube:lives:${language}`, async () => {
  const { lives } = await ask<{ lives: RawChannel[] }>({ lives: language })
  noteLive(lives.map(channelOf))
  return lives
})
const streamsOf = (lives: RawChannel[]) => lives.map((c) => streamOf(c, c.stream!))

/** the most watched, in one page */
export async function getYoutubeLives(): Promise<Page<Stream>> {
  const lives = await topOf(lang().split('-')[0])
  return { items: streamsOf(lives).toSorted((a, b) => b.viewers - a.viewers), cursor: null }
}

/** only games, the ones in that language first */
export const getYoutubeGames = async (language: string) => streamsOf((await topOf(language)).filter((c) => c.stream!.category === GAMING))

async function readLives(saved: YoutubeSaved[]) {
  const asks: Promise<{ channels: RawChannel[] }>[] = []
  for (let i = 0; i < saved.length; i += PER_ASK) asks.push(ask({ channels: saved.slice(i, i + PER_ASK).map((c) => c.id).join() }))
  const answers = await Promise.allSettled(asks)
  if (answers.every((a) => a.status === 'rejected')) throw new Error('youtube: no answer')
  const found = new Map(answers.flatMap((a) => (a.status === 'fulfilled' ? a.value.channels : [])).map((c) => [c.id, c]))
  // the name it was followed by, or a new @handle would lose its pin
  const channels = saved.map((s) => channelOf({ ...(found.get(s.id) ?? { ...s, lastEnd: null, stream: null }), slug: s.slug }))
  noteLive(channels)
  return channels
}

const NONE: Channel[] = []
const NOT_SAVED: YoutubeSaved[] = []

/** the ones followed on this device */
export function useYoutubeChannels() {
  const followed = useYoutubeSaved()
  const saved = useYoutubeOn() ? followed : NOT_SAVED
  const load = useCallback(() => readLives(saved), [saved])
  const lives = useAsync(saved.length ? load : null, { everyMs: LIVES_EVERY_MS })
  const all = lives.status === 'ready' ? lives.data : NONE
  const channels = useMemo(() => all.filter((c) => saved.some((s) => youtubeLogin(s.slug) === c.login)), [all, saved])
  return { channels, isLoading: saved.length > 0 && lives.status === 'loading', hasFailed: saved.length > 0 && lives.status === 'error' }
}
