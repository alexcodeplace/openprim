import { and, eq, inArray } from 'drizzle-orm'
import type { PostgresTransaction } from '@openprim/db'
import { OrderChargeConflictError, OrderNotChargeableError } from './errors.js'
import { order, type OrdersSchema } from './schema.js'
import { assertUuid } from './types.js'

/**
 * Marks an order as paid, also one whose payment you never started, such as a bank transfer. True if this call did it, and false if the
 * same payment had done so before. Money for an order that has ended, or that another payment had paid, throws: it has to go back.
 */
export async function markPaid<S extends OrdersSchema>(
  tx: PostgresTransaction<S>,
  orderId: string,
  chargeRef: string,
): Promise<boolean> {
  assertUuid(orderId, 'orderId')

  const now = new Date()
  const [updated] = await tx
    .update(order)
    .set({ status: 'paid', chargeRef, paidAt: now, updatedAt: now })
    .where(and(eq(order.id, orderId), inArray(order.status, ['pending', 'charging'])))
    .returning({ id: order.id })

  if (updated) {
    return true
  }

  const [existing] = await tx.select().from(order).where(eq(order.id, orderId))

  if (!existing) {
    throw new OrderNotChargeableError(orderId)
  }

  // A chargeRef is written exactly once (by the UPDATE above), so a non-null
  // ref disambiguates regardless of how far the order has since progressed
  // (div 8): matching ref ⇒ this settlement already won — idempotent even on
  // refunded/fulfilled/completed (providers redeliver settlement events for
  // days; throwing here turns a post-refund redelivery into a retry loop);
  // different ref ⇒ two charges hit one order — a money anomaly.
  if (existing.chargeRef !== null && existing.chargeRef !== '') {
    if (existing.chargeRef === chargeRef) {
      return false
    }
    throw new OrderChargeConflictError({
      orderId,
      existingChargeRef: existing.chargeRef,
      attemptedChargeRef: chargeRef,
    })
  }

  throw new OrderNotChargeableError(orderId)
}
