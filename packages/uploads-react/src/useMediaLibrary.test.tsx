import { describe, it, expect, vi } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'
import type { Page } from '@openprim/util/react'
import { useMediaLibrary } from './useMediaLibrary.js'
import type { MediaClient, MediaItem } from './client.js'

const page = (n: number, nextCursor: string | null): Page<MediaItem> => ({
  items: [{ key: `media/${n}`, url: `https://cdn/${n}`, size: 1 }],
  nextCursor,
})

function client(): MediaClient {
  const list = vi
    .fn<MediaClient['list']>()
    .mockResolvedValueOnce(page(1, 'c1'))
    .mockResolvedValueOnce(page(2, null))
  return { upload: async () => page(1, null).items[0]!, list, remove: vi.fn(async () => {}) }
}

describe('useMediaLibrary', () => {
  it('loads first page, then loadMore appends until hasMore is false', async () => {
    const c = client()
    const { result } = renderHook(() => useMediaLibrary(c))
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.items).toHaveLength(1)
    expect(result.current.hasMore).toBe(true)
    await act(async () => { await result.current.loadMore() })
    expect(result.current.items).toHaveLength(2)
    expect(result.current.hasMore).toBe(false)
  })

  it('remove drops the item and calls client.remove', async () => {
    const c = client()
    const { result } = renderHook(() => useMediaLibrary(c))
    await waitFor(() => expect(result.current.items).toHaveLength(1))
    await act(async () => { await result.current.remove('media/1') })
    expect(c.remove).toHaveBeenCalledWith('media/1')
    expect(result.current.items.find((i) => i.key === 'media/1')).toBeUndefined()
  })

  it('keeps a file that could not be deleted, and says why', async () => {
    const remove = vi.fn(async () => { throw new Error('This picture is in use.') })
    const { result } = renderHook(() => useMediaLibrary({ ...client(), remove }))
    await waitFor(() => expect(result.current.items).toHaveLength(1))
    await act(async () => { await expect(result.current.remove('media/1')).rejects.toThrow('in use') })
    expect(result.current.error?.message).toBe('This picture is in use.')
    expect(result.current.items).toHaveLength(1)
    act(() => result.current.reload())
    await waitFor(() => expect(result.current).toMatchObject({ error: null, loading: false }))
  })

  it('takes the first page from the server, and asks for as many as you say', async () => {
    const list = vi.fn(async () => page(2, null))
    const { result } = renderHook(() => useMediaLibrary({ ...client(), list }, { limit: 12, initialData: page(1, 'c1') }))
    expect(result.current).toMatchObject({ items: [{ key: 'media/1' }], loading: false, hasMore: true })
    await act(() => result.current.loadMore())
    expect(list.mock.calls).toEqual([[{ limit: 12, cursor: 'c1' }]])
  })

  it('loadMore called twice before resolve fetches the next page only once (no double-append)', async () => {
    let resolveSecond!: (v: Page<MediaItem>) => void
    const list = vi
      .fn<MediaClient['list']>()
      .mockResolvedValueOnce(page(1, 'c1'))
      .mockImplementationOnce(() => new Promise((res) => { resolveSecond = res }))
    const c: MediaClient = { upload: async () => page(1, null).items[0]!, list, remove: vi.fn(async () => {}) }
    const { result } = renderHook(() => useMediaLibrary(c))
    await waitFor(() => expect(result.current.loading).toBe(false))
    // two near-simultaneous loadMore calls while the page-2 fetch is unresolved
    await act(async () => {
      void result.current.loadMore()
      void result.current.loadMore()
      resolveSecond(page(2, null))
    })
    await waitFor(() => expect(result.current.loadingMore).toBe(false))
    expect(list).toHaveBeenCalledTimes(2) // initial + exactly one loadMore, not three
    expect(result.current.items).toHaveLength(2)
    expect(result.current.hasMore).toBe(false)
  })
})
