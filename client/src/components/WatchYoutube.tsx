import { useCallback, useState, type ReactNode } from 'react'
import { t, ui } from '../i18n'
import { useViewers } from '../lib/viewers'
import { openYoutubeChat, playYoutube } from '../player/youtube-video'
import { PATHS } from '../router'
import { countWatching } from '../watch-time'
import { getYoutube, type YoutubePage } from '../youtube'
import { PlainAbout } from './ChannelAbout'
import { YoutubeFollow } from './FollowButton'
import { LiveStats } from './LiveStats'
import { OfflineArt } from './OfflineArt'
import { ShareButton } from './ShareButton'
import { WatchFrame, type FrameControls, type Hosts } from './WatchFrame'
import { WatchHeader, WatchMessage } from './WatchParts'

type Phase = { kind: 'loading' } | { kind: 'missing' } | { kind: 'error' } | { kind: 'ready'; channel: YoutubePage }

// what the worker keeps
const INFO_EVERY_MS = 180_000

const SITE = 'https://www.youtube.com'
const channelUrl = (slug: string) => `${SITE}/${slug.startsWith('@') ? slug : `channel/${slug}`}`
const pageOf = (c: YoutubePage) => (c.video ? `${SITE}/watch?v=${c.video.id}` : channelUrl(c.slug))

export function WatchYoutube({ slug }: { slug: string }) {
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const retry = () => {
    setPhase({ kind: 'loading' })
    setAttempt((n) => n + 1)
  }
  const mount = useCallback(
    (hosts: Hosts, controls: FrameControls) => mountYoutube(hosts, slug, controls, setPhase),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [slug, attempt],
  )
  const channel = phase.kind === 'ready' ? phase.channel : null
  return (
    <WatchFrame
      mount={mount}
      overlay={<Overlay phase={phase} onRetry={retry} />}
      isLoading={phase.kind === 'loading'}
      hasChat={Boolean(channel?.video?.isLive)}
      header={(switches) => channel && <YoutubeHeader channel={channel} switches={switches} />}
      mini={channel && { ...channel, title: channel.stream?.title }}
      hasMiniBar
      about={channel && <PlainAbout about={channel.about} login={channel.login} name={channel.name} />}
    />
  )
}

function mountYoutube(hosts: Hosts, slug: string, controls: FrameControls, setPhase: (p: Phase) => void) {
  let isCurrent = true
  let login = ''
  let misses = 0
  let player: ReturnType<typeof playYoutube> | null = null
  let chat: ReturnType<typeof openYoutubeChat> | null = null
  const show = (channel: YoutubePage) => {
    const { video } = channel
    login = channel.login
    const plays = video?.canEmbed ? video.id : undefined
    if (player?.id !== plays) {
      player?.stop()
      player = plays ? playYoutube(hosts.player, plays, channel.stream?.title ?? channel.name) : null
    }
    const talks = video?.isLive ? video.id : undefined
    if (chat?.id !== talks) {
      // an ended live leaves the room to the video
      if (!talks || !chat) controls.setChat(Boolean(talks))
      chat?.stop()
      chat = talks ? openYoutubeChat(hosts.chat, talks) : null
    } else if (!talks) controls.setChat(false)
    setPhase({ kind: 'ready', channel })
  }
  getYoutube(slug).then((channel) => {
    if (!isCurrent) return
    if (channel) return show(channel)
    controls.setChat(false)
    setPhase({ kind: 'missing' })
  }, () => { if (isCurrent) setPhase({ kind: 'error' }) })

  const stopCounting = countWatching(() => [[player?.state, login]])
  const timer = setInterval(async () => {
    if (document.hidden || !login) return
    const channel = await getYoutube(slug).catch(() => null)
    if (!isCurrent || !channel) return
    // a single miss can be a short drop
    misses = channel.video ? 0 : misses + 1
    if (misses !== 1) show(channel)
  }, INFO_EVERY_MS)
  return () => {
    isCurrent = false
    clearInterval(timer)
    stopCounting()
    player?.stop()
    chat?.stop()
  }
}

function Overlay({ phase, onRetry }: { phase: Phase; onRetry: () => void }) {
  if (phase.kind === 'loading') return null
  if (phase.kind === 'missing') return <WatchMessage art={<OfflineArt />} title={t('not_found')} link={{ href: PATHS.home, label: ui('backHome') }} />
  if (phase.kind === 'error') return <WatchMessage title={ui('loadFailed')} onRetry={onRetry} />
  const { channel } = phase
  const link = { href: pageOf(channel), label: ui('openYoutube') }
  if (!channel.video) return <WatchMessage art={<OfflineArt />} title={ui('offlineTitle', { c: channel.name })} link={link} />
  return channel.video.canEmbed ? null : <WatchMessage title={ui('onlyOnYoutube')} link={link} />
}

function YoutubeHeader({ channel: c, switches }: { channel: YoutubePage; switches: ReactNode }) {
  const s = c.stream
  const isLive = Boolean(c.video?.isLive)
  const viewers = useViewers(c.login, s?.viewers ?? 0)
  return (
    <WatchHeader
      channel={c}
      href={channelUrl(c.slug)}
      isLive={isLive}
      title={s?.title}
      meta={s?.game && <span className="text-muted">{s.game}</span>}
      actions={(
        <>
          {switches}
          <YoutubeFollow channel={c} />
          <ShareButton path={PATHS.channel(c.login)} outside={{ url: pageOf(c), label: ui('youtubeLink') }} />
        </>
      )}
      stats={isLive && s?.startedAt && <LiveStats key={c.login} viewers={viewers} startedAt={s.startedAt} />}
    />
  )
}
