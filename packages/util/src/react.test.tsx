// @vitest-environment jsdom
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react'
import { Component, StrictMode, useLayoutEffect, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isOnScreen, useCall, useList, useLoad, type ListRequest, type Page } from './react.js'

afterEach(cleanup)

describe('useLoad', () => {
  it('waits, then has the data', async () => {
    const { result } = renderHook(() => useLoad(async () => 'orders'))
    expect(result.current).toMatchObject({ data: undefined, loading: true, error: null })
    await waitFor(() => expect(result.current).toMatchObject({ data: 'orders', loading: false, error: null }))
  })

  it('says why it failed, and keeps the old data while it tries again', async () => {
    const load = vi.fn<() => Promise<string>>().mockResolvedValueOnce('first').mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce('third')
    const { result } = renderHook(() => useLoad(load))
    await waitFor(() => expect(result.current.data).toBe('first'))
    act(() => result.current.reload())
    expect(result.current).toMatchObject({ data: 'first', loading: true })
    await waitFor(() => expect(result.current.error?.message).toBe('offline'))
    expect(result.current).toMatchObject({ data: 'first', loading: false })
    act(() => result.current.reload())
    await waitFor(() => expect(result.current).toMatchObject({ data: 'third', loading: false, error: null }))
  })

  it('takes an error that is thrown at once', async () => {
    const { result } = renderHook(() => useLoad(() => { throw new Error('no address') }))
    await waitFor(() => expect(result.current.error?.message).toBe('no address'))
  })

  it('loads again for other values, and drops the late answer for the old ones', async () => {
    const answers = new Map<string, (value: string) => void>()
    const signals: AbortSignal[] = []
    const { result, rerender } = renderHook(({ id }) => useLoad((signal) => {
      signals.push(signal)
      return new Promise<string>((resolve) => answers.set(id, resolve))
    }, [id]), { initialProps: { id: 'a' } })
    rerender({ id: 'b' })
    expect(signals.map((signal) => signal.aborted)).toEqual([true, false])
    await act(async () => { answers.get('b')!('order b'); answers.get('a')!('order a') })
    expect(result.current.data).toBe('order b')
    rerender({ id: 'b' })
    expect(signals).toHaveLength(2)
  })

  it('never shows the old record beside another one that fails', async () => {
    const load = vi.fn(async (id: string) => { if (id === 'b') throw new Error('not yours'); return `order ${id}` })
    const seen: string[] = []
    const { result, rerender } = renderHook(({ id }) => {
      const loaded = useLoad(() => load(id), [id])
      seen.push(`${id}: ${loaded.data}`)
      return loaded
    }, { initialProps: { id: 'a' } })
    await waitFor(() => expect(result.current.data).toBe('order a'))
    rerender({ id: 'b' })
    await waitFor(() => expect(result.current.error?.message).toBe('not yours'))
    expect(result.current).toMatchObject({ data: undefined, loading: false })
    expect(seen).not.toContain('b: order a')
  })

  it('keeps the old data while it loads for other values when the app says so', async () => {
    const { result, rerender } = renderHook(({ word }) => useLoad(async () => { if (word === 'x') throw new Error('offline'); return `found ${word}` }, [word], { keepData: true }), { initialProps: { word: 'a' } })
    await waitFor(() => expect(result.current.data).toBe('found a'))
    rerender({ word: 'ab' })
    expect(result.current).toMatchObject({ data: 'found a', loading: true })
    await waitFor(() => expect(result.current).toMatchObject({ data: 'found ab', loading: false }))
    rerender({ word: 'x' })
    await waitFor(() => expect(result.current).toMatchObject({ data: undefined, loading: false, error: { message: 'offline' } }))
  })

  it('says that it loads as soon as the values change, and loads again when they change back before the answer', async () => {
    const load = vi.fn((id: string) => (id === 'b' ? new Promise<string>(() => {}) : Promise.resolve(`order ${id}`)))
    const seen: Array<[string, boolean]> = []
    const { result, rerender } = renderHook(({ id }) => {
      const loaded = useLoad(() => load(id), [id])
      seen.push([id, loaded.loading])
      return loaded
    }, { initialProps: { id: 'a' } })
    await waitFor(() => expect(result.current).toMatchObject({ data: 'order a', loading: false }))
    rerender({ id: 'b' })
    expect(seen.filter(([id]) => id === 'b').map(([, loading]) => loading)).not.toContain(false)
    rerender({ id: 'a' })
    await waitFor(() => expect(result.current).toMatchObject({ data: 'order a', loading: false }))
    expect(load.mock.calls).toEqual([['a'], ['b'], ['a']])
  })

  it('starts again for another client, and shows nothing of the one before, also with keepData', async () => {
    const { result, rerender } = renderHook(({ client }) => useLoad(client.load, [], { client, keepData: true }), { initialProps: { client: { load: async () => 'of Ann' } } })
    await waitFor(() => expect(result.current.data).toBe('of Ann'))
    rerender({ client: { load: async () => 'of Bob' } })
    expect(result.current).toMatchObject({ data: undefined, loading: true })
    await waitFor(() => expect(result.current.data).toBe('of Bob'))
  })

  it('says that a client is new in every render, and does not load for ever', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const load = vi.fn(async () => 'orders')
    class Boundary extends Component<{ children: ReactNode }, { error: Error | null }> {
      override state = { error: null as Error | null }
      static getDerivedStateFromError(error: Error) { return { error } }
      override render() { return this.state.error ? <p role="alert">{this.state.error.message}</p> : this.props.children }
    }
    function Screen() {
      useLoad(load, [], { client: {} })
      return null
    }
    render(<Boundary><Screen /></Boundary>)
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('new in every render'))
    expect(load.mock.calls.length).toBeLessThan(50)
    log.mockRestore()
  })

  it('does not ask for what the server has loaded, also when React runs effects twice', async () => {
    const load = vi.fn(async () => 'from the browser')
    const { result } = renderHook(() => useLoad<string | null>(load, [], { initialData: null }), { wrapper: StrictMode })
    expect(result.current).toMatchObject({ data: null, loading: false })
    await act(async () => {})
    expect(load).not.toHaveBeenCalled()
    act(() => result.current.reload())
    await waitFor(() => expect(result.current.data).toBe('from the browser'))
  })
})

describe('useList', () => {
  const PAGES: Record<string, Page<string>> = {
    first: { items: ['a', 'b'], nextCursor: '2' },
    2: { items: ['c'], nextCursor: '3' },
    3: { items: ['d'], nextCursor: null },
  }
  const loads = () => vi.fn(async ({ cursor }: ListRequest) => PAGES[cursor ?? 'first']!)

  it('adds one page after the other, until the end', async () => {
    const load = loads()
    const { result } = renderHook(() => useList(load))
    expect(result.current).toMatchObject({ items: [], loading: true, hasMore: false })
    await waitFor(() => expect(result.current).toMatchObject({ items: ['a', 'b'], loading: false, hasMore: true }))
    await act(() => result.current.loadMore())
    expect(result.current).toMatchObject({ items: ['a', 'b', 'c'], hasMore: true, loadingMore: false })
    await act(() => result.current.loadMore())
    expect(result.current).toMatchObject({ items: ['a', 'b', 'c', 'd'], hasMore: false })
    await act(() => result.current.loadMore())
    expect(load.mock.calls.map(([{ cursor }]) => cursor)).toEqual([undefined, '2', '3'])
  })

  it('adds the next page also when somebody asks for it the moment the first one is there', async () => {
    const load = loads()
    const { result } = renderHook(() => {
      const list = useList(load)
      const { items, loadMore } = list
      // It comes before the effects of the hook, like a press right after the page is drawn.
      useLayoutEffect(() => {
        if (items.length === 2) void loadMore()
      }, [items.length, loadMore])
      return list
    })
    await waitFor(() => expect(result.current).toMatchObject({ items: ['a', 'b', 'c'], hasMore: true, loadingMore: false }))
    expect(load.mock.calls.map(([{ cursor }]) => cursor)).toEqual([undefined, '2'])
  })

  it('asks once when somebody presses twice', async () => {
    const load = loads()
    const { result } = renderHook(() => useList(load))
    await waitFor(() => expect(result.current.hasMore).toBe(true))
    await act(async () => { await Promise.all([result.current.loadMore(), result.current.loadMore()]) })
    expect(result.current.items).toEqual(['a', 'b', 'c'])
  })

  it('keeps the items when the next page fails, and can try again', async () => {
    const load = loads()
    const { result } = renderHook(() => useList(load))
    await waitFor(() => expect(result.current.hasMore).toBe(true))
    load.mockRejectedValueOnce(new Error('offline'))
    await act(async () => { await expect(result.current.loadMore()).rejects.toThrow('offline') })
    expect(result.current).toMatchObject({ items: ['a', 'b'], hasMore: true, loadingMore: false })
    expect(result.current.error?.message).toBe('offline')
    await act(() => result.current.loadMore())
    expect(result.current).toMatchObject({ items: ['a', 'b', 'c'], error: null })
  })

  it('starts again with the first page, and drops a next page that comes too late', async () => {
    const waiting: Array<(page: Page<string>) => void> = []
    const load = vi.fn(({ cursor }: ListRequest) => (cursor ? new Promise<Page<string>>((resolve) => waiting.push(resolve)) : Promise.resolve({ ...PAGES['first']! })))
    const { result, rerender } = renderHook(({ status }) => useList(load, [status]), { initialProps: { status: 'open' } })
    await waitFor(() => expect(result.current.hasMore).toBe(true))
    act(() => void result.current.loadMore())
    rerender({ status: 'closed' })
    await waitFor(() => expect(load).toHaveBeenCalledTimes(3))
    await waitFor(() => expect(load.mock.calls[1]![0].signal.aborted).toBe(true))
    await act(async () => waiting[0]!({ items: ['late'], nextCursor: null }))
    expect(result.current).toMatchObject({ items: ['a', 'b'], hasMore: true, loadingMore: false, error: null })
  })

  it('is empty at once for another filter, and goes on where it was when the filter comes back', async () => {
    const waiting: Array<(page: Page<string>) => void> = []
    const load = vi.fn((status: string, cursor?: string) => (cursor || status === 'closed' ? new Promise<Page<string>>((resolve) => waiting.push(resolve)) : Promise.resolve({ ...PAGES['first']! })))
    const { result, rerender } = renderHook(({ status }) => useList(({ cursor }) => load(status, cursor), [status]), { initialProps: { status: 'open' } })
    await waitFor(() => expect(result.current.hasMore).toBe(true))
    act(() => void result.current.loadMore())
    rerender({ status: 'closed' })
    expect(result.current).toMatchObject({ items: [], loading: true, hasMore: false, loadingMore: false })
    await act(async () => waiting[0]!({ items: ['late'], nextCursor: null }))
    rerender({ status: 'open' })
    await waitFor(() => expect(result.current).toMatchObject({ items: ['a', 'b'], loading: false, loadingMore: false, hasMore: true }))
  })

  it('waits with the next page until the first one is there', async () => {
    const load = loads()
    const { result } = renderHook(() => useList(load))
    await waitFor(() => expect(result.current.hasMore).toBe(true))
    load.mockReturnValueOnce(new Promise(() => {}))
    act(() => result.current.reload())
    await act(() => result.current.loadMore())
    expect(load.mock.calls.map(([{ cursor }]) => cursor)).toEqual([undefined, undefined])
    expect(result.current).toMatchObject({ items: ['a', 'b'], loading: true, loadingMore: false })
  })

  it('starts again also when the client gives the same page object', async () => {
    const load = loads()
    const { result } = renderHook(() => useList(load))
    await waitFor(() => expect(result.current.hasMore).toBe(true))
    await act(() => result.current.loadMore())
    act(() => result.current.reload())
    await waitFor(() => expect(result.current).toMatchObject({ items: ['a', 'b'], loading: false, hasMore: true }))
  })

  it('does not bring back what somebody took out while the list was loading', async () => {
    const answers: Array<(page: Page<string>) => void> = []
    const load = vi.fn(() => new Promise<Page<string>>((resolve) => { answers.push(resolve) }))
    const { result } = renderHook(() => useList(load))
    await act(async () => answers[0]!({ items: ['a', 'b'], nextCursor: null }))
    act(() => result.current.reload())
    act(() => result.current.setItems((items) => items.filter((item) => item !== 'a')))
    await act(async () => answers[1]!({ items: ['a', 'b'], nextCursor: null }))
    expect(result.current).toMatchObject({ items: ['b'], loading: true })
    await act(async () => answers[2]!({ items: ['b'], nextCursor: null }))
    expect(result.current).toMatchObject({ items: ['b'], loading: false })
  })

  it('takes a change of the items, and the first page from the server', async () => {
    const load = loads()
    const { result } = renderHook(() => useList(load, [], { initialData: PAGES['first'] }))
    expect(result.current).toMatchObject({ items: ['a', 'b'], loading: false, hasMore: true })
    act(() => {
      result.current.setItems((items) => items.filter((item) => item !== 'a'))
      result.current.setItems((items) => [...items, 'new'])
    })
    expect(result.current.items).toEqual(['b', 'new'])
    await act(() => result.current.loadMore())
    expect(result.current.items).toEqual(['b', 'new', 'c'])
    expect(load).toHaveBeenCalledTimes(1)
  })
})

describe('useCall', () => {
  it('says that it runs, gives back the answer, and has the error of the last one', async () => {
    const save = vi.fn(async (name: string) => { if (!name) throw new Error('no name'); return name.toUpperCase() })
    const { result } = renderHook(() => useCall(save))
    let answer: Promise<string>
    act(() => { answer = result.current.run('ada') })
    expect(result.current.pending).toBe(true)
    await act(async () => expect(await answer).toBe('ADA'))
    expect(result.current).toMatchObject({ pending: false, error: null })

    await act(async () => { await expect(result.current.run('')).rejects.toThrow('no name') })
    expect(result.current.error?.message).toBe('no name')
  })

  it('runs until the last one is done, and says when an older one fails', async () => {
    const ends: Array<{ resolve(): void; reject(reason: Error): void }> = []
    const { result } = renderHook(() => useCall(() => new Promise<void>((resolve, reject) => { ends.push({ resolve, reject }) })))
    expect(result.current.error).toBeNull()
    act(() => { void result.current.run() })
    act(() => { void result.current.run() })
    await act(async () => ends[1]!.resolve())
    expect(result.current).toMatchObject({ pending: true, error: null })
    await act(async () => ends[0]!.reject(new Error('late')))
    expect(result.current.pending).toBe(false)
    expect(result.current.error?.message).toBe('late')
  })

  it.each([
    ['in `error` when the screen uses it', true, 0],
    ['to the browser when nobody uses it or waits', false, 1],
  ])('reports an error once: %s', async (_where, uses, reported) => {
    // Vitest listens too, and would fail the run.
    const others = process.listeners('unhandledRejection')
    process.removeAllListeners('unhandledRejection')
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      const { result } = renderHook(() => useCall(async () => { throw new Error('refused') }))
      if (uses) expect(result.current.error).toBeNull()
      await act(async () => { void result.current.run() })
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(unhandled).toHaveBeenCalledTimes(reported)
      expect(result.current.error?.message).toBe('refused')
    } finally {
      process.removeAllListeners('unhandledRejection')
      for (const other of others) process.on('unhandledRejection', other)
    }
  })

  it('keeps the error of another client, or of a screen that is gone, for whoever waits', async () => {
    const refuse: Array<(reason: Error) => void> = []
    const { result, rerender, unmount } = renderHook(({ client }) => useCall(() => new Promise<void>((_resolve, reject) => { refuse.push(reject) }), [client]), { initialProps: { client: 'a' } })
    expect(result.current.error).toBeNull()
    const start = () => {
      let failure!: Promise<unknown>
      act(() => { failure = result.current.run().catch((error: unknown) => error) })
      return failure
    }
    const first = start()
    rerender({ client: 'b' })
    expect(result.current.pending).toBe(false)
    await act(async () => { refuse[0]!(new Error('of a')); expect(isOnScreen(await first)).toBe(false) })
    expect(result.current.error).toBeNull()
    const second = start()
    await act(async () => { refuse[1]!(new Error('of b')); expect(isOnScreen(await second)).toBe(true) })
    const third = start()
    unmount()
    refuse[2]!(new Error('gone'))
    expect(isOnScreen(await third)).toBe(false)
  })
})
