import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { RatingAggregate } from '@openprim/commerce-reviews'
import type { ReviewListOpts, ReviewsClient } from './client.js'
import { isNotPurchasedError, isReviewWireError } from './errors.js'
import { useRatingAggregate, useReviewList, useSubmitReview } from './hooks.js'

/** A review as `response.json()` gives it. */
const wire = (id: string) => ({
  id, productId: 'p1', vendorId: null, rating: 5, body: 'Great', status: 'approved', vendorReply: null,
  createdAt: '2026-06-25T10:00:00.000Z', updatedAt: '2026-06-25T10:00:00.000Z',
})
const stars: RatingAggregate = { productId: 'p1', avg: 4, count: 3, distribution: { 1: 0, 2: 0, 3: 1, 4: 1, 5: 1 } }
const client = (calls: Partial<ReviewsClient>): ReviewsClient => ({
  listReviews: async () => ({ items: [], nextCursor: null }),
  getRatingAggregate: async () => stars,
  submitReview: async () => wire('r1'),
  ...calls,
})

describe('useReviewList', () => {
  it('loads page by page, with dates, and starts again for another product', async () => {
    const listReviews = vi.fn(async (_productId: string, opts: ReviewListOpts = {}) => (opts.cursor ? { items: [wire('b')], nextCursor: null } : { items: [wire('a')], nextCursor: 'after-a' }))
    const api = client({ listReviews })
    const { result, rerender } = renderHook(({ productId }) => useReviewList(api, productId, { limit: 1 }), { initialProps: { productId: 'p1' } })
    await waitFor(() => expect(result.current.items[0]?.createdAt).toEqual(new Date('2026-06-25T10:00:00Z')))
    await act(() => result.current.loadMore())
    expect(result.current.items.map(({ id }) => id)).toEqual(['a', 'b'])
    expect(result.current.hasMore).toBe(false)
    rerender({ productId: 'p2' })
    await waitFor(() => expect(result.current).toMatchObject({ hasMore: true, loading: false }))
    expect(listReviews.mock.calls).toEqual([['p1', { limit: 1 }], ['p1', { limit: 1, cursor: 'after-a' }], ['p2', { limit: 1 }]])
  })

  it('takes the first page from the server, and says why it could not load again', async () => {
    const listReviews = vi.fn(async () => ({ error: { code: 'INTERNAL' } }))
    const api = client({ listReviews: async () => ({ items: [wire('a')], nextCursor: null }) })
    const { result: first } = renderHook(() => useReviewList(api, 'p1'))
    await waitFor(() => expect(first.current.items).toHaveLength(1))
    const initialData = { items: first.current.items, nextCursor: null }
    const api2 = client({ listReviews })
    const { result } = renderHook(() => useReviewList(api2, 'p1', { initialData }))
    expect(result.current).toMatchObject({ items: initialData.items, loading: false })
    expect(listReviews).not.toHaveBeenCalled()
    act(() => result.current.reload())
    await waitFor(() => expect(isReviewWireError(result.current.error)).toBe(true))
    expect(result.current.items).toEqual(initialData.items)
  })
})

describe('useRatingAggregate', () => {
  it('loads the stars of a product, or takes them from the server', async () => {
    const getRatingAggregate = vi.fn(async (productId: string) => ({ ...stars, productId }))
    const api = client({ getRatingAggregate })
    const { result, rerender } = renderHook(({ productId }) => useRatingAggregate(api, productId, { initialData: stars }), { initialProps: { productId: 'p1' } })
    expect(result.current).toMatchObject({ data: stars, loading: false })
    expect(getRatingAggregate).not.toHaveBeenCalled()
    rerender({ productId: 'p2' })
    await waitFor(() => expect(result.current.data?.productId).toBe('p2'))
  })
})

describe('useSubmitReview', () => {
  const review = { productId: 'p1', purchaseId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', rating: 5 }

  it('waits, and gives back what the server saved', async () => {
    let answer!: (review: unknown) => void
    const submitReview = vi.fn(() => new Promise((resolve) => { answer = resolve }))
    const api = client({ submitReview })
    const { result } = renderHook(() => useSubmitReview(api))
    let saved!: Promise<unknown>
    act(() => { saved = result.current.submit(review) })
    expect(result.current.pending).toBe(true)
    await act(async () => answer(wire('r9')))
    await expect(saved).resolves.toMatchObject({ id: 'r9', createdAt: new Date('2026-06-25T10:00:00Z') })
    expect(result.current).toMatchObject({ pending: false, error: null })
    expect(submitReview).toHaveBeenCalledExactlyOnceWith(review)
  })

  it('throws and says why, and nobody has to catch it', async () => {
    const refused = Object.assign(new Error('Only buyers can review this.'), { name: 'NotPurchasedError', code: 'NOT_PURCHASED' })
    const api = client({ submitReview: async () => { throw refused } })
    const { result } = renderHook(() => useSubmitReview(api))
    await act(async () => { await expect(result.current.submit(review)).rejects.toBe(refused) })
    expect(isNotPurchasedError(result.current.error)).toBe(true)
    // Without a handler. Vitest fails when an error stays unhandled.
    await act(async () => { void result.current.submit(review) })
    expect(result.current).toMatchObject({ pending: false, error: refused })
  })
})
