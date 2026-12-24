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
  /** What `listProducts` of `@openprim/commerce-catalog` gives, `{ items, nextCursor }`. */
  listProducts(filter: CatalogFilter): Promise<unknown>
}
