import { act, renderHook, waitFor } from '@testing-library/react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { CatalogFilter, Product } from '@openprim/commerce-catalog'
import type { CatalogClient } from './client.js'
import { isProductWireError } from './errors.js'
import { useProductById, useProductBySlug, useProductList, type ProductOptions } from './hooks.js'

const product = (id: string): Product => ({
  id, kind: 'physical', vendorId: null, slug: id, title: `Product ${id}`, status: 'active', media: [], tags: [],
  availableUntil: new Date('2026-12-31T23:00:00Z'), createdAt: new Date('2026-06-01T12:00:00Z'), updatedAt: new Date('2026-06-02T12:00:00Z'),
  variants: [{ id: 'v1', productId: id, sku: 'tee-m', status: 'active', attributes: {}, prices: [{ currency: 'EUR', amount: 1999n, priceMode: 'inclusive' }] }],
})
/** What `response.json()` gives for it. */
const wire = (value: unknown): unknown => JSON.parse(JSON.stringify(value, (_key, item: unknown) => (typeof item === 'bigint' ? item.toString() : item)))
const client = (calls: Partial<CatalogClient> = {}): CatalogClient => ({
  getProductBySlug: async () => null,
  getProductById: async () => null,
  listProducts: async () => ({ items: [], nextCursor: null }),
  ...calls,
})

describe.each([['useProductBySlug', useProductBySlug, 'getProductBySlug'], ['useProductById', useProductById, 'getProductById']] as const)('%s', (_name, useProduct, call) => {
  it('loads the product, with dates and prices', async () => {
    const load = vi.fn(async (key: string) => wire(product(key)))
    const api = client({ [call]: load })
    const { result } = renderHook(() => useProduct(api, 'tee'))
    expect(result.current).toMatchObject({ data: undefined, loading: true })
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.data).toEqual(product('tee'))
    expect(load).toHaveBeenCalledExactlyOnceWith('tee', { audience: 'public' })
  })

  it('has null for a product that is not there, and an error for an answer that is no product', async () => {
    const load = vi.fn<() => Promise<unknown>>().mockResolvedValueOnce(null).mockResolvedValueOnce({ error: { code: 'INTERNAL' } })
    const api = client({ [call]: load })
    const { result } = renderHook(() => useProduct(api, 'ghost'))
    await waitFor(() => expect(result.current).toMatchObject({ data: null, loading: false, error: null }))
    act(() => result.current.reload())
    await waitFor(() => expect(isProductWireError(result.current.error)).toBe(true))
  })

  it('loads again for another product and another visitor, and not for a new object with the same options', async () => {
    const load = vi.fn(async (key: string) => wire(product(key)))
    const shop = client({ [call]: load })
    const { result, rerender } = renderHook(({ key, options }) => useProduct(shop, key, options), {
      initialProps: { key: 'tee', options: { initialData: product('tee') } as ProductOptions },
    })
    expect(result.current).toMatchObject({ data: { id: 'tee' }, loading: false })
    rerender({ key: 'tee', options: { initialData: product('tee') } })
    expect(load).not.toHaveBeenCalled()
    rerender({ key: 'mug', options: {} })
    await waitFor(() => expect(result.current.data?.id).toBe('mug'))
    for (const options of [{ audience: 'admin' }, { audience: 'admin', vendorId: 'v1' }, { audience: 'admin', vendorId: 'v1', now: new Date('2026-02-02T00:00:00Z') }] as const) {
      rerender({ key: 'mug', options })
      await waitFor(() => expect(load).toHaveBeenLastCalledWith('mug', options))
    }
    expect(load).toHaveBeenCalledTimes(4)
  })
})

describe('useProductList', () => {
  const filter: CatalogFilter = { audience: 'public', category: 'shirts' }

  it('loads page by page, and starts again with another filter', async () => {
    const listProducts = vi.fn(async ({ cursor }: CatalogFilter) => wire(cursor ? { items: [product('b')], nextCursor: null } : { items: [product('a')], nextCursor: 'after-a' }))
    const api = client({ listProducts })
    const { result, rerender } = renderHook(({ filter }) => useProductList(api, filter), { initialProps: { filter } })
    await waitFor(() => expect(result.current.items).toEqual([product('a')]))
    await act(() => result.current.loadMore())
    expect(result.current.items).toEqual([product('a'), product('b')])
    expect(result.current.hasMore).toBe(false)
    rerender({ filter: { ...filter } })
    expect(listProducts.mock.calls).toEqual([[filter], [{ ...filter, cursor: 'after-a' }]])
    rerender({ filter: { ...filter, category: 'mugs' } })
    await waitFor(() => expect(result.current).toMatchObject({ hasMore: true, loading: false }))
    expect(listProducts).toHaveBeenLastCalledWith({ ...filter, category: 'mugs' })
  })

  it('says how many there are, and has them counted once', async () => {
    const listProducts = vi.fn(async ({ cursor, total }: CatalogFilter) => ({ items: [], nextCursor: cursor ? null : 'more', ...(total ? { total: 42 } : {}) }))
    const api = client({ listProducts })
    const { result } = renderHook(() => useProductList(api, { ...filter, total: true }))
    await waitFor(() => expect(result.current).toMatchObject({ total: 42, hasMore: true }))
    await act(() => result.current.loadMore())
    expect(result.current).toMatchObject({ total: 42, hasMore: false })
    expect(listProducts.mock.calls).toEqual([[{ ...filter, total: true }], [{ ...filter, cursor: 'more' }]])
  })

  it('has what the server loaded in the first HTML', () => {
    const listProducts = vi.fn(async () => null)
    function Products() {
      const { items } = useProductList(client({ listProducts }), filter, { initialData: { items: [product('a')], nextCursor: null } })
      const { data } = useProductBySlug(client(), 'b', { initialData: product('b') })
      return <p>{[...items, data].map((each) => each?.title).join(', ')}</p>
    }
    expect(renderToStaticMarkup(<Products />)).toBe('<p>Product a, Product b</p>')
    expect(listProducts).not.toHaveBeenCalled()
  })
})
