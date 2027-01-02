import { ui } from '../i18n'
import { cn } from '../lib/cn'

const LINK = 'press rounded-md py-1 hover:text-fg'

export function LegalLinks({ className, isLong }: { className?: string; isLong?: boolean }) {
  return (
    <p className={cn('flex flex-wrap items-center gap-x-4 text-xs text-muted', className)}>
      <a href="/privacy" target="_blank" className={LINK}>{ui(isLong ? 'privacyPolicy' : 'privacy')}</a>
      <a href="/terms" target="_blank" className={LINK}>{ui(isLong ? 'termsOfService' : 'terms')}</a>
    </p>
  )
}
