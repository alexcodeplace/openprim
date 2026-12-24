import type { CatalogFilter, ReadOpts } from '@openprim/commerce-catalog'

/**
 * How the hooks reach your server. Each call asks one of your routes and returns the parsed JSON as it is: the hooks check it and turn
 * the dates into `Date` and the prices into bigint. The routes decide which products a visitor can see.
 */
export interface CatalogClient {
  /** A product, or null when there is none. */
  getProductBySlug(slug: string, opts: ReadOpts): Promise<unknown>
  /** A product, or null when there is none. */
  getProductById(id: string, opts: ReadOpts): Promise<unknown>
  /** A page of products, `{ items, nextCursor }`. `cursor` is the `nextCursor` of the page before, and missing for the first one. */
  listProducts(filter: CatalogFilter & { cursor?: string }): Promise<unknown>
}
