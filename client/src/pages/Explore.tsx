import { useCallback } from 'react'
import { CategoryGrid } from '../components/CategoryGrid'
import { EmptyState } from '../components/EmptyState'
import { LoadMore } from '../components/LoadMore'
import { SitePills } from '../components/SitePills'
import { SortButton, type SortOption } from '../components/SortButton'
import { StreamGrid } from '../components/StreamGrid'
import { Tabs } from '../components/Tabs'
import type { Channel, Stream, StreamSort } from '../engine'
import { t, ui } from '../i18n'
import type { Async } from '../lib/useAsync'
import { cn } from '../lib/cn'
import { LIVES, livesKey } from '../lib/lives'
import { usePages } from '../lib/usePages'
import { useTopCategories } from '../lib/useTopCategories'
import { useHiddenCategories, useVisibleStreams } from '../lists'
import { PATHS, replaceUrl, sortsOf, type ExploreRoute, type Sort } from '../router'
import { pickSiteOn, useOpenSites, useShownSites, useSiteOn, type AnySite } from '../site'

type Props = { route: ExploreRoute; followed: Async<Channel[]> }

const sortOption = (id: Sort): SortOption<Sort> => ({
  VIEWER_COUNT: { id, icon: 'users', label: ui('sortMost') },
  RECENT: { id, icon: 'clock', label: ui('sortRecent') },
  VIEWER_COUNT_ASC: { id, icon: 'user', label: ui('sortFewest') },
  NAME: { id, icon: 'a-arrow-down', label: ui('sortName') },
} as const)[id]

export function Explore({ route, followed }: Props) {
  const { tab } = route
  const shown = useShownSites()
  const open = useOpenSites().filter((s) => tab === 'live' || s !== 'youtube')
  const asked = useSiteOn('explore')
  // YouTube has no categories
  const ofCategories = shown !== 'all' || asked === 'youtube' ? shown : asked
  const site = tab === 'live' ? asked : ofCategories
  const sorts = sortsOf(tab, site)
  const sort = sorts.includes(route.sort) ? route.sort : sorts[0]
  const pathOf = tab === 'live' ? PATHS.live : PATHS.categories
  const pickSite = (next: AnySite) => {
    pickSiteOn('explore', next)
    if (!sortsOf(tab, next).includes(route.sort)) replaceUrl(pathOf())
  }
  const tabs = [
    { href: PATHS.categories(), label: t('nav_categories'), isCurrent: tab === 'categories' },
    { href: PATHS.live(), label: ui('liveChannels'), isCurrent: tab === 'live' },
  ]
  return (
    <div className="@container mx-auto max-w-[1600px] px-4 pb-10 pt-4 md:px-14 md:pt-6">
      <div className="mb-6 flex items-center gap-3 @max-[56rem]:flex-wrap md:gap-5">
        {/* on phones the bottom bar already says it */}
        <h1 className="text-2xl font-medium max-md:sr-only @max-md:sr-only">{ui('explore')}</h1>
        {/* wide enough to push the switch to its own row */}
        <div className="min-w-0 flex-1 @max-[56rem]:basis-1/2"><Tabs tabs={tabs} label={ui('explore')} /></div>
        {open.length > 1 && (
          <div className={cn('shrink-0 @max-[56rem]:order-1 @max-md:w-full', open.length > 2 ? 'w-88' : 'w-64')}>
            <SitePills name="explore-site" ids={['all', ...open]} value={site} onPick={pickSite} />
          </div>
        )}
        <SortButton options={sorts.map(sortOption)} value={sort} onPick={(next) => replaceUrl(pathOf(next))} />
      </div>
      {tab === 'live'
        ? <LiveChannels key={`${site}:${sort}`} site={site} sort={sort as StreamSort} followed={followed} />
        : <Categories key={`${site}:${sort}`} site={ofCategories} isByName={sort === 'NAME'} />}
    </div>
  )
}

const Categories = ({ isByName, site }: { isByName: boolean; site: Exclude<AnySite, 'youtube'> }) => <CategoryGrid categories={useTopCategories(isByName, site)} />

const streamId = (s: Stream) => s.login

function LiveChannels({ site, sort, followed }: { site: AnySite; sort: StreamSort; followed: Async<Channel[]> }) {
  const load = useCallback((cursor: unknown) => LIVES[site](sort, cursor), [site, sort])
  const streams = usePages(load, streamId, livesKey(site, sort))
  const hidden = useHiddenCategories()
  const visible = useVisibleStreams(streams.items, followed).filter((s) => !hidden.some((c) => c.id === s.gameId))
  if (streams.first.status === 'error') return <p className="text-pretty text-sm text-muted">{ui('loadFailed')}</p>
  return (
    <StreamGrid
      isLoading={streams.first.status === 'loading'}
      streams={visible}
      empty={<EmptyState icon="radio" title={t('no_live')} link={{ href: PATHS.explore, label: ui('exploreCategories') }} />}
      footer={<LoadMore pages={streams} />}
    />
  )
}
