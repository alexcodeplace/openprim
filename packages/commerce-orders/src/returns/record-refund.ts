import { and, eq, max } from 'drizzle-orm'
import type { PostgresTransaction } from '@openprim/db'
import { OrderNotChargeableError, OrderNotFoundError, OrderValidationError } from '../errors.js'
import { order, refundIntent, type OrdersSchema } from '../schema.js'
import { assertUuid } from '../types.js'
import { recomputeOrderRefundStatus, settleRefundIntentInTx } from './execute-refund.js'

/** The `operationId` of a refund that nobody asked for with `executeRefund` starts with this. */
export const MADE_ELSEWHERE = 'made-elsewhere:'

/**
 * Saves a refund that the provider has made already. It sends no money, and nothing sends it later: the refund is `executed` from
 * the start. Pass `intentId` for a refund that `executeRefund` asked for. Any other one, such as a refund made on the provider's
 * own site, belongs to the whole order, because nobody said which lines it was for.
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
  // Two calls for the same refund wait here, and the second one sees what the first one saved.
  const [paid] = await tx.select({ chargeRef: order.chargeRef, financeManaged: order.financeManaged }).from(order).where(eq(order.id, orderId)).for('update')
  if (!paid) throw new OrderNotFoundError(orderId)
  if (paid.financeManaged) throw new OrderValidationError('finance')
  if (!paid.chargeRef) throw new OrderNotChargeableError(orderId)

  const [known] = await tx.select({ id: refundIntent.id }).from(refundIntent)
    .where(and(eq(refundIntent.orderId, orderId), eq(refundIntent.providerRef, providerRef)))
  if (known) return false
  if (intentId !== undefined) return settleRefundIntentInTx(tx, intentId, orderId, providerRef)

  const [last] = await tx.select({ seq: max(refundIntent.seq) }).from(refundIntent).where(eq(refundIntent.orderId, orderId))
  const id = crypto.randomUUID()
  await tx.insert(refundIntent).values({
    id, orderId, seq: (last?.seq ?? 0) + 1, amount, status: 'executed', refundKey: `refund:${id}`, providerRef, operationId: `${MADE_ELSEWHERE}${providerRef}`,
  })
  await recomputeOrderRefundStatus(tx, orderId)
  return true
}
