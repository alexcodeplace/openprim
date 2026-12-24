import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { OrderListFilter } from '@openprim/commerce-orders'
import type { MarketplaceClient } from './client.js'
import { isMarketplaceWireError } from './errors.js'
import { useApplyAsVendor, useCreateVendorProduct, useUpdateVendorProduct, useVendorOrders, useVendorProfile } from './hooks.js'

/** Each as `response.json()` gives it. */
const shop = (name = 'Acme') => ({
  id: 'v1', ownerUserId: 'u1', name, status: 'pending', commissionBps: 1000, createdAt: '2026-06-01T12:00:00.000Z', updatedAt: '2026-06-02T12:00:00.000Z',
})
const product = (id: string) => ({
  id, kind: 'physical', vendorId: 'v1', slug: 'tee', title: 'Tee', status: 'active', media: [], tags: [], availableFrom: null, availableUntil: null,
  createdAt: '2026-06-01T12:00:00.000Z', updatedAt: '2026-06-02T12:00:00.000Z', variants: [],
})
/** A sale does not say who bought it. */
const sale = (id: string) => ({
  id, status: 'paid', currency: 'USD', priceMode: 'exclusive', subtotal: '1000', shipping: '0', tax: '90', discount: '0', total: '1090',
  lines: [], splits: [], fulfillmentState: { steps: {} },
})
const client = (calls: Partial<MarketplaceClient>): MarketplaceClient => ({
  getVendorProfile: async () => null,
  getVendorOrders: async () => ({ items: [], nextCursor: null }),
  applyAsVendor: async ({ name }) => shop(name),
  createVendorProduct: async () => product('p1'),
  updateVendorProduct: async (id) => product(id),
  ...calls,
})

describe('useVendorProfile', () => {
  it('has null before there is a shop, and the shop after that', async () => {
    const getVendorProfile = vi.fn<() => Promise<unknown>>().mockResolvedValueOnce(null).mockResolvedValueOnce(shop()).mockResolvedValueOnce({ error: { code: 'INTERNAL' } })
    const api = client({ getVendorProfile })
    const { result } = renderHook(() => useVendorProfile(api))
    await waitFor(() => expect(result.current).toMatchObject({ data: null, loading: false, error: null }))
    act(() => result.current.reload())
    await waitFor(() => expect(result.current.data?.createdAt).toEqual(new Date('2026-06-01T12:00:00Z')))
    act(() => result.current.reload())
    await waitFor(() => expect(isMarketplaceWireError(result.current.error)).toBe(true))
  })

  it('takes what the server has loaded', () => {
    const getVendorProfile = vi.fn()
    const api = client({ getVendorProfile })
    const { result } = renderHook(() => useVendorProfile(api, { initialData: null }))
    expect(result.current).toMatchObject({ data: null, loading: false })
    expect(getVendorProfile).not.toHaveBeenCalled()
  })
})

describe('useVendorOrders', () => {
  it('loads the sales page by page, and starts again with another filter', async () => {
    const getVendorOrders = vi.fn(async (filter?: OrderListFilter) => (filter?.cursor ? { items: [sale('b')], nextCursor: null } : { items: [sale('a')], nextCursor: 'after-a' }))
    const api = client({ getVendorOrders })
    const { result, rerender } = renderHook(({ filter }) => useVendorOrders(api, filter), { initialProps: { filter: undefined as OrderListFilter | undefined } })
    await waitFor(() => expect(result.current.items[0]?.total).toBe(1090n))
    await act(() => result.current.loadMore())
    expect(result.current.items.map(({ id }) => id)).toEqual(['a', 'b'])
    expect(result.current.hasMore).toBe(false)
    rerender({ filter: { status: 'paid' } })
    await waitFor(() => expect(result.current).toMatchObject({ hasMore: true, loading: false }))
    expect(getVendorOrders.mock.calls).toEqual([[{}], [{ cursor: 'after-a' }], [{ status: 'paid' }]])
  })
})

describe('what a seller changes', () => {
  it('gives back what the server saved', async () => {
    const calls = client({ applyAsVendor: vi.fn(async () => shop('Vendor Nine')), createVendorProduct: vi.fn(async () => product('p9')), updateVendorProduct: vi.fn(async () => product('p9')) })
    const { result } = renderHook(() => ({ apply: useApplyAsVendor(calls), create: useCreateVendorProduct(calls), update: useUpdateVendorProduct(calls) }))
    await act(async () => {
      await expect(result.current.apply.apply({ name: 'Vendor Nine' })).resolves.toMatchObject({ name: 'Vendor Nine', createdAt: new Date('2026-06-01T12:00:00Z') })
      await expect(result.current.create.create({ kind: 'physical', slug: 'tee', title: 'Tee' })).resolves.toMatchObject({ id: 'p9' })
      await expect(result.current.update.update('p9', { title: 'Tee' })).resolves.toMatchObject({ id: 'p9' })
    })
    expect(calls.applyAsVendor).toHaveBeenCalledWith({ name: 'Vendor Nine' })
    expect(calls.createVendorProduct).toHaveBeenCalledWith({ kind: 'physical', slug: 'tee', title: 'Tee' })
    expect(calls.updateVendorProduct).toHaveBeenCalledWith('p9', { title: 'Tee' })
  })

  it('waits, throws and says why, and nobody has to catch it', async () => {
    let refuse!: (error: Error) => void
    const applyAsVendor = vi.fn(() => new Promise((_resolve, reject) => { refuse = reject }))
    const api = client({ applyAsVendor })
    const { result } = renderHook(() => useApplyAsVendor(api))
    act(() => { void result.current.apply({ name: 'Acme' }) })
    expect(result.current).toMatchObject({ pending: true, error: null })
    await act(async () => refuse(new Error('You have a shop already.')))
    expect(result.current.pending).toBe(false)
    expect(result.current.error?.message).toBe('You have a shop already.')
    act(() => { void result.current.apply({ name: 'Acme' }) })
    expect(result.current.error).toBeNull()
  })
})
