import { useCallback, useEffect, useRef, useState } from 'react'

const same = (left: readonly unknown[], right: readonly unknown[]): boolean => left.length === right.length && left.every((value, index) => Object.is(value, right[index]))
const asError = (reason: unknown): Error => (reason instanceof Error ? reason : new Error(String(reason)))

/** The error is in `error` too, so nobody has to catch it who does not wait. Whoever waits still gets it. */
function handled<T>(work: Promise<T>): Promise<T> {
  work.catch(() => undefined)
  return work
}

export interface Loaded<T> {
  /** `undefined` until the first answer. It stays while you load the same again, also when that fails, and goes at once for other `deps`. */
  data: T | undefined
  loading: boolean
  /** Why the last try failed. */
  error: Error | null
  reload(): void
}

export interface LoadOptions<T> {
  /** What your server has loaded already. Then nothing is asked until `reload` or a change of `deps`. */
  initialData?: T
  /** Keeps the old data while it loads for other `deps`, too. For example a list below a search field. */
  keepData?: boolean
}

/**
 * Loads something and says how it stands: `const orders = useLoad(() => api.get('/orders'))`. `deps` are the values that `load`
 * uses: when one of them changes, it loads again, and a late answer for the old ones is dropped. `QueryBoundary` of
 * `@openprim/ui-primitives` shows the result, with waiting and errors.
 */
export function useLoad<T>(load: (signal: AbortSignal) => Promise<T>, deps: readonly unknown[] = [], { initialData, keepData = false }: LoadOptions<T> = {}): Loaded<T> {
  const seeded = initialData !== undefined
  const [round, setRound] = useState(0)
  const all = [...deps, round]
  // `values` are what it asks for, and `owner` the `deps` that `data` belongs to.
  const [{ values, owner, ...state }, setState] = useState<Omit<Loaded<T>, 'reload'> & { values: readonly unknown[]; owner: readonly unknown[] }>({
    data: initialData, loading: !seeded, error: null, values: all, owner: deps,
  })
  // React draws once with the new values before the effect asks for them.
  const changed = !same(values, all)

  const latest = useRef(load)
  latest.current = load
  // The values that `data` belongs to. React runs effects twice in development, so a flag for "the first time" would load again.
  const settled = useRef<readonly unknown[] | null>(seeded ? all : null)

  useEffect(() => {
    if (settled.current && same(settled.current, all)) return
    settled.current = null
    const controller = new AbortController()
    const { signal } = controller
    setState((before) => ({ ...before, loading: true, error: null, values: all }))
    const settle = (result: { data: T; owner: readonly unknown[] } | { error: Error }) => {
      if (signal.aborted) return
      settled.current = all
      setState((before) => ({ ...before, loading: false, ...result }))
    }
    void (async () => latest.current(signal))().then(
      (data) => settle({ data, owner: deps }),
      (reason: unknown) => settle({ error: asError(reason) }),
    )
    return () => controller.abort()
  }, all)

  const reload = useCallback(() => setRound((before) => before + 1), [])
  const loading = state.loading || changed
  // Never the old record beside the error of another one.
  const data = same(owner, deps) || (keepData && loading) ? state.data : undefined
  return { data, loading, error: changed ? null : state.error, reload }
}

/** One page of a list. `nextCursor` says where the next one starts, and is `null` at the end. */
export interface Page<T> {
  items: T[]
  nextCursor: string | null
}

export interface List<T> {
  /** All pages so far. Empty until the first answer, and at once for other `deps`. */
  items: T[]
  loading: boolean
  /** Why the last try failed: the first page, or the next one. */
  error: Error | null
  /** Starts again with the first page. The old items stay until it is there. */
  reload(): void
  hasMore: boolean
  /** Adds the next page. It does nothing at the end, and while the first one loads. */
  loadMore(): Promise<void>
  loadingMore: boolean
  /** Changes the items here in the browser, for example after a delete. */
  setItems(update: (items: T[]) => T[]): void
}

export interface ListRequest {
  /** Where the page starts. Missing for the first one. */
  cursor?: string
  signal: AbortSignal
}

/**
 * Loads a list page by page: `const notes = useList(({ cursor, signal }) => api.get<Page<Note>>('/notes', { query: { cursor }, signal }))`.
 * `deps` work as in `useLoad`, and start again with the first page.
 */
export function useList<T>(load: (request: ListRequest) => Promise<Page<T>>, deps: readonly unknown[] = [], options: LoadOptions<Page<T>> = {}): List<T> {
  const { data: first, loading, error, reload } = useLoad((signal) => load({ signal }), deps, options)
  // What came after the first page belongs to it. With another first page it is gone by itself.
  const [later, setLater] = useState<(Pick<List<T>, 'items' | 'error' | 'loadingMore'> & { first: Page<T>; nextCursor: string | null }) | null>(null)
  const list = later && later.first === first ? later : first ? { first, ...first, error: null, loadingMore: false } : null

  const latest = useRef({ load, list, loading })
  latest.current = { load, list, loading }

  const change = useCallback((next: Partial<NonNullable<typeof later>>) => {
    if (!latest.current.list) return
    latest.current.list = { ...latest.current.list, ...next }
    setLater(latest.current.list)
  }, [])

  const stop = useRef<AbortController | null>(null)
  useEffect(() => () => stop.current?.abort(), [first])

  const loadMore = useCallback(() => {
    const before = latest.current.list
    if (!before?.nextCursor || before.loadingMore || latest.current.loading) return Promise.resolve()
    const { signal } = (stop.current = new AbortController())
    // React shows a new first page a moment before it stops this call.
    const late = () => signal.aborted || latest.current.list?.first !== before.first
    // The old list can come back, when somebody changes a filter and changes it back.
    const leave = () => setLater((now) => (now?.first === before.first && now.loadingMore ? { ...now, loadingMore: false } : now))
    change({ loadingMore: true, error: null })
    return handled((async () => {
      try {
        const page = await latest.current.load({ cursor: before.nextCursor!, signal })
        if (late()) leave()
        else change({ items: [...latest.current.list!.items, ...page.items], nextCursor: page.nextCursor, loadingMore: false })
      } catch (reason: unknown) {
        if (late()) return leave()
        const failure = asError(reason)
        change({ error: failure, loadingMore: false })
        throw failure
      }
    })())
  }, [change])

  const setItems = useCallback((update: (items: T[]) => T[]) => change({ items: update(latest.current.list?.items ?? []) }), [change])

  return {
    items: list?.items ?? [],
    loading,
    error: error ?? list?.error ?? null,
    reload,
    hasMore: Boolean(list?.nextCursor),
    loadMore,
    loadingMore: list?.loadingMore ?? false,
    setItems,
  }
}

/** A call to the server, whether it is running, and what went wrong with it. When it runs twice at once, `error` belongs to the last one. */
export function useCall<Args extends unknown[], Result>(call: (...args: Args) => Promise<Result>) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<Error | null>(null)
  const latest = useRef(call)
  latest.current = call
  const started = useRef(0)
  const running = useRef(0)

  const run = useCallback((...args: Args): Promise<Result> => handled((async () => {
    const turn = ++started.current
    running.current += 1
    setPending(true)
    setError(null)
    try {
      return await latest.current(...args)
    } catch (reason: unknown) {
      const failure = asError(reason)
      if (turn === started.current) setError(failure)
      throw failure
    } finally {
      running.current -= 1
      setPending(running.current > 0)
    }
  })()), [])

  return { run, pending, error }
}
