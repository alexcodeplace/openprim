import { eq } from 'drizzle-orm'
import { fulfillOrder } from '@openprim/commerce-fulfillment'
import {
  getOrderById,
  order as orderTable,
  markPaid,
  lineRefundStates,
  type Order,
  type OrdersSchema,
} from '@openprim/commerce-orders'
import type { PostgresTransaction } from '@openprim/db'
import { FulfillmentIncompleteError, OrderNotChargeableError } from './errors.js'
import type { CheckoutDeps } from './types.js'

/** Ownership is checked under the same row lock as each legacy settlement branch. */
async function assertLegacySettlement<S extends OrdersSchema>(tx: PostgresTransaction<S>, orderId: string): Promise<void> {
  const [row] = await tx.select({ managed: orderTable.financeManaged }).from(orderTable).where(eq(orderTable.id, orderId)).for('update')
  if (!row || row.managed) throw new OrderNotChargeableError(orderId)
}

export async function settleCheckout<S extends OrdersSchema>(
  deps: CheckoutDeps<S>,
  orderId: string,
  providerRef: string,
  providerAmount?: number,
  providerCurrency?: string,
): Promise<Order> {
  // Trust-boundary floor: a webhook-supplied fractional amount must reject with
  // the typed error, never leak a bare BigInt RangeError from the compare below.
  if (providerAmount !== undefined && !Number.isInteger(providerAmount)) {
    throw new OrderNotChargeableError(orderId)
  }

  let paidOrder: Order

  if (providerRef === '') {
    const loaded = await deps.db.transaction(async (tx) => {
      await assertLegacySettlement(tx, orderId)
      const order = await getOrderById(tx as unknown as PostgresTransaction<OrdersSchema>, orderId, {
        isAdmin: true,
      })
      if (!order) {
        throw new OrderNotChargeableError(orderId)
      }
      return order
    })

    if (loaded.status === 'paid') {
      paidOrder = loaded
    } else if (loaded.status === 'charging') {
      return loaded
    } else {
      throw new OrderNotChargeableError(orderId)
    }
  } else {
    paidOrder = await deps.db.transaction(async (tx) => {
      await assertLegacySettlement(tx, orderId)
      const ordersTx = tx as unknown as PostgresTransaction<OrdersSchema>
      if (providerAmount !== undefined || providerCurrency !== undefined) {
        const preOrder = await getOrderById(ordersTx, orderId, { isAdmin: true })
        if (!preOrder) {
          throw new OrderNotChargeableError(orderId)
        }
        if (providerAmount !== undefined && BigInt(providerAmount) < preOrder.total) {
          throw new OrderNotChargeableError(orderId)
        }
        if (providerCurrency !== undefined && providerCurrency.toUpperCase() !== preOrder.currency.toUpperCase()) {
          throw new OrderNotChargeableError(orderId)
        }
      }
      const nowPaid = await markPaid(ordersTx, orderId, providerRef)
      const order = await getOrderById(ordersTx, orderId, { isAdmin: true })
      if (!order) {
        throw new OrderNotChargeableError(orderId)
      }
      // A repeated settlement changes nothing, so the host must not book it again.
      if (nowPaid) await deps.onSettle?.(tx, order)
      return order
    })
  }

  // Nothing is owed any more for lines that were refunded before this late or repeated settlement. A line whose refund is
  // pending or covers a part is reported below, so that it is not forgotten.
  const refunds = await lineRefundStates(deps.db, orderId)
  const owed = paidOrder.lines.filter((line) => refunds.get(line.id) !== 'full')
  if (owed.length === 0 && paidOrder.lines.length > 0) return paidOrder

  const result = await fulfillOrder(deps.fulfillment, { ...paidOrder, lines: owed }, { automatic: true })
  if (result.overall !== 'fulfilled') {
    throw new FulfillmentIncompleteError({
      orderId,
      overall: result.overall === 'unfulfillable' ? 'unfulfillable' : 'partial',
      failures: result.lines
        .filter((line) => line.kind === 'unfulfillable')
        .map((line) => ({ lineId: line.lineId, error: line.error })),
    })
  }

  return paidOrder
}
