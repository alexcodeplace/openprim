import type { Querier } from '@openprim/db'
import type { Order, OrderListFilter, OrdersSchema, Page } from '@openprim/commerce-orders'
import { listOrders } from '@openprim/commerce-orders'
import type { Actor } from '@openprim/util/actor'
import { requireVendorForActor } from './authz.js'
import type { MarketplaceDbSchema } from './schema.js'

export async function getVendorOrders(
  q: Querier<MarketplaceDbSchema>,
  actor: Actor,
  filter?: OrderListFilter,
): Promise<Page<Order>> {
  const v = await requireVendorForActor(q, actor)
  // Only what the shop sold: without the user's ID, which would add what they bought themselves, and without what else they may do.
  return listOrders(q as unknown as Querier<OrdersSchema>, { userId: '', capabilities: [], vendorId: v.id }, filter)
}
