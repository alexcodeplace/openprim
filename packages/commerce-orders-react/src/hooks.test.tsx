import { act, renderHook, waitFor } from '@testing-library/react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { OrderListFilter } from '@openprim/commerce-orders'
import type { OrdersClient, OrderView } from './client.js'
import { isOrderWireError } from './errors.js'
import { useOrder, useOrderList } from './hooks.js'

const order = (id: string): OrderView => ({
  id, buyerRef: { userId: 'u1' }, status: 'paid', currency: 'USD', priceMode: 'exclusive', shipping: 0n, subtotal: 1000n, tax: 90n, discount: 0n,
  total: 1090n, lines: [], splits: [], fulfillmentState: { steps: {} }, createdAt: new Date('2026-07-01T10:00:00Z'), paidAt: null,
})
/** What `response.json()` gives for it. */
const wire = (value: unknown): unknown => JSON.parse(JSON.stringify(value, (_key, item: unknown) => (typeof item === 'bigint' ? item.toString() : item)))
const client = (calls: Partial<OrdersClient>): OrdersClient => ({ getOrderById: async () => null, listOrders: async () => ({ items: [], nextCursor: null }), ...calls })

describe('useOrder', () => {
  it('loads the order, with dates and amounts, and again for another ID', async () => {
    const getOrderById = vi.fn(async (id: string) => wire(order(id)))
    const api = client({ getOrderById })
    const { result, rerender } = renderHook(({ id }) => useOrder(api, id), { initialProps: { id: 'o1' } })
    expect(result.current).toMatchObject({ data: undefined, loading: true })
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.data).toEqual(order('o1'))
    rerender({ id: 'o2' })
    await waitFor(() => expect(result.current.data?.id).toBe('o2'))
    expect(getOrderById.mock.calls).toEqual([['o1'], ['o2']])
  })

  it('has null for an order of somebody else, and an error for an answer that is no order', async () => {
    const getOrderById = vi.fn<() => Promise<unknown>>().mockResolvedValueOnce(null).mockResolvedValueOnce({ error: { code: 'INTERNAL' } }).mockRejectedValueOnce(new Error('offline'))
    const api = client({ getOrderById })
    const { result } = renderHook(() => useOrder(api, 'o1'))
    await waitFor(() => expect(result.current).toMatchObject({ data: null, loading: false, error: null }))
    act(() => result.current.reload())
    await waitFor(() => expect(isOrderWireError(result.current.error)).toBe(true))
    act(() => result.current.reload())
    await waitFor(() => expect(result.current.error?.message).toBe('offline'))
  })
})

describe('useOrderList', () => {
  it('loads page by page, and starts again with another filter', async () => {
    const listOrders = vi.fn(async (filter?: OrderListFilter) => wire(filter?.cursor ? { items: [order('b')], nextCursor: null } : { items: [order('a')], nextCursor: 'after-a' }))
    const api = client({ listOrders })
    const { result, rerender } = renderHook(({ filter }) => useOrderList(api, filter), { initialProps: { filter: { status: 'paid' } as OrderListFilter } })
    await waitFor(() => expect(result.current.items).toEqual([order('a')]))
    await act(() => result.current.loadMore())
    expect(result.current.items).toEqual([order('a'), order('b')])
    expect(result.current.hasMore).toBe(false)
    rerender({ filter: { status: 'paid' } })
    expect(listOrders.mock.calls).toEqual([[{ status: 'paid' }], [{ status: 'paid', cursor: 'after-a' }]])
    rerender({ filter: { status: 'pending' } })
    await waitFor(() => expect(result.current).toMatchObject({ hasMore: true, loading: false }))
    expect(listOrders).toHaveBeenLastCalledWith({ status: 'pending' })
  })

  it('has what the server loaded in the first HTML', () => {
    const calls = client({ getOrderById: vi.fn(), listOrders: vi.fn() })
    function Orders() {
      const { items } = useOrderList(calls, {}, { initialData: { items: [order('a')], nextCursor: null } })
      const { data } = useOrder(calls, 'b', { initialData: order('b') })
      return <p>{[...items, data].map((each) => each?.id).join(', ')}</p>
    }
    expect(renderToStaticMarkup(<Orders />)).toBe('<p>a, b</p>')
    expect(calls.getOrderById).not.toHaveBeenCalled()
    expect(calls.listOrders).not.toHaveBeenCalled()
  })
})
