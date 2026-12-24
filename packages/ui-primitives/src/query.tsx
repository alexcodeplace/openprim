import * as React from 'react'
import { Button } from './Button'

/** What `useLoad` of `@openprim/util/react` gives back. A `null` that has loaded means that there is nothing. */
export interface LoadLike<T> {
  data: T | null | undefined
  loading: boolean
  error: unknown
  reload?(): unknown
}

/** What `useList` and the list hooks of our packages give back. With `hasMore` there is a button for the next page. */
export interface ListLike<T> {
  items: T
  loading: boolean
  error: unknown
  reload?(): unknown
  hasMore?: boolean
  loadMore?(): unknown
  loadingMore?: boolean
}

/** What `useQuery` of TanStack Query gives back. */
export interface QueryLike<T> {
  data: T | undefined
  isPending: boolean
  isError: boolean
  refetch(): unknown
  isFetching?: boolean
  isStale?: boolean
  isPaused?: boolean
  error?: unknown
}

export type AnyQuery<T> = LoadLike<T> | ListLike<T> | QueryLike<T>

/** What people read while something loads or fails. */
export interface QueryTexts {
  loading: string
  /** The headline when it failed. */
  failed: string
  retry: string
  empty: string
  more: string
  /** For screen readers, after new data has come. */
  updated: string
  /** Above old data without a connection. */
  offline: string
}

export const textsFor = (title: string | undefined, texts: Partial<QueryTexts> = {}): QueryTexts => ({
  loading: title ? `${title}: loading…` : 'Loading…',
  failed: title ? `${title} couldn't load` : "This couldn't load",
  retry: 'Try again',
  empty: 'Nothing here yet.',
  more: 'Show more',
  updated: 'updated',
  offline: 'Showing cached data',
  ...texts,
})

export interface QueryState<T> {
  /** `failed` only when there is nothing to show. With old data it stays `ready`, and has the `error`. */
  status: 'waiting' | 'failed' | 'empty' | 'ready'
  data: T | undefined
  /** Asks the server, also when old data shows. */
  busy: boolean
  /** Shows old data and asks for new. */
  refreshing: boolean
  /** No connection, so nothing is asked. */
  paused: boolean
  error: unknown
  retry(): unknown
}

/** False on the server and in the first render of the browser, so that both show the same. */
export function useMounted(): boolean {
  const [mounted, setMounted] = React.useState(false)
  React.useEffect(() => setMounted(true), [])
  return mounted
}

const isEmpty = (value: unknown): boolean => value === undefined || value === null || (Array.isArray(value) && value.length === 0)

/** `mounted` comes from `useMounted`. The cache of TanStack Query can have data in the first render that the server doesn't. */
export function readQuery<T>(query: AnyQuery<T>, mounted: boolean): QueryState<T> {
  const own = 'loading' in query
  const retry = () => (own ? query.reload?.() : query.refetch())
  if (!own && !mounted) return { status: 'waiting', data: undefined, busy: true, refreshing: false, paused: false, error: null, retry }
  const busy = own ? query.loading : query.isPending || query.isFetching === true
  const failed = own ? Boolean(query.error) : query.isError
  const data = ('items' in query ? query.items : query.data) ?? undefined
  // An empty list says nothing until it has loaded.
  const unknown = 'items' in query ? isEmpty(data) : data === undefined
  const status = unknown && (busy || (!own && query.data === undefined && !failed)) ? 'waiting'
    : unknown && failed ? 'failed'
    // A page can be empty although there are more, for example after somebody has deleted all of it.
    : isEmpty(data) && !('items' in query && query.hasMore) ? 'empty'
    : 'ready'
  const paused = !own && query.isPaused === true
  return {
    status,
    data,
    busy,
    refreshing: busy && status !== 'waiting' && !paused && (own || query.isStale !== false),
    paused,
    error: failed ? (query.error ?? true) : null,
    retry,
  }
}

/** For the next page, when the list has one. */
export function MoreButton<T>({ query, label, keeping }: { query: AnyQuery<T>; label: string; keeping(work: () => unknown): () => void }) {
  if (!('items' in query) || !query.hasMore || !query.loadMore) return null
  const busy = query.loadingMore === true
  return (
    <div>
      <Button size="sm" aria-busy={busy || undefined} aria-disabled={busy || undefined} onClick={busy ? undefined : keeping(query.loadMore)}>
        {label}
      </Button>
    </div>
  )
}

/** "Try again" and "Show more" can be gone after their work, and the focus with them. Then the region around them gets it. */
export function useKeepFocus(busy: boolean) {
  const region = React.useRef<HTMLDivElement>(null)
  const pressed = React.useRef(false)
  React.useEffect(() => {
    if (busy || !pressed.current) return
    pressed.current = false
    if (!document.activeElement || document.activeElement === document.body) region.current?.focus()
  }, [busy])
  const keeping = (work: () => unknown) => () => {
    pressed.current = true
    void work()
  }
  return { region, keeping }
}
