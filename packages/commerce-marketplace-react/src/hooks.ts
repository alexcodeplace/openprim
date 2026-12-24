import type { Product } from '@openprim/commerce-catalog'
import { reviveProduct } from '@openprim/commerce-catalog-react'
import type { ProductPatch, Vendor } from '@openprim/commerce-marketplace'
import type { OrderListFilter } from '@openprim/commerce-orders'
import { reviveOrderPage, type VendorOrderView } from '@openprim/commerce-orders-react'
import { useCall, useList, useLoad, type List, type Loaded, type LoadOptions, type Page } from '@openprim/util/react'
import type { ApplyAsVendorWire, CreateVendorProductWire, MarketplaceClient } from './client.js'
import { reviveOptionalVendor, reviveVendor } from './revive.js'

/** While it runs, `pending` is true. When it fails, the call throws, and `error` says why. */
export interface CallState {
  pending: boolean
  error: Error | null
}

/** The shop of the person who is signed in. `data` is `null` before they have one. */
export function useVendorProfile(client: MarketplaceClient, options?: LoadOptions<Vendor | null>): Loaded<Vendor | null> {
  return useLoad(async () => reviveOptionalVendor(await client.getVendorProfile()), [], { ...options, client })
}

/** What the shop has sold, page by page. */
export function useVendorOrders(client: MarketplaceClient, filter: OrderListFilter = {}, options?: LoadOptions<Page<VendorOrderView>>): List<VendorOrderView> {
  return useList(async ({ cursor }) => reviveOrderPage(await client.getVendorOrders(cursor ? { ...filter, cursor } : filter)), [JSON.stringify(filter)], { ...options, client })
}

/** Somebody wants to sell. `apply` gives back the shop, which waits for your approval. */
export function useApplyAsVendor(client: MarketplaceClient): CallState & { apply(input: ApplyAsVendorWire): Promise<Vendor> } {
  const call = useCall(async (input: ApplyAsVendorWire) => reviveVendor(await client.applyAsVendor(input)), [client])
  return { apply: call.run, pending: call.pending, get error() { return call.error } }
}

export function useCreateVendorProduct(client: MarketplaceClient): CallState & { create(input: CreateVendorProductWire): Promise<Product> } {
  const call = useCall(async (input: CreateVendorProductWire) => reviveProduct(await client.createVendorProduct(input)), [client])
  return { create: call.run, pending: call.pending, get error() { return call.error } }
}

export function useUpdateVendorProduct(client: MarketplaceClient): CallState & { update(productId: string, patch: ProductPatch): Promise<Product> } {
  const call = useCall(async (productId: string, patch: ProductPatch) => reviveProduct(await client.updateVendorProduct(productId, patch)), [client])
  return { update: call.run, pending: call.pending, get error() { return call.error } }
}
