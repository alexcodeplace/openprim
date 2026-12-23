import type { WebhookDispatch } from '@openprim/billing'
import { eq } from 'drizzle-orm'
import { getOrderById, order, type OrdersSchema } from '@openprim/commerce-orders'
import type { Querier } from '@openprim/db'
import { parseOrderId } from '../charge-key.js'
import { isCheckoutValidationError } from '../errors.js'
import { failCheckout } from '../fail.js'
import { settleCheckout } from '../settle.js'
import type { CheckoutDeps } from '../types.js'

/**
 * Marks an order paid when its payment succeeds, and failed when a payment fails that was on its way, such as a bank debit. After a
 * refused card the order stays open, because the buyer can try again. Money for an order that has ended goes to `onLatePayment`.
 */
export function makeSettlementDispatch<S extends OrdersSchema>(
  deps: CheckoutDeps<S>,
): WebhookDispatch {
  return async (event) => {
    if (event.kind === 'payment_failed' && event.onItsWay) {
      const orderId = orderIdOf(event.chargeKey)
      if (orderId !== null) await failCheckout(deps, orderId, event.reason)
      return
    }
    if (event.kind !== 'settlement') {
      return
    }
    const orderId = parseOrderId(event.chargeKey)
    if (await isLate(deps, orderId, event)) return
    await settleCheckout(deps, orderId, event.providerRef, event.amount, event.currency)
  }
}

/** Hands over money that came for an order that has ended. Without `onLatePayment` the settlement fails after this, as for any such order. */
async function isLate<S extends OrdersSchema>(
  deps: CheckoutDeps<S>, orderId: string, { providerRef, amount, currency }: { providerRef: string; amount: number; currency: string },
): Promise<boolean> {
  const db = deps.db as unknown as Querier<OrdersSchema>
  const [now] = await db.select({ status: order.status, managed: order.financeManaged }).from(order).where(eq(order.id, orderId))
  if (!now || now.managed || (now.status !== 'failed' && now.status !== 'cancelled')) return false
  const ended = deps.onLatePayment && await getOrderById(db, orderId, { isAdmin: true })
  if (!ended) {
    console.error(`Payment ${providerRef} came for order ${orderId}, which is ${now.status}: ${amount} ${currency} in the smallest unit. Refund it, or pass onLatePayment`)
    return false
  }
  await deps.onLatePayment?.({ order: ended, providerRef, amount, currency })
  return true
}

/** Null for a charge that is not from a checkout. When such a payment fails, there is nothing to do here. */
function orderIdOf(chargeKey: string): string | null {
  try {
    return parseOrderId(chargeKey)
  } catch (error) {
    if (isCheckoutValidationError(error)) return null
    throw error
  }
}
