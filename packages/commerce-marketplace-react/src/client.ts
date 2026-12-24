import type { Product } from '@openprim/commerce-catalog-react'
import type { ProductPatch } from '@openprim/commerce-marketplace'
import type { OrderListFilter } from '@openprim/commerce-orders-react'

/**
 * Your routes, as the hooks call them. Each gives back the JSON as it is: the hooks check it and turn the dates into `Date` and the
 * amounts into bigint. Your routes read the person from the session, and find the shop of that person themselves.
 */
export interface MarketplaceClient {
  /** The shop, or `null` when this person has none yet. */
  getVendorProfile(): Promise<unknown>
  /** A page of orders of this shop, `{ items, nextCursor }`. */
  getVendorOrders(filter?: OrderListFilter): Promise<unknown>
  applyAsVendor(input: ApplyAsVendorWire): Promise<unknown>
  createVendorProduct(input: CreateVendorProductWire): Promise<unknown>
  /** Your route checks that the product belongs to this shop. */
  updateVendorProduct(productId: string, patch: ProductPatch): Promise<unknown>
}

/** Vendor application wire input — NO ownerUserId (derived from session by host). */
export interface ApplyAsVendorWire { name: string }

/** Product create wire input — NO id (server-minted), NO vendorId (§1.2 IDOR floor). */
export type CreateVendorProductWire = {
  kind: Product['kind']
  slug: string
  title: string
  description?: string
  status?: Product['status']
  media?: Product['media']
  tags?: string[]
  availableFrom?: Date | null
  availableUntil?: Date | null
}
