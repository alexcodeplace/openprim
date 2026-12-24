import { eq } from 'drizzle-orm'
import { failOrder, getOrderById, order as orderTable, type OrdersSchema } from '@openprim/commerce-orders'
import type { PostgresTransaction } from '@openprim/db'
import { system } from '@openprim/util/actor'
import type { CheckoutDeps } from './types.js'

/**
 * Ends an order whose payment failed after the buyer was done, and runs `onFail`. Only an order that waits for its payment changes. It
 * returns false for any other one, such as an order that is paid, or one of a purchase, which `recordPurchaseOutcome` ends.
 */
export async function failCheckout<S extends OrdersSchema>(deps: Pick<CheckoutDeps<S>, 'db' | 'onFail'>, orderId: string, reason: string): Promise<boolean> {
  return deps.db.transaction((tx) => failInTransaction(deps, tx, orderId, reason))
}

export async function failInTransaction<S extends OrdersSchema>(
  deps: Pick<CheckoutDeps<S>, 'onFail'>, tx: PostgresTransaction<S>, orderId: string, reason: string,
): Promise<boolean> {
  const [row] = await tx.select({ status: orderTable.status, managed: orderTable.financeManaged })
    .from(orderTable).where(eq(orderTable.id, orderId)).for('update')
  if (!row || row.managed || row.status !== 'charging') return false
  const ordersTx = tx as unknown as PostgresTransaction<OrdersSchema>
  await failOrder(ordersTx, orderId, reason)
  const order = await getOrderById(ordersTx, system, orderId)
  if (order) await deps.onFail?.(tx, order)
  return true
}
