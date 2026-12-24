import * as React from 'react'
import { Button } from './Button'
import { errorText } from './error-text'
import { ErrorState } from './ErrorState'
import { MoreButton, readQuery, textsFor, useKeepFocus, useMounted, type AnyQuery, type QueryTexts } from './query'
import { RefreshSignal } from './RefreshSignal'
import { Skeleton } from './Skeleton'
import { SkeletonGuard } from './SkeletonGuard'

export type { LoadLike, ListLike, QueryLike, QueryTexts } from './query'

export interface QueryBoundaryProps<T> {
  /** What `useLoad`, `useList`, a list hook of our packages or `useQuery` of TanStack Query gives back. */
  query: AnyQuery<T>
  /** Shows the data. */
  children(data: T): React.ReactNode
  /** What it is, for example "Orders". It is in the texts for waiting and for an error. */
  title?: string
  /** While there is nothing yet. A gray block unless you say otherwise. */
  skeleton?: React.ReactNode
  /** When there is nothing, or the list is empty. */
  empty?: React.ReactNode
  /** Your own words, for example in another language. */
  texts?: Partial<QueryTexts>
  errorFallback?(retry: () => void, error: unknown): React.ReactNode
  showRefreshing?: boolean
}

/** Shows what somebody has loaded, and until then that it loads, that it failed, or that there is nothing. */
export function QueryBoundary<T>({ query, children, title, skeleton, empty, texts: own, errorFallback, showRefreshing = true }: QueryBoundaryProps<T>) {
  const texts = textsFor(title, own)
  const mounted = useMounted()
  const { status, data, busy, refreshing, paused, error, retry } = readQuery(query, mounted)
  const { region, keeping } = useKeepFocus(busy || ('loadingMore' in query && query.loadingMore === true))
  const tryAgain = keeping(retry)

  const [updated, setUpdated] = React.useState(false)
  const settled = React.useRef(true)
  React.useEffect(() => {
    if (!mounted) return
    if (busy) settled.current = false
    else if (!settled.current) {
      settled.current = true
      if (data !== undefined) setUpdated(true)
    }
  }, [mounted, busy, data])

  // Without words of your own, an empty list goes to `children` like any other.
  const showsData = data !== undefined && (status === 'ready' || (status === 'empty' && empty === undefined))
  return (
    <div ref={region} tabIndex={-1} aria-busy={busy} className="relative flex min-w-0 flex-col gap-3 outline-none">
      <div role="status" className="sr-only">
        {status === 'waiting' ? texts.loading : updated ? texts.updated : ''}
      </div>
      {showRefreshing && refreshing ? <RefreshSignal /> : null}
      {paused && data !== undefined ? (
        <div role="status" className="text-xs text-fg-muted">
          {texts.offline}
        </div>
      ) : null}
      {status === 'waiting' ? (
        <SkeletonGuard pending>{skeleton ?? <Skeleton variant="block" />}</SkeletonGuard>
      ) : status === 'failed' ? (
        <div role="alert">
          {errorFallback?.(tryAgain, error) ?? (
            <ErrorState
              variant="inline"
              title={texts.failed}
              message={errorText(error, '')}
              action={<Button onClick={tryAgain}>{texts.retry}</Button>}
            />
          )}
        </div>
      ) : showsData ? (
        children(data)
      ) : (
        <div className="text-sm text-fg-muted">{empty ?? texts.empty}</div>
      )}
      {error && status !== 'failed' && status !== 'waiting' ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-danger">
          <span>{errorText(error, texts.failed)}</span>
          <Button size="sm" onClick={tryAgain}>
            {texts.retry}
          </Button>
        </div>
      ) : null}
      {status === 'ready' ? <MoreButton query={query} label={texts.more} keeping={keeping} /> : null}
    </div>
  )
}
