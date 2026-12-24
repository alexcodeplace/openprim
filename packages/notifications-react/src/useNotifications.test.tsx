import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'
import { useNotifications } from './useNotifications.js'
import type { NotificationClient } from './client.js'
import type { NotificationRecord } from '@openprim/notifications/inbox'

function rec(id: string, readAt: string | null = null): NotificationRecord {
  return { id, userId: 'me', title: id, createdAt: '2026-01-01T00:00:00.000Z', readAt }
}
function fakeClient(over: Partial<NotificationClient> = {}): NotificationClient {
  return {
    list: vi.fn(async () => ({ items: [rec('a'), rec('b')], nextCursor: null })),
    unreadCount: vi.fn(async () => 2),
    markRead: vi.fn(async () => {}),
    ...over,
  }
}

describe('useNotifications', () => {
  it('loads items + unread on mount', async () => {
    const api = fakeClient()
    const { result } = renderHook(() => useNotifications(api))
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.items.map((i) => i.id)).toEqual(['a', 'b'])
    expect(result.current.unread).toBe(2)
    expect(result.current.error).toBeNull()
  })

  it('captures list error WITHOUT rejecting; reload retries', async () => {
    const list = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue({ items: [rec('a')], nextCursor: null })
    const api = fakeClient({ list, unreadCount: vi.fn(async () => 0) })
    const { result } = renderHook(() => useNotifications(api))
    await waitFor(() => expect(result.current.error).not.toBeNull())
    expect(result.current.loading).toBe(false)
    act(() => result.current.reload())
    // error clears synchronously at reload start — wait on the retried data, not on error
    await waitFor(() => expect(result.current.items.map((i) => i.id)).toEqual(['a']))
    expect(result.current.error).toBeNull()
  })

  it('loadMore appends using nextCursor', async () => {
    const list = vi.fn()
      .mockResolvedValueOnce({ items: [rec('a')], nextCursor: 'c1' })
      .mockResolvedValueOnce({ items: [rec('b')], nextCursor: null })
    const api = fakeClient({ list })
    const { result } = renderHook(() => useNotifications(api))
    await waitFor(() => expect(result.current.items.length).toBe(1))
    await act(async () => { await result.current.loadMore() })
    expect(result.current.items.map((i) => i.id)).toEqual(['a', 'b'])
    expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: 'c1' }))
  })

  it('says why the next page did not come, and tries again', async () => {
    const list = vi.fn<NotificationClient['list']>()
      .mockResolvedValueOnce({ items: [rec('a')], nextCursor: 'c1' })
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ items: [rec('b')], nextCursor: null })
    const api = fakeClient({ list })
    const { result } = renderHook(() => useNotifications(api))
    await waitFor(() => expect(result.current.hasMore).toBe(true))
    await act(async () => { await expect(result.current.loadMore()).rejects.toThrow('offline') })
    expect(result.current).toMatchObject({ items: [{ id: 'a' }], hasMore: true, loadingMore: false })
    expect(result.current.error?.message).toBe('offline')
    await act(() => result.current.loadMore())
    expect(result.current).toMatchObject({ items: [{ id: 'a' }, { id: 'b' }], hasMore: false, error: null })
  })

  it('hasMore reflects nextCursor presence and clears on the last page', async () => {
    const list = vi.fn()
      .mockResolvedValueOnce({ items: [rec('a')], nextCursor: 'c1' })
      .mockResolvedValueOnce({ items: [rec('b')], nextCursor: null })
    const api = fakeClient({ list })
    const { result } = renderHook(() => useNotifications(api))
    await waitFor(() => expect(result.current.hasMore).toBe(true))
    await act(async () => { await result.current.loadMore() })
    expect(result.current.hasMore).toBe(false)
  })

  it('hasMore is false when the first page has no cursor', async () => {
    const api = fakeClient()
    const { result } = renderHook(() => useNotifications(api))
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.hasMore).toBe(false)
  })

  it('markRead is optimistic and rolls back on rejection (awaitable reject)', async () => {
    const markRead = vi.fn().mockRejectedValue(new Error('net'))
    const api = fakeClient({ markRead })
    const { result } = renderHook(() => useNotifications(api))
    await waitFor(() => expect(result.current.unread).toBe(2))
    let rejected = false
    await act(async () => {
      await result.current.markRead(['a']).catch(() => { rejected = true })
    })
    // mutation error-split: markRead REJECTS (awaitable) ...
    expect(rejected).toBe(true)
    // ... AND captures (sets error), not only rejects
    expect(result.current.error).not.toBeNull()
    // rolled back — unread restored, item not stuck-read
    expect(result.current.unread).toBe(2)
  })

  it('keeps the next page that came before markRead failed', async () => {
    let refuse!: (reason: Error) => void
    const client = fakeClient({
      list: vi.fn<NotificationClient['list']>().mockResolvedValueOnce({ items: [rec('a')], nextCursor: 'c1' }).mockResolvedValueOnce({ items: [rec('b')], nextCursor: null }),
      markRead: () => new Promise<void>((_resolve, reject) => { refuse = reject }),
    })
    const { result } = renderHook(() => useNotifications(client))
    await waitFor(() => expect(result.current.hasMore).toBe(true))
    expect(result.current.error).toBeNull()
    act(() => { void result.current.markRead(['a']) })
    await act(() => result.current.loadMore())
    await act(async () => refuse(new Error('net')))
    expect(result.current.items.map(({ id, readAt }) => [id, readAt])).toEqual([['a', null], ['b', null]])
    expect(result.current.error?.message).toBe('net')
  })

  it('shows nothing of the client before, also when it answers later', async () => {
    let late!: (count: number) => void
    const before = fakeClient(), after = fakeClient({ list: async () => ({ items: [rec('c')], nextCursor: null }), unreadCount: async () => 1 })
    const { result, rerender } = renderHook(({ client }) => useNotifications(client), { initialProps: { client: before } })
    await waitFor(() => expect(result.current.unread).toBe(2))
    vi.mocked(before.unreadCount).mockImplementationOnce(() => new Promise<number>((resolve) => { late = resolve }))
    act(() => result.current.reload())
    rerender({ client: after })
    expect(result.current).toMatchObject({ items: [], unread: 0, loading: true })
    await waitFor(() => expect(result.current).toMatchObject({ items: [{ id: 'c' }], unread: 1 }))
    await act(async () => late(9))
    expect(result.current.unread).toBe(1)
  })

  it('counts a notification once in StrictMode', async () => {
    const client = fakeClient()
    const { result } = renderHook(() => useNotifications(client), { wrapper: StrictMode })
    await waitFor(() => expect(result.current.unread).toBe(2))
    await act(async () => { await result.current.markRead(['a']) })
    expect(result.current.unread).toBe(1)
  })

  it('markRead reaches the other hooks with the same client, and only those', async () => {
    const client = fakeClient({ unreadCount: vi.fn(async () => 1).mockResolvedValueOnce(2).mockResolvedValueOnce(2) })
    const other = fakeClient()
    const [one, two, elsewhere] = [client, client, other].map((which) => renderHook(() => useNotifications(which)).result)
    await waitFor(() => { for (const { current } of [one!, two!, elsewhere!]) expect(current.unread).toBe(2) })
    await act(async () => { await one!.current.markRead(['a']) })
    expect(two!.current.unread).toBe(1)
    expect(two!.current.items.map((item) => Boolean(item.readAt))).toEqual([true, false])
    expect(elsewhere!.current.unread).toBe(2)
    expect(other.unreadCount).toHaveBeenCalledTimes(1)
  })

  it('markRead all zeroes unread optimistically on success', async () => {
    const api = fakeClient()
    const { result } = renderHook(() => useNotifications(api))
    await waitFor(() => expect(result.current.unread).toBe(2))
    await act(async () => { await result.current.markRead('all') })
    expect(result.current.unread).toBe(0)
  })

  it('polling OFF by default — no extra list calls over time', async () => {
    vi.useFakeTimers()
    const client = fakeClient()
    renderHook(() => useNotifications(client))
    await vi.advanceTimersByTimeAsync(10_000)
    expect((client.list as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1)
    vi.useRealTimers()
  })

  it('polling opt-in fires on interval and clears on unmount (no leak)', async () => {
    vi.useFakeTimers()
    const client = fakeClient()
    const { unmount } = renderHook(() => useNotifications(client, { pollMs: 1000 }))
    await vi.advanceTimersByTimeAsync(2500)
    const calls = (client.unreadCount as ReturnType<typeof vi.fn>).mock.calls.length
    expect(calls).toBeGreaterThanOrEqual(2)
    unmount()
    await vi.advanceTimersByTimeAsync(5000)
    expect((client.unreadCount as ReturnType<typeof vi.fn>).mock.calls.length).toBe(calls)
    vi.useRealTimers()
  })
})

describe('useNotifications polling', () => {
  const pollMs = 1000

  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  function advance(ms: number) {
    return act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  }

  async function setVisibility(state: DocumentVisibilityState) {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state)
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  }

  /** Mounts with polling on, waits for the first load, then counts only the poll requests. */
  async function mountPolling(initial: { pollMs?: number } = { pollMs }) {
    const unreadCount = vi.fn<NotificationClient['unreadCount']>(async () => 2)
    const client = fakeClient({ unreadCount })
    const hook = renderHook((opts: { pollMs?: number }) => useNotifications(client, opts), { initialProps: initial })
    await advance(0)
    unreadCount.mockClear()
    return { ...hook, unreadCount }
  }

  /** Makes the next request wait until the test answers it. */
  function holdNext(unreadCount: Awaited<ReturnType<typeof mountPolling>>['unreadCount']) {
    let answer!: (count: number) => void
    unreadCount.mockImplementationOnce(() => new Promise<number>((resolve) => { answer = resolve }))
    return async (count: number) => { await act(async () => { answer(count) }) }
  }

  it('asks nothing, and keeps no timer, while the tab is hidden', async () => {
    const { unreadCount } = await mountPolling()
    await setVisibility('hidden')
    await advance(3_600_000)
    expect(unreadCount).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('asks once at once when the tab returns after a poll came due, then every pollMs', async () => {
    const { result, unreadCount } = await mountPolling()
    await setVisibility('hidden')
    await advance(10 * pollMs)
    unreadCount.mockResolvedValue(7)
    await setVisibility('visible')
    expect(unreadCount).toHaveBeenCalledTimes(1)
    expect(result.current.unread).toBe(7)
    await advance(pollMs - 1)
    expect(unreadCount).toHaveBeenCalledTimes(1)
    await advance(1)
    expect(unreadCount).toHaveBeenCalledTimes(2)
    await advance(pollMs)
    expect(unreadCount).toHaveBeenCalledTimes(3)
  })

  it('keeps its schedule when the tab was hidden only between two polls', async () => {
    const { unreadCount } = await mountPolling()
    await advance(200)
    await setVisibility('hidden')
    await advance(200)
    await setVisibility('visible')
    expect(unreadCount).not.toHaveBeenCalled()
    await advance(599)
    expect(unreadCount).not.toHaveBeenCalled()
    await advance(1)
    expect(unreadCount).toHaveBeenCalledTimes(1)
  })

  it('never starts a poll while the last one is unanswered', async () => {
    const { result, unreadCount } = await mountPolling()
    const answer = holdNext(unreadCount)
    await advance(5 * pollMs)
    expect(unreadCount).toHaveBeenCalledTimes(1)
    await setVisibility('hidden')
    await advance(5 * pollMs)
    await setVisibility('visible')
    expect(unreadCount).toHaveBeenCalledTimes(1)
    await answer(9)
    expect(result.current.unread).toBe(9)
    await advance(pollMs)
    expect(unreadCount).toHaveBeenCalledTimes(2)
  })

  it('counts pollMs from the start of a request, not from its answer', async () => {
    const { unreadCount } = await mountPolling()
    const answer = holdNext(unreadCount)
    await advance(pollMs)
    await advance(300)
    await answer(2)
    await advance(699)
    expect(unreadCount).toHaveBeenCalledTimes(1)
    await advance(1)
    expect(unreadCount).toHaveBeenCalledTimes(2)
  })

  it('a changed pollMs drops the old answer and still sends one request at a time', async () => {
    const { result, rerender, unreadCount } = await mountPolling()
    const answer = holdNext(unreadCount)
    await advance(pollMs)
    expect(unreadCount).toHaveBeenCalledTimes(1)
    rerender({ pollMs: 100 })
    await advance(300)
    expect(unreadCount).toHaveBeenCalledTimes(1)
    await answer(99)
    expect(result.current.unread).toBe(2)
    await advance(100)
    expect(unreadCount).toHaveBeenCalledTimes(2)
  })

  it('reports a failed poll and asks again at the next one', async () => {
    const { result, unreadCount } = await mountPolling()
    unreadCount.mockImplementationOnce(() => { throw new Error('offline') })
    await advance(pollMs)
    expect(result.current.error?.message).toBe('offline')
    unreadCount.mockResolvedValue(4)
    await advance(pollMs)
    expect(unreadCount).toHaveBeenCalledTimes(2)
    expect(result.current.unread).toBe(4)
  })

  it('stops for good on unmount, also from a hidden tab', async () => {
    const { unmount, unreadCount } = await mountPolling()
    await setVisibility('hidden')
    await advance(2 * pollMs)
    unmount()
    await setVisibility('visible')
    await advance(5 * pollMs)
    expect(unreadCount).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('polls where there is no document', async () => {
    const { rerender, unmount, unreadCount } = await mountPolling({})
    vi.stubGlobal('document', undefined)
    rerender({ pollMs })
    await advance(2 * pollMs)
    expect(unreadCount).toHaveBeenCalledTimes(2)
    unmount()
    await advance(2 * pollMs)
    expect(unreadCount).toHaveBeenCalledTimes(2)
  })
})
