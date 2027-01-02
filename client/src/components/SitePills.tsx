import { ui } from '../i18n'
import type { AnySite, Site } from '../site'
import { PillRadios } from './PillRadios'
import { SITES, SiteIcon } from './SiteMark'

type Props<T extends string> = { name: string; ids: readonly T[]; value: T; onPick: (site: T) => void; count?: (site: T) => number }

export function SitePills<T extends AnySite>({ name, ids, value, onPick, count }: Props<T>) {
  const options = ids.map((id) => ({
    id,
    label: id === 'all' ? ui('allSites') : SITES[id as Site].name,
    mark: id !== 'all' && <SiteIcon site={id} className="size-3.5" />,
    count: count?.(id),
  }))
  return <PillRadios isSmall isSite name={name} label={ui('site')} options={options} value={value} onChange={(id) => onPick(id as T)} />
}
