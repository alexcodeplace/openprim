import type { CatalogFilter, Product, ReadOpts } from '@openprim/commerce-catalog'
import { useList, useLoad, type List, type Loaded, type LoadOptions, type Page } from '@openprim/util/react'
import type { CatalogClient } from './client.js'
import { reviveProduct, reviveProductPage } from './revive.js'

/** Who looks at the product, and what your server has loaded already. */
export type ProductOptions = Partial<ReadOpts> & LoadOptions<Product | null>

function useProduct(load: (opts: ReadOpts) => Promise<unknown>, key: string, { initialData, ...opts }: ProductOptions): Loaded<Product | null> {
  return useLoad(
    async () => {
      const product = await load({ ...opts, audience: opts.audience ?? 'public' })
      return product === null ? null : reviveProduct(product)
    },
    [key, JSON.stringify(opts)],
    { initialData },
  )
}

/** One product by the `slug` in its address. `data` is `null` when there is none. */
export function useProductBySlug(client: CatalogClient, slug: string, options: ProductOptions = {}): Loaded<Product | null> {
  return useProduct((opts) => client.getProductBySlug(slug, opts), slug, options)
}

/** One product by its ID. `data` is `null` when there is none. */
export function useProductById(client: CatalogClient, id: string, options: ProductOptions = {}): Loaded<Product | null> {
  return useProduct((opts) => client.getProductById(id, opts), id, options)
}

/** Products, page by page. Another `filter` starts again with the first page. */
export function useProductList(client: CatalogClient, filter: CatalogFilter, options?: LoadOptions<Page<Product>>): List<Product> {
  return useList(async ({ cursor }) => reviveProductPage(await client.listProducts(cursor ? { ...filter, cursor } : filter)), [JSON.stringify(filter)], options)
}
