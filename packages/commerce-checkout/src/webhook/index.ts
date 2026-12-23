import type { WebhookDispatch } from '@openprim/billing'
import { parseOrderId } from '../charge-key.js'
import { isCheckoutValidationError } from '../errors.js'
import { failCheckout } from '../fail.js'
import { settleCheckout } from '../settle.js'
import type { CheckoutDeps } from '../types.js'
import type { OrdersSchema } from '@openprim/commerce-orders'

/**
 * Marks an order paid when its payment succeeds, and failed when a payment fails that was on its way, such as a bank debit. After a
 * refused card the order stays open, because the buyer can try again.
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
    await settleCheckout(deps, orderId, event.providerRef, event.amount, event.currency)
  }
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
