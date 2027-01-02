import { ui } from '../i18n'
import { cn } from '../lib/cn'

const LINK = 'press rounded-md py-1 hover:text-fg'

export function LegalLinks({ className }: { className?: string }) {
  return (
    <p className={cn('flex items-center gap-4 text-xs text-muted', className)}>
      <a href="/privacy" target="_blank" className={LINK}>{ui('privacy')}</a>
      <a href="/terms" target="_blank" className={LINK}>{ui('terms')}</a>
    </p>
  )
}
