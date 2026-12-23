import { and, eq } from 'drizzle-orm'
import type { PostgresTransaction } from '@openprim/db'
import { OrderNotChargeableError } from './errors.js'
import { order, type OrdersSchema } from './schema.js'
import { assertUuid, type OrderStatus } from './types.js'

/** Paid orders that are further along, or have a refund that must stay visible. */
const KEEP: ReadonlySet<OrderStatus> = new Set(['fulfilled', 'completed', 'partially_refunded', 'refunded'])

/**
 * Marks a paid order as fulfilled, once everything in it was sent. True if this call did it. An order with a refund keeps its
 * status and the call returns false, because `fulfilled` would hide the refund.
 */
export async function markFulfilled<S extends OrdersSchema>(tx: PostgresTransaction<S>, orderId: string): Promise<boolean> {
  assertUuid(orderId, 'orderId')
  const [updated] = await tx.update(order).set({ status: 'fulfilled', updatedAt: new Date() })
    .where(and(eq(order.id, orderId), eq(order.status, 'paid'))).returning({ id: order.id })
  if (updated) return true
  const [existing] = await tx.select({ status: order.status }).from(order).where(eq(order.id, orderId))
  if (existing && KEEP.has(existing.status)) return false
  throw new OrderNotChargeableError(orderId)
}
