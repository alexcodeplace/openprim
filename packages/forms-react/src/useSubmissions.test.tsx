import { describe, it, expect, vi } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'
import { HttpError } from '@openprim/util/calls/browser'
import { useSubmissions } from './useSubmissions.js'
import type { SubmissionClient, StoredSubmission } from './seams.js'

function sub(id: string, spam = false): StoredSubmission {
  return { id, formId: 'f1', data: {}, createdAt: '2026-01-01T00:00:00.000Z', spam }
}
function fakeClient(over: Partial<SubmissionClient> = {}): SubmissionClient {
  return { list: vi.fn(async () => ({ items: [sub('a'), sub('b')], nextCursor: null })), delete: vi.fn(async () => {}), ...over }
}

describe('useSubmissions', () => {
  it('loads on mount', async () => {
    const api = fakeClient()
    const { result } = renderHook(() => useSubmissions(api, 'f1'))
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.items.map((i) => i.id)).toEqual(['a', 'b'])
  })
  it('hasMore reflects nextCursor and loadMore appends', async () => {
    const list = vi.fn().mockResolvedValueOnce({ items: [sub('a')], nextCursor: 'c1' }).mockResolvedValueOnce({ items: [sub('b')], nextCursor: null })
    const api = fakeClient({ list })
    const { result } = renderHook(() => useSubmissions(api, 'f1'))
    await waitFor(() => expect(result.current.hasMore).toBe(true))
    await act(async () => { await result.current.loadMore() })
    expect(result.current.items.map((i) => i.id)).toEqual(['a', 'b'])
    expect(result.current.hasMore).toBe(false)
  })
  it('removes a message when the server did, and keeps the error of one that stays', async () => {
    const refused = new HttpError('You may not do this.', 'PERMISSION_DENIED', 403)
    const del = vi.fn().mockRejectedValueOnce(refused).mockResolvedValue(undefined)
    const api = fakeClient({ delete: del })
    const { result } = renderHook(() => useSubmissions(api, 'f1'))
    await waitFor(() => expect(result.current.items.length).toBe(2))
    await act(async () => { await expect(result.current.remove('a')).rejects.toBe(refused) })
    expect(result.current.items.map((i) => i.id)).toEqual(['a', 'b'])
    expect(result.current.error).toBe(refused)
    await act(async () => { await result.current.remove('a') })
    expect(result.current.items.map((i) => i.id)).toEqual(['b'])
    expect(result.current.error).toBeNull()
  })
  it('forgets a failed delete when the list loads again', async () => {
    const client = fakeClient({ delete: async () => { throw new Error('net') } })
    const { result } = renderHook(() => useSubmissions(client, 'f1'))
    await waitFor(() => expect(result.current.items.length).toBe(2))
    expect(result.current.error).toBeNull()
    await act(async () => { void result.current.remove('a') })
    expect(result.current.error?.message).toBe('net')
    act(() => result.current.reload())
    await waitFor(() => expect(result.current).toMatchObject({ error: null, loading: false }))
    expect(result.current.items.length).toBe(2)
  })
  it('starts with what the server has loaded', async () => {
    const list = vi.fn(async () => ({ items: [sub('b')], nextCursor: null }))
    const api = fakeClient({ list })
    const { result } = renderHook(() => useSubmissions(api, 'f1', { initialData: { items: [sub('a')], nextCursor: 'c1' } }))
    expect(result.current).toMatchObject({ loading: false, hasMore: true, items: [{ id: 'a' }] })
    expect(list).not.toHaveBeenCalled()
    await act(async () => { await result.current.loadMore() })
    expect(list).toHaveBeenCalledWith('f1', expect.objectContaining({ cursor: 'c1' }))
  })
  it('captures list error without rejecting; reload retries', async () => {
    const list = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue({ items: [sub('a')], nextCursor: null })
    const api = fakeClient({ list })
    const { result } = renderHook(() => useSubmissions(api, 'f1'))
    await waitFor(() => expect(result.current.error).not.toBeNull())
    act(() => result.current.reload())
    await waitFor(() => expect(result.current.error).toBeNull())
  })
  it('passes includeSpam through to the client', async () => {
    const list = vi.fn(async () => ({ items: [sub('a', true)], nextCursor: null }))
    const api = fakeClient({ list })
    renderHook(() => useSubmissions(api, 'f1', { includeSpam: true }))
    await waitFor(() => expect(list).toHaveBeenCalledWith('f1', expect.objectContaining({ includeSpam: true })))
  })
})
