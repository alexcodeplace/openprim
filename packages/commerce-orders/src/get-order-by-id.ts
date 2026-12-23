import { eq } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import {
  assembleOrder,
  buyerOrder,
  loadOrderChildren,
  rowToBuyerRef,
  vendorOrder,
} from './order-assembly.js'
import { order, type OrdersSchema } from './schema.js'
import { assertUuid, type Actor, type StoredOrder } from './types.js'

export async function getOrderById<S extends OrdersSchema>(
  q: Querier<S>,
  id: string,
  actor: Actor,
): Promise<StoredOrder | null> {
  assertUuid(id, 'orderId')

  const [row] = await q.select().from(order).where(eq(order.id, id))
  if (!row) {
    return null
  }

  const buyerRef = rowToBuyerRef(row)

  // Fast-path entitlement checks that need no child rows — eliminates timing oracle for
  // non-entitled requests (a non-owner UUID probe incurs only one query, not four).
  if (actor.isAdmin === true) {
    const { lines, splits, steps } = await loadOrderChildren(q, id)
    return assembleOrder(row, lines, splits, steps)
  }
  if (actor.userId !== undefined && 'userId' in buyerRef && buyerRef.userId === actor.userId) {
    const { lines, splits, steps } = await loadOrderChildren(q, id)
    return buyerOrder(assembleOrder(row, lines, splits, steps), actor.vendorId)
  }

  // Vendor entitlement requires line data; load children only now.
  if (actor.vendorId !== undefined) {
    const { lines, splits, steps } = await loadOrderChildren(q, id)
    if (lines.some((line) => line.vendorId === actor.vendorId)) {
      return vendorOrder(assembleOrder(row, lines, splits, steps), actor.vendorId)
    }
  }

  return null
}
