import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

const same = (left: readonly unknown[], right: readonly unknown[]): boolean => left.length === right.length && left.every((value, index) => Object.is(value, right[index]))
/** An error of another window, or a `DOMException`, is no `instanceof Error` everywhere. */
const isError = (reason: unknown): reason is Error => reason instanceof Error || (typeof reason === 'object' && reason !== null && 'name' in reason && 'message' in reason)
const asError = (reason: unknown): Error => (isError(reason) ? reason : new Error(String(reason)))

const ON_SCREEN = Symbol.for('@openprim/util/error-on-screen')

/** The screen shows this error already, because it uses the `error` of the hook that has it. `Button` and `Form` then say nothing more. */
export function isOnScreen(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { [ON_SCREEN]?: unknown })[ON_SCREEN] === true
}

/**
 * For a hook of your own with an `error`, so that every error shows up once. When the screen uses `error`, it stands there, and nobody has to
 * catch it. Otherwise it goes to whoever waits for the call, such as a `Button`, and to the browser when nobody does.
 */
export function useErrorOnScreen() {
  const used = useRef(false)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  return useMemo(() => ({
    /** Give back `error` through this: `get error() { return onScreen.use(error) }`. */
    use<E>(error: E): E {
      used.current = true
      return error
    },
    /** Does the work. When it fails, `put` sets the `error`, or gives back `false` when the screen shows something else by now. */
    run<T>(work: () => Promise<T>, put: (error: Error) => boolean | void): Promise<T> {
      const attempt = async (): Promise<T> => {
        try {
          // In a function of its own, so that `running` is there also when the work fails at once.
          return await (async () => work())()
        } catch (reason: unknown) {
          const failure = asError(reason)
          const shown = mounted.current && put(failure) !== false && used.current
          Reflect.defineProperty(failure, ON_SCREEN, { value: shown, configurable: true })
          // Somebody stopped it, so there is nothing to say either.
          if (shown || failure.name === 'AbortError') running.catch(() => undefined)
          throw failure
        }
      }
      const running = attempt()
      return running
    },
  }), [])
}

/** More renders in a row than anybody can cause by hand. */
const TOO_OFTEN = 20

/** Something that is new in every render would load for ever, so it says so. */
function useSteady(values: readonly unknown[]): void {
  const seen = useRef({ values, changes: 0 })
  useEffect(() => {
    seen.current = { values, changes: same(seen.current.values, values) ? 0 : seen.current.changes + 1 }
  })
  if (seen.current.changes > TOO_OFTEN) {
    throw new Error('The client of a hook, or something else that it depends on, is new in every render, so it would load for ever. Make the client once, outside your component.')
  }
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

export interface ClientOption {
  /** Who answers. It counts like one of the `deps`, but what came from another client goes at once, also with `keepData`. */
  client?: unknown
}

/**
 * Loads something and says how it stands: `const orders = useLoad(() => api.get('/orders'))`. `deps` are the values that `load`
 * uses: when one of them changes, it loads again, and a late answer for the old ones is dropped. `QueryBoundary` of
 * `@openprim/ui-primitives` shows the result, with waiting and errors.
 */
export function useLoad<T>(load: (signal: AbortSignal) => Promise<T>, deps: readonly unknown[] = [], { initialData, keepData = false, client }: LoadOptions<T> & ClientOption = {}): Loaded<T> {
  const seeded = initialData !== undefined
  const [round, setRound] = useState(0)
  const asked = [client, ...deps]
  useSteady(asked)
  const all = [...asked, round]
  // `values` are what it asks for, and `owner` the client and the `deps` that `data` belongs to.
  const [{ values, owner, ...state }, setState] = useState<Omit<Loaded<T>, 'reload'> & { values: readonly unknown[]; owner: readonly unknown[] }>({
    data: initialData, loading: !seeded, error: null, values: all, owner: asked,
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
      (data) => settle({ data, owner: asked }),
      (reason: unknown) => settle({ error: asError(reason) }),
    )
    return () => controller.abort()
  }, all)

  const reload = useCallback(() => setRound((before) => before + 1), [])
  const loading = state.loading || changed
  // Never the old record beside the error of another one.
  const data = same(owner, asked) || (keepData && loading && Object.is(owner[0], client)) ? state.data : undefined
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
export function useList<T>(load: (request: ListRequest) => Promise<Page<T>>, deps: readonly unknown[] = [], options: LoadOptions<Page<T>> & ClientOption = {}): List<T> {
  // Each answer is an object of its own, also when the client gives the same one again.
  const { data: first, loading, error, reload } = useLoad(async (signal) => ({ ...(await load({ signal })) }), deps, options)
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

  const onScreen = useErrorOnScreen()
  const stop = useRef<{ first: Page<T>; controller: AbortController } | null>(null)
  // React does this a moment after it has shown another first page. By then that one can have asked for its next page, which goes on.
  useEffect(() => () => {
    if (stop.current?.first === first) stop.current?.controller.abort()
  }, [first])

  const loadMore = useCallback(() => {
    const before = latest.current.list
    if (!before?.nextCursor || before.loadingMore || latest.current.loading) return Promise.resolve()
    stop.current?.controller.abort()
    const controller = new AbortController()
    const { signal } = controller
    stop.current = { first: before.first, controller }
    // React shows a new first page a moment before it stops this call.
    const late = () => signal.aborted || latest.current.list?.first !== before.first
    // The old list can come back, when somebody changes a filter and changes it back.
    const leave = () => setLater((now) => (now?.first === before.first && now.loadingMore ? { ...now, loadingMore: false } : now))
    change({ loadingMore: true, error: null })
    return onScreen.run(async () => {
      try {
        const page = await latest.current.load({ cursor: before.nextCursor!, signal })
        if (late()) leave()
        else change({ items: [...latest.current.list!.items, ...page.items], nextCursor: page.nextCursor, loadingMore: false })
      } catch (reason: unknown) {
        // Nobody needs this page any more.
        if (late()) return leave()
        throw reason
      }
    }, (failure) => change({ error: failure, loadingMore: false }))
  }, [change, onScreen])

  const setItems = useCallback((update: (items: T[]) => T[]) => {
    change({ items: update(latest.current.list?.items ?? []) })
    // The answer that is on its way can be from before the change.
    if (latest.current.list && latest.current.loading) reload()
  }, [change, reload])

  return {
    items: list?.items ?? [],
    loading,
    get error() {
      return onScreen.use(error ?? list?.error ?? null)
    },
    reload,
    hasMore: Boolean(list?.nextCursor),
    loadMore,
    loadingMore: list?.loadingMore ?? false,
    setItems,
  }
}

/**
 * A call to the server, whether it is running, and what went wrong with it. `deps` are what the call belongs to, such as the client or an ID: for
 * others, `pending` and `error` start anew.
 */
export function useCall<Args extends unknown[], Result>(call: (...args: Args) => Promise<Result>, deps: readonly unknown[] = []) {
  const [state, setState] = useState<{ owner: readonly unknown[]; running: number; error: Error | null }>({ owner: deps, running: 0, error: null })
  const { running, error } = same(state.owner, deps) ? state : { running: 0, error: null }
  const latest = useRef({ call, deps })
  latest.current = { call, deps }
  const onScreen = useErrorOnScreen()

  const run = useCallback((...args: Args): Promise<Result> => {
    const { call, deps: owner } = latest.current
    setState((before) => ({ owner, running: same(before.owner, owner) ? before.running + 1 : 1, error: null }))
    return onScreen.run(async () => {
      try {
        return await call(...args)
      } finally {
        setState((before) => (same(before.owner, owner) ? { ...before, running: Math.max(0, before.running - 1) } : before))
      }
    }, (failure) => {
      if (!same(latest.current.deps, owner)) return false
      setState((before) => (same(before.owner, owner) ? { ...before, error: failure } : before))
      return true
    })
  }, [onScreen])

  /** Takes the `error` off the screen, for example when somebody loads the list again. */
  const forget = useCallback(() => setState((before) => (before.error ? { ...before, error: null } : before)), [])

  return {
    run,
    pending: running > 0,
    forget,
    get error() {
      return onScreen.use(error)
    },
  }
}

/**
 * What a list hook gives back when it can also change the list, for example delete from it. There is one `error` for both, and that of the call goes
 * away when somebody loads the list or its next page again.
 */
export function useListWithCall<T>(list: List<T>, call: { readonly error: Error | null; forget(): void }): Omit<List<T>, 'setItems'> {
  const { items, loading, hasMore, loadingMore, reload: again, loadMore: next } = list
  const { forget } = call
  const reload = useCallback(() => {
    forget()
    again()
  }, [forget, again])
  const loadMore = useCallback(() => {
    forget()
    return next()
  }, [forget, next])
  return {
    items,
    loading,
    get error() {
      return call.error ?? list.error
    },
    reload,
    hasMore,
    loadMore,
    loadingMore,
  }
}
