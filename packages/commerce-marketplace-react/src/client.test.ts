import type { Product, ProductInput } from '@openprim/commerce-catalog'
import type { OrderListFilter } from '@openprim/commerce-orders'
import { expectTypeOf, it } from 'vitest'
import type { CreateVendorProductWire, MarketplaceClient } from './client.js'
import type { useCreateVendorProduct } from './hooks.js'

// `pnpm typecheck` fails here when a server package changes what it takes or answers.
it('has the types of the server packages', () => {
  expectTypeOf<CreateVendorProductWire>().toEqualTypeOf<Omit<ProductInput, 'id' | 'vendorId'>>()
  expectTypeOf<Parameters<MarketplaceClient['getVendorOrders']>[0]>().toEqualTypeOf<OrderListFilter | undefined>()
  expectTypeOf<Awaited<ReturnType<ReturnType<typeof useCreateVendorProduct>['create']>>>().toEqualTypeOf<Product>()
})
