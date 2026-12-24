import { and, eq, inArray } from 'drizzle-orm'
import type { PostgresTransaction } from '@openprim/db'
import { OrderNotChargeableError } from './errors.js'
import { order, type OrdersSchema } from './schema.js'
import { assertUuid } from './types.js'

/**
 * Ends an order that nobody has paid, also one whose payment never started. True if this call did it, so give back then what you held
 * for the order. False if it had ended before, or was paid: nothing changed.
 */
export async function failOrder<S extends OrdersSchema>(
  tx: PostgresTransaction<S>,
  orderId: string,
  reason: string,
): Promise<boolean> {
  assertUuid(orderId, 'orderId')

  const [updated] = await tx
    .update(order)
    .set({ status: 'failed', failureReason: reason, updatedAt: new Date() })
    .where(and(eq(order.id, orderId), inArray(order.status, ['pending', 'charging'])))
    .returning({ id: order.id })
  if (updated) return true

  const [existing] = await tx.select({ id: order.id }).from(order).where(eq(order.id, orderId))
  if (!existing) throw new OrderNotChargeableError(orderId)
  return false
}
