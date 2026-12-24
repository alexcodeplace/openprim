import React, { StrictMode } from 'react'
import { QueryClient, QueryClientProvider, QueryObserver, queryOptions } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPreloader } from '@openprim/util/preload'
import { createQueryPreloadTask, usePrefetchOnIntent, usePreloadIntent } from './prefetch'

const tick = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }
const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } })
function wrapper(qc: QueryClient) { return function Wrapper({ children }: { children: React.ReactNode }) { return <QueryClientProvider client={qc}>{children}</QueryClientProvider> } }
afterEach(() => vi.useRealTimers())

describe('freshness-aware query preparation', () => {
  it('uses the real cache and refetches invalidated data instead of a forever Set', async () => {
    const qc = client(), p = createPreloader({ ready: true }), queryFn = vi.fn(async () => ({ value: 'ready' }))
    const options = queryOptions({ queryKey: ['list'], queryFn, staleTime: 60_000 })
    const task = createQueryPreloadTask(qc, options)
    await p.schedule(task).done; await p.schedule(task).done
    expect(queryFn).toHaveBeenCalledOnce(); expect(qc.getQueryData(['list'])).toEqual({ value: 'ready' })
    await qc.invalidateQueries({ queryKey: ['list'] })
    await p.schedule(task).done; expect(queryFn).toHaveBeenCalledTimes(2); p.dispose(); qc.clear()
  })
  it('contains failed warmups and retries on the next intent', async () => {
    const qc = client(), p = createPreloader({ ready: true })
    const queryFn = vi.fn().mockRejectedValueOnce(Error('offline')).mockResolvedValue('ready')
    const task = createQueryPreloadTask(qc, { queryKey: ['retry'], queryFn })
    expect((await p.schedule(task).done).status).toBe('failed')
    expect((await p.schedule(task).done).status).toBe('ready'); expect(queryFn).toHaveBeenCalledTimes(2); p.dispose(); qc.clear()
  })
  it('deduplicates a foreground query joining preparation and does not cancel it on link leave', async () => {
    const qc = client(), p = createPreloader({ ready: true })
    let resolve!: (value: string) => void
    const queryFn = vi.fn(() => new Promise<string>((done) => { resolve = done }))
    const options = queryOptions({ queryKey: ['shared'], queryFn, staleTime: 1000 })
    const h = p.schedule(createQueryPreloadTask(qc, options)); await tick()
    const demand = qc.fetchQuery(options); h.cancel(); resolve('value')
    expect(await demand).toBe('value'); expect(queryFn).toHaveBeenCalledOnce(); p.dispose(); qc.clear()
  })
  it('does not abort a preexisting foreground query when a speculative scope is cleared', async () => {
    const qc = client(), p = createPreloader({ ready: true })
    let resolve!: (value: string) => void; let signal!: AbortSignal
    const options = queryOptions({ queryKey: ['foreground'], queryFn: ({ signal: current }) => { signal = current; return new Promise<string>((done) => { resolve = done }) } })
    const foreground = qc.fetchQuery(options)
    const prepared = p.schedule(createQueryPreloadTask(qc, options)); await tick(); p.clear()
    expect(signal.aborted).toBe(false); resolve('actual')
    expect(await foreground).toBe('actual'); expect(await prepared.done).toEqual({ status: 'canceled' }); qc.clear(); p.dispose()
  })
  it('blocks late old-identity results even from a query function that ignores abort', async () => {
    const qc = client(), p = createPreloader({ ready: true })
    let resolve!: (value: string) => void; let signal!: AbortSignal
    const queryFn = ({ signal: current }: { signal: AbortSignal }) => { signal = current; return new Promise<string>((done) => { resolve = done }) }
    const h = p.schedule(createQueryPreloadTask(qc, { queryKey: ['private'], queryFn })); await tick()
    p.clear(); expect(signal.aborted).toBe(true); resolve('previous-user')
    await h.done; await tick(); expect(qc.getQueryData(['private'])).toBeUndefined(); p.dispose(); qc.clear()
  })
  it('keeps refreshing when the last screen closes, if the query function never reads its signal', async () => {
    const qc = client(), p = createPreloader({ ready: true })
    let resolve!: (value: string) => void
    const queryFn = vi.fn(() => new Promise<string>((done) => { resolve = done }))
    const options = queryOptions({ queryKey: ['handover'], queryFn })
    qc.setQueryData(['handover'], 'old', { updatedAt: 1 })
    const closeOld = new QueryObserver(qc, { ...options, refetchOnMount: false }).subscribe(() => undefined)
    const h = p.schedule(createQueryPreloadTask(qc, options)); await tick()
    closeOld()
    const next = new QueryObserver(qc, options), closeNext = next.subscribe(() => undefined); await tick()
    expect(queryFn).toHaveBeenCalledOnce(); resolve('new')
    expect(await h.done).toEqual({ status: 'ready' }); expect(next.getCurrentResult().data).toBe('new')
    expect(queryFn).toHaveBeenCalledOnce(); closeNext(); p.dispose(); qc.clear()
  })
  it('aborts the request when the last screen closes, once the query function has read its signal', async () => {
    const qc = client(), p = createPreloader({ ready: true })
    let proceed!: () => void; let signal: AbortSignal | undefined
    const gate = new Promise<void>((done) => { proceed = done })
    const options = queryOptions({ queryKey: ['late-read'], queryFn: async (context) => { await gate; signal = context.signal; return new Promise<string>(() => undefined) } })
    const h = p.schedule(createQueryPreloadTask(qc, options)); await tick()
    const close = new QueryObserver(qc, options).subscribe(() => undefined)
    proceed(); await tick(); expect(signal?.aborted).toBe(false)
    close(); expect(signal?.aborted).toBe(true)
    expect((await h.done).status).toBe('failed'); p.dispose(); qc.clear()
  })
  it('settles when the host cancels the query, even if the query function never reads its signal', async () => {
    const qc = client(), p = createPreloader({ ready: true })
    let resolve!: (value: string) => void
    const queryFn = vi.fn(() => new Promise<string>((done) => { resolve = done }))
    const h = p.schedule(createQueryPreloadTask(qc, { queryKey: ['host-cancel'], queryFn })); await tick()
    await qc.cancelQueries({ queryKey: ['host-cancel'] })
    expect((await h.done).status).toBe('failed')
    resolve('late'); await tick(); expect(qc.getQueryData(['host-cancel'])).toBeUndefined(); p.dispose(); qc.clear()
  })
  it('gives the query function the whole query context, also when it copies it', async () => {
    const qc = client(), task = new AbortController(), meta = { source: 'test' }
    let copy: Record<string, unknown> = {}
    await createQueryPreloadTask(qc, { queryKey: ['context', 1], meta, queryFn: (context) => { copy = { ...context }; return 'x' } }).run(task.signal)
    expect(copy).toMatchObject({ client: qc, queryKey: ['context', 1], meta }); expect(copy.signal).toBeInstanceOf(AbortSignal); qc.clear()
  })
  it('honors the actual custom query hash function', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { queryKeyHashFn: () => 'shared-hash', retry: false } } })
    const task = createQueryPreloadTask(qc, { queryKey: ['data'], queryFn: async () => 'x' })
    expect(task.key).toBe('query:shared-hash'); qc.clear()
  })
})

describe('usePrefetchOnIntent', () => {
  const query = (key: string, queryFn: () => Promise<unknown> = async () => key, staleTime = 0) => queryOptions({ queryKey: [key], queryFn, staleTime })

  it('loads the query of the next page into the cache that the page reads', async () => {
    const qc = client(), queryFn = vi.fn(async () => 'orders'), options = query('orders', queryFn, 60_000)
    const hook = renderHook(() => usePrefetchOnIntent(options), { wrapper: wrapper(qc) })
    hook.result.current.onFocus(); await tick()
    expect(await qc.fetchQuery(options)).toBe('orders'); expect(queryFn).toHaveBeenCalledOnce()
    hook.result.current.onFocus(); await tick(); expect(queryFn).toHaveBeenCalledOnce()
    await qc.invalidateQueries({ queryKey: ['orders'] })
    hook.result.current.onFocus(); await tick(); expect(queryFn).toHaveBeenCalledTimes(2); hook.unmount(); qc.clear()
  })
  it('loads several queries for one link', async () => {
    const qc = client()
    const hook = renderHook(() => usePrefetchOnIntent([query('order'), query('customer')]), { wrapper: wrapper(qc) })
    hook.result.current.onTouchStart(); await tick(); await tick()
    expect([qc.getQueryData(['order']), qc.getQueryData(['customer'])]).toEqual(['order', 'customer']); hook.unmount(); qc.clear()
  })
  it('never mixes the same key of different QueryClients', async () => {
    const a = client(), b = client(), run = vi.fn(async () => 'x')
    const first = renderHook(() => usePrefetchOnIntent(query('same', run)), { wrapper: wrapper(a) })
    const second = renderHook(() => usePrefetchOnIntent(query('same', run)), { wrapper: wrapper(b) })
    first.result.current.onFocus(); second.result.current.onFocus(); await tick()
    expect(run).toHaveBeenCalledTimes(2); first.unmount(); second.unmount(); a.clear(); b.clear()
  })
  it('keeps the handlers when a screen draws again, and runs the latest query function', async () => {
    const qc = client(), first = vi.fn(async () => 'old'), next = vi.fn(async () => 'new')
    const hook = renderHook(({ run }) => usePrefetchOnIntent(query('key', run)), { wrapper: wrapper(qc), initialProps: { run: first } })
    const handlers = hook.result.current
    hook.rerender({ run: next }); expect(hook.result.current).toBe(handlers)
    handlers.onFocus(); await tick(); expect(first).not.toHaveBeenCalled(); expect(next).toHaveBeenCalledOnce(); hook.unmount(); qc.clear()
  })
  it('waits a moment under the mouse, and loads nothing when it only passes', async () => {
    vi.useFakeTimers()
    const qc = client(), run = vi.fn(async () => 'x')
    const hook = renderHook(({ key }) => usePrefetchOnIntent(query(key, run)), { wrapper: wrapper(qc), initialProps: { key: 'old' } })
    hook.result.current.onPointerEnter(); hook.rerender({ key: 'new' }); await vi.advanceTimersByTimeAsync(90); expect(run).not.toHaveBeenCalled()
    hook.result.current.onPointerEnter(); hook.result.current.onPointerLeave(); await vi.advanceTimersByTimeAsync(90); expect(run).not.toHaveBeenCalled()
    hook.result.current.onPointerEnter(); await vi.advanceTimersByTimeAsync(90); expect(run).toHaveBeenCalledOnce()
    hook.result.current.onPointerEnter(); hook.unmount(); await vi.advanceTimersByTimeAsync(90); expect(run).toHaveBeenCalledOnce(); qc.clear()
  })
  it('loads nothing without a connection', async () => {
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const qc = client(), run = vi.fn(async () => 'x')
    const hook = renderHook(() => usePrefetchOnIntent(query('offline', run)), { wrapper: wrapper(qc) })
    hook.result.current.onFocus(); await tick(); expect(run).not.toHaveBeenCalled(); onLine.mockRestore(); hook.unmount(); qc.clear()
  })
  it('waits for a preloader of your own, also after React runs effects twice', async () => {
    const qc = client(), p = createPreloader(), run = vi.fn(async () => 'x')
    const hook = renderHook(() => usePrefetchOnIntent(query('strict', run), { preloader: p }), {
      wrapper: ({ children }) => <StrictMode><QueryClientProvider client={qc}>{children}</QueryClientProvider></StrictMode>,
    })
    act(() => hook.result.current.onTouchStart()); await tick(); expect(run).not.toHaveBeenCalled()
    act(() => p.setReady(true)); await tick(); expect(run).toHaveBeenCalledOnce(); hook.unmount(); p.dispose(); qc.clear()
  })
})


describe('usePreloadIntent', () => {
  it('schedules separate resources under the concurrency limit without a QueryClient provider', async () => {
    const preloader = createPreloader({ ready: true, concurrency: 1 })
    let release!: () => void
    const code = vi.fn(() => new Promise<void>((done) => { release = done }))
    const data = vi.fn(async () => undefined)
    const tasks = [{ key: 'module', run: code }, { key: 'data', run: data }]
    const hook = renderHook(() => usePreloadIntent(preloader, tasks))
    hook.result.current.onFocus(); await tick()
    expect(code).toHaveBeenCalledOnce(); expect(data).not.toHaveBeenCalled()
    release(); await tick(); expect(data).toHaveBeenCalledOnce()
    hook.unmount(); preloader.dispose()
  })
})
