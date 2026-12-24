import { useEffect, useMemo, useRef } from 'react'
import { useQueryClient, type QueryClient, type FetchQueryOptions, type QueryFunctionContext, type QueryKey, type DefaultError } from '@tanstack/react-query'
import { createPreloader, PreloadError, type Preloader, type PreloadTask } from '@openprim/util/preload'
import { createPreloadIntent, installPreloadPolicy, type PreloadIntentOptions } from '@openprim/util/preload/browser'

export interface PrefetchIntentHandlers {
  onPointerEnter(): void
  onPointerLeave(): void
  onFocus(): void
  onTouchStart(): void
}
export interface PrefetchIntentOptions extends PreloadIntentOptions {
  /** One of your own, for example with a limit. Without it, all links of a `QueryClient` share one. */
  preloader?: Preloader
}

/** What `queryOptions` gives back. */
export type PrefetchQuery = FetchQueryOptions<any, any, any, any>

// One for each client, so that an app with another client for another account never mixes them.
const defaults = new WeakMap<QueryClient, Preloader>()
function forClient(client: QueryClient): Preloader {
  let preloader = defaults.get(client)
  if (!preloader) {
    preloader = createPreloader({ ready: true })
    installPreloadPolicy(preloader)
    defaults.set(client, preloader)
  }
  return preloader
}

/**
 * Loads what the next page needs when somebody points at its link: `<Link to="/orders" {...usePrefetchOnIntent(ordersQuery())}>`.
 * Pass the same queries that the page uses, and it finds them in the cache. What is still fresh is not loaded again. Nothing is
 * loaded without a connection, on a very slow one, and for people who save data.
 */
export function usePrefetchOnIntent(queries: PrefetchQuery | readonly PrefetchQuery[], options: PrefetchIntentOptions = {}): PrefetchIntentHandlers {
  const client = useQueryClient()
  const preloader = options.preloader ?? forClient(client)
  const latest = useRef<PreloadTask[]>([])
  latest.current = (Array.isArray(queries) ? (queries as readonly PrefetchQuery[]) : [queries as PrefetchQuery]).map((query) => createQueryPreloadTask(client, query))
  const keys = latest.current.map((task) => task.key).join('\n')
  // A screen that draws again makes new options with the same key. The link then keeps its state, and runs the new ones.
  const tasks = useMemo(
    () => latest.current.map(({ key }, index) => ({ key, run: (signal: AbortSignal) => latest.current[index]!.run(signal) })),
    [client, keys],
  )
  return usePreloadIntent(preloader, tasks, options)
}

/** Bind independent module/query tasks to a link without nested scheduler jobs. */
export function usePreloadIntent(preloader: Preloader, tasks: readonly PreloadTask[], options: PreloadIntentOptions = {}): PrefetchIntentHandlers {
  const intents = useMemo(() => tasks.map((task) => createPreloadIntent(preloader, task, options)), [preloader, tasks, options.hoverDelayMs])
  useEffect(() => () => { for (const intent of intents) intent.dispose() }, [intents])
  return useMemo(() => ({
    onPointerEnter() { for (const intent of intents) intent.onPointerEnter() },
    onPointerLeave() { for (const intent of intents) intent.onPointerLeave() },
    onFocus() { for (const intent of intents) intent.onFocus() },
    onTouchStart() { for (const intent of intents) intent.onTouchStart() },
  }), [intents])
}

/**
 * Runs a query function under the coordinator's signal as well as the query's own, and settles when the
 * coordinator cancels even if the function ignores its signal.
 *
 * Reading `signal` on TanStack's context tells it that the request can be aborted, and it then aborts the
 * request when the last screen using the query closes. So the context's `signal` is read only when the query
 * function reads it: never here, and not by spreading the context.
 */
async function runScoped<T, TQueryKey extends QueryKey>(
  owner: AbortSignal,
  context: QueryFunctionContext<TQueryKey>,
  run: (context: QueryFunctionContext<TQueryKey>) => T | Promise<T>,
): Promise<T> {
  const controller = new AbortController()
  const abort = () => controller.abort()
  const sources: AbortSignal[] = []
  const follow = (signal: AbortSignal) => {
    sources.push(signal)
    if (signal.aborted) controller.abort()
    else signal.addEventListener('abort', abort, { once: true })
  }
  follow(owner)
  const scoped = Object.defineProperties({}, {
    ...Object.getOwnPropertyDescriptors(context),
    signal: {
      enumerable: true,
      get() {
        if (sources.length === 1 && !controller.signal.aborted) follow(context.signal)
        return controller.signal
      },
    },
  }) as QueryFunctionContext<TQueryKey>
  let removeAbort = () => undefined
  try {
    const aborted = new Promise<never>((_resolve, reject) => {
      const fail = () => reject(new PreloadError('task-failed', 'Query preparation was canceled'))
      if (controller.signal.aborted) fail()
      else { controller.signal.addEventListener('abort', fail, { once: true }); removeAbort = () => { controller.signal.removeEventListener('abort', fail) } }
    })
    const work = Promise.resolve().then(() => {
      if (controller.signal.aborted) throw new PreloadError('task-failed', 'Query preparation was canceled')
      return run(scoped)
    })
    const result = await Promise.race([aborted, work])
    if (controller.signal.aborted) throw new PreloadError('task-failed', 'Query preparation was canceled')
    return result
  } finally {
    removeAbort()
    for (const signal of sources) signal.removeEventListener('abort', abort)
  }
}

/** Reuses the screen's actual QueryClient/key/options; never creates another data cache. */
export function createQueryPreloadTask<TQueryFnData, TError = DefaultError, TData = TQueryFnData, TQueryKey extends QueryKey = QueryKey>(
  queryClient: QueryClient,
  options: FetchQueryOptions<TQueryFnData, TError, TData, TQueryKey>,
): PreloadTask {
  if (!options || !Array.isArray(options.queryKey) || typeof options.queryFn !== 'function') throw new PreloadError('invalid-task', 'Query preparation requires an explicit query key and query function')
  const queryFn = options.queryFn
  const key = `query:${queryClient.defaultQueryOptions(options).queryHash}`
  return {
    key,
    run(signal) {
      if (signal.aborted) return Promise.reject(new PreloadError('task-failed', 'Query preparation was canceled'))
      return queryClient.fetchQuery({
        ...options,
        queryFn: (context) => runScoped(signal, context, queryFn),
      })
    },
  }
}
