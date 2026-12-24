import { useState } from 'react'
import type { CatalogFilter, Page, Product, ReadOpts } from '@openprim/commerce-catalog'
import { useList, useLoad, type List, type Loaded, type LoadOptions } from '@openprim/util/react'
import type { CatalogClient } from './client.js'
import { reviveProduct, reviveProductPage } from './revive.js'

/** Who looks at the product, and what your server has loaded already. */
export type ProductOptions = Partial<ReadOpts> & LoadOptions<Product | null>

function useProduct(client: CatalogClient, load: (opts: ReadOpts) => Promise<unknown>, key: string, { initialData, keepData, ...opts }: ProductOptions): Loaded<Product | null> {
  return useLoad(
    async () => {
      const product = await load({ ...opts, audience: opts.audience ?? 'public' })
      return product === null ? null : reviveProduct(product)
    },
    [key, JSON.stringify(opts)],
    { initialData, keepData, client },
  )
}

/** One product by the `slug` in its address. `data` is `null` when there is none. */
export function useProductBySlug(client: CatalogClient, slug: string, options: ProductOptions = {}): Loaded<Product | null> {
  return useProduct(client, (opts) => client.getProductBySlug(slug, opts), slug, options)
}

/** One product by its ID. `data` is `null` when there is none. */
export function useProductById(client: CatalogClient, id: string, options: ProductOptions = {}): Loaded<Product | null> {
  return useProduct(client, (opts) => client.getProductById(id, opts), id, options)
}

export interface ProductList extends List<Product> {
  /** How many there are in all, when the filter has `total: true`. */
  total: number | undefined
}

/** Products, page by page. Another `filter` starts again with the first page. */
export function useProductList(client: CatalogClient, filter: CatalogFilter, options?: LoadOptions<Page<Product>>): ProductList {
  const key = JSON.stringify(filter)
  const [counted, setCounted] = useState({ client, key, total: options?.initialData?.total })
  const list = useList(
    async ({ cursor, signal }) => {
      // One count is enough, so only the first page asks for it.
      const page = reviveProductPage(await client.listProducts(cursor ? { ...filter, cursor, total: undefined } : filter))
      if (!cursor && !signal.aborted) setCounted({ client, key, total: page.total })
      return page
    },
    [key],
    { ...options, client },
  )
  const fits = counted.client === client && (counted.key === key || (options?.keepData && list.loading))
  return Object.assign(list, { total: fits ? counted.total : undefined })
}
