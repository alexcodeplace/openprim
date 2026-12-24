import type { PaymentProblem, WebhookDispatch } from '@openprim/billing'
import { eq } from 'drizzle-orm'
import { getOrderById, order, type OrdersSchema } from '@openprim/commerce-orders'
import type { Querier } from '@openprim/db'
import { system } from '@openprim/util/actor'
import { parseOrderId } from '../charge-key.js'
import { isCheckoutValidationError } from '../errors.js'
import { failCheckout } from '../fail.js'
import { settleCheckout } from '../settle.js'
import type { CheckoutDeps } from '../types.js'

/**
 * Marks an order paid when its payment succeeds, and failed when a payment fails that was on its way, such as a bank debit. After a
 * refused card the order stays open, because the buyer can try again.
 *
 * Money that pays for nothing changes no order: a second payment for one that is paid goes to `onProblem`, and money for one that
 * has ended to `onLatePayment`, or to `onProblem` without that.
 */
export function createSettlementDispatch<S extends OrdersSchema>(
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
    if (await paysForNothing(deps, orderId, event)) return
    await settleCheckout(deps, orderId, event.providerRef, event.amount, event.currency)
  }
}

/** Hands over money that has to go back. When that fails, so does the webhook, and the provider sends it again. */
async function paysForNothing<S extends OrdersSchema>(
  deps: CheckoutDeps<S>, orderId: string, { chargeKey, providerRef, amount, currency }: Omit<PaymentProblem, 'kind' | 'message' | 'paidBy'>,
): Promise<boolean> {
  const db = deps.db as unknown as Querier<OrdersSchema>
  const [now] = await db.select({ status: order.status, managed: order.financeManaged, chargeRef: order.chargeRef }).from(order).where(eq(order.id, orderId))
  if (!now || now.managed || !providerRef) return false
  const report = deps.onProblem ?? (({ message }: PaymentProblem) => { console.error(message) })
  const payment = { chargeKey, providerRef, amount, currency }
  const text = `Payment ${providerRef} (${amount} ${currency} in the smallest unit)`
  if (now.chargeRef && now.chargeRef !== providerRef) {
    // One payment can have two IDs, such as `pi_1` and `ch_1` at Stripe, or an order and a capture at PayPal. Only two payment
    // intents are two payments for certain. `settleCheckout` refuses anything else.
    if (![now.chargeRef, providerRef].every((id) => /^pi_/.test(id))) return false
    await report({ ...payment, kind: 'second_payment', paidBy: now.chargeRef, message: `${text} is a second one for order ${orderId}, which ${now.chargeRef} had paid. Look at both, and send one back` })
    return true
  }
  if (now.status !== 'failed' && now.status !== 'cancelled') return false
  // This one had paid the order before it ended, so it isn't late. Whoever ended the order knows about it.
  if (now.chargeRef) return true
  const ended = deps.onLatePayment && await getOrderById(db, system, orderId)
  if (ended) await deps.onLatePayment?.({ order: ended, providerRef, amount, currency })
  else await report({ ...payment, kind: 'late_payment', message: `${text} came for order ${orderId}, which is ${now.status}. Send it back` })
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
