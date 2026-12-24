import * as React from 'react'
import { cn } from './cva'

export const DASHBOARD_MAIN_ID = 'dashboard-main'
export const DASHBOARD_SIDEBAR_ID = 'dashboard-sidebar'

export interface DashboardShellTexts {
  open: string
  close: string
  /** The link that jumps over the navigation. */
  skip: string
}

const TEXTS: DashboardShellTexts = { open: 'Open navigation', close: 'Close navigation', skip: 'Skip to main content' }

export interface DashboardShellProps {
  sidebar: React.ReactNode
  topbar?: React.ReactNode
  children: React.ReactNode
  sidebarCollapsed?: boolean
  onSidebarToggle?: () => void
  layout?: 'sidebar-first' | 'header-first'
  navigationLabel?: string
  /** Your own words, for example in another language. */
  texts?: Partial<DashboardShellTexts>
}

export function DashboardShell({
  sidebar,
  topbar,
  children,
  sidebarCollapsed = false,
  onSidebarToggle,
  layout = 'sidebar-first',
  navigationLabel = 'Sidebar',
  texts: ownTexts,
}: DashboardShellProps) {
  const texts = { ...TEXTS, ...ownTexts }
  const headerFirst = layout === 'header-first'
  const toggleRef = React.useRef<HTMLButtonElement>(null)
  const contentId = `${DASHBOARD_SIDEBAR_ID}-content`

  function dismissNavigation(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.defaultPrevented || event.key !== 'Escape' || sidebarCollapsed || !onSidebarToggle) return
    const button = toggleRef.current
    if (!button || button.ownerDocument.defaultView?.getComputedStyle(button).display === 'none') return
    event.preventDefault()
    onSidebarToggle()
    button.focus()
  }

  const toggle = onSidebarToggle ? (
    <button
      ref={headerFirst ? toggleRef : undefined}
      type="button"
      className={headerFirst
        ? 'min-h-[var(--openprim-touch-min)] shrink-0 border-b border-border bg-surface-raised px-3 py-2 text-start text-sm font-medium text-fg focus-visible:outline-[length:var(--openprim-focus-ring-width)] focus-visible:outline-[color:var(--openprim-focus-ring-color)] focus-visible:outline-offset-[var(--openprim-focus-ring-offset)] md:hidden'
        : 'w-full border-b border-border bg-surface-raised px-3 py-2 text-start text-sm font-medium text-fg focus-visible:outline focus-visible:outline-accent md:hidden'}
      aria-expanded={!sidebarCollapsed}
      aria-controls={headerFirst ? DASHBOARD_SIDEBAR_ID : contentId}
      onClick={onSidebarToggle}
    >
      {sidebarCollapsed ? texts.open : texts.close}
    </button>
  ) : null

  const navigation = (
    <nav
      id={DASHBOARD_SIDEBAR_ID}
      aria-label={navigationLabel}
      className={cn(
        'border-b border-border bg-surface md:border-b-0 md:border-e',
        headerFirst && 'min-w-0 md:col-start-1 md:row-start-2 md:min-h-0 md:overflow-y-auto',
        headerFirst && sidebarCollapsed && 'hidden md:block',
      )}
    >
      {headerFirst ? sidebar : (
        <>
          {toggle}
          <div id={contentId} className={sidebarCollapsed ? 'hidden md:block' : 'block'}>{sidebar}</div>
        </>
      )}
    </nav>
  )

  const main = (
    <main
      id={DASHBOARD_MAIN_ID}
      tabIndex={headerFirst ? -1 : undefined}
      className={headerFirst ? 'min-w-0 p-4 md:col-start-2 md:row-start-2 md:min-h-0 md:overflow-auto' : 'flex-1 p-4'}
    >
      {children}
    </main>
  )

  return (
    <div
      className={cn('flex min-h-screen flex-col bg-bg text-fg', headerFirst
        ? 'md:grid md:h-dvh md:min-h-0 md:grid-cols-[auto_minmax(0,1fr)] md:grid-rows-[auto_minmax(0,1fr)] md:overflow-hidden'
        : 'md:flex-row')}
      onKeyDown={headerFirst ? dismissNavigation : undefined}
    >
      <a
        href={`#${DASHBOARD_MAIN_ID}`}
        className="sr-only focus:not-sr-only focus:absolute focus:start-0 focus:top-0 focus:z-50 focus:bg-surface focus:text-fg focus:outline focus:outline-accent focus:p-2"
      >
        {texts.skip}
      </a>
      {headerFirst ? (
        <>
          {topbar || toggle ? (
            <header role="banner" className="flex min-w-0 flex-wrap items-center bg-surface md:col-span-2">
              {toggle}
              {topbar ? <div className="min-w-0 flex-1">{topbar}</div> : null}
            </header>
          ) : null}
          {navigation}
          {main}
        </>
      ) : (
        <>
          {navigation}
          <div className="flex min-w-0 flex-1 flex-col">
            {topbar ? <header role="banner">{topbar}</header> : null}
            {main}
          </div>
        </>
      )}
    </div>
  )
}
