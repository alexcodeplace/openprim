import * as React from 'react'
import { cn } from './cva'

export interface PaginationTexts {
  previous: string
  next: string
  /** On the button, and its longer name for screen readers. */
  first: string
  firstPage: string
  last: string
  lastPage: string
  /** For screen readers. */
  page(page: number, pageCount: number): string
}

const TEXTS: PaginationTexts = {
  previous: 'Previous',
  next: 'Next',
  first: 'First',
  firstPage: 'First page',
  last: 'Last',
  lastPage: 'Last page',
  page: (page, pageCount) => `Page ${page} of ${pageCount}`,
}

export interface PaginationProps {
  page: number
  pageCount: number
  onPageChange(p: number): void
  showBoundaryControls?: boolean
  label?: string
  /** Your own words, for example in another language. */
  texts?: Partial<PaginationTexts>
  className?: string
}

const btn =
  'rounded-md border border-border bg-surface px-2 py-1 text-sm text-fg disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline focus-visible:outline-accent'
const boundaryTarget = 'min-h-[var(--openprim-touch-min)] min-w-[var(--openprim-touch-min)]'

export function Pagination({
  page,
  pageCount,
  onPageChange,
  showBoundaryControls = false,
  label = 'Pagination',
  texts: ownTexts,
  className,
}: PaginationProps) {
  const texts = { ...TEXTS, ...ownTexts }
  const canPrev = page > 1
  const canNext = page < pageCount
  const buttonClass = cn(btn, showBoundaryControls && boundaryTarget)
  return (
    <nav aria-label={label} className={cn('flex flex-wrap items-center gap-2', className)}>
      {showBoundaryControls ? (
        <button
          type="button"
          aria-label={texts.firstPage}
          className={buttonClass}
          disabled={!canPrev}
          onClick={() => canPrev && onPageChange(1)}
        >
          {texts.first}
        </button>
      ) : null}
      <button type="button" className={buttonClass} disabled={!canPrev} onClick={() => canPrev && onPageChange(page - 1)}>
        {texts.previous}
      </button>
      <span aria-current="page" className="text-sm text-fg">
        {page} / {pageCount}
      </span>
      <button type="button" className={buttonClass} disabled={!canNext} onClick={() => canNext && onPageChange(page + 1)}>
        {texts.next}
      </button>
      {showBoundaryControls ? (
        <button
          type="button"
          aria-label={texts.lastPage}
          className={buttonClass}
          disabled={!canNext}
          onClick={() => canNext && onPageChange(pageCount)}
        >
          {texts.last}
        </button>
      ) : null}
      {showBoundaryControls ? (
        <span role="status" aria-atomic="true" className="sr-only">{texts.page(page, pageCount)}</span>
      ) : null}
    </nav>
  )
}
