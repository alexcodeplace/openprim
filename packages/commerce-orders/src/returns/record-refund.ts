import { and, eq, max } from 'drizzle-orm'
import type { PostgresTransaction } from '@openprim/db'
import { OrderNotChargeableError, OrderNotFoundError, OrderValidationError } from '../errors.js'
import { order, refundIntent, type OrdersSchema } from '../schema.js'
import { assertUuid } from '../types.js'
import { MADE_ELSEWHERE, recomputeOrderRefundStatus, settleRefundIntentInTx } from './execute-refund.js'

export { MADE_ELSEWHERE }

/**
 * Saves a refund that the provider has made already. It sends no money, and nothing sends it later: the refund is `executed` from
 * the start. Pass `intentId` for a refund of this order and amount that `executeRefund` asked for, also when it was given up as
 * failed. Any other one, such as a refund made on the provider's own site, belongs to the whole order, because nobody said which
 * lines it was for.
 *
 * `providerRef` is the provider's ID of the refund. Returns false when it is saved already. Book it in the same transaction.
 *
 * An order that belongs to a purchase is refused, as in `executeRefund`. Its refunds go through `requestOrderRefund`.
 */
export async function recordRefund<S extends OrdersSchema>(
  tx: PostgresTransaction<S>,
  refund: { orderId: string; providerRef: string; amount: bigint; intentId?: string },
): Promise<boolean> {
  const { orderId, providerRef, amount, intentId } = refund
  assertUuid(orderId, 'orderId')
  if (intentId !== undefined) assertUuid(intentId, 'intentId')
  if (typeof providerRef !== 'string' || providerRef.trim() === '') throw new OrderValidationError('providerRef')
  if (typeof amount !== 'bigint' || amount <= 0n) throw new OrderValidationError('amount')
  // Two calls for the same refund wait here, and the second one sees what the first one saved.
  const [paid] = await tx.select({ chargeRef: order.chargeRef, financeManaged: order.financeManaged }).from(order).where(eq(order.id, orderId)).for('update')
  if (!paid) throw new OrderNotFoundError(orderId)
  if (paid.financeManaged) throw new OrderValidationError('finance')
  if (!paid.chargeRef) throw new OrderNotChargeableError(orderId)

  const [known] = await tx.select({ operationId: refundIntent.operationId }).from(refundIntent)
    .where(and(eq(refundIntent.orderId, orderId), eq(refundIntent.providerRef, providerRef)))
  if (known && (intentId === undefined || !known.operationId?.startsWith(MADE_ELSEWHERE))) return false
  if (intentId !== undefined) {
    const [asked] = await tx.select({ amount: refundIntent.amount, status: refundIntent.status }).from(refundIntent)
      .where(and(eq(refundIntent.id, intentId), eq(refundIntent.orderId, orderId))).for('update')
    if (!asked) throw new OrderValidationError('intentId')
    if (asked.amount !== amount) throw new OrderValidationError('amount')
    if (asked.status !== 'executed') {
      // The provider has it after all.
      if (asked.status === 'failed') await tx.update(refundIntent).set({ status: 'pending' }).where(eq(refundIntent.id, intentId))
      return settleRefundIntentInTx(tx, intentId, orderId, providerRef)
    }
    // Another ID for a refund that is done: the money went out twice, and the second time is saved for the whole order.
    if (known) return false
  }

  const [last] = await tx.select({ seq: max(refundIntent.seq) }).from(refundIntent).where(eq(refundIntent.orderId, orderId))
  const id = crypto.randomUUID()
  await tx.insert(refundIntent).values({
    id, orderId, seq: (last?.seq ?? 0) + 1, amount, status: 'executed', refundKey: `refund:${id}`, providerRef, operationId: `${MADE_ELSEWHERE}${providerRef}`,
  })
  await recomputeOrderRefundStatus(tx, orderId)
  return true
}
