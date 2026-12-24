import { eq } from 'drizzle-orm'
import { failOrder, getOrderById, order as orderTable, type OrdersSchema } from '@openprim/commerce-orders'
import type { PostgresTransaction } from '@openprim/db'
import { system } from '@openprim/util/actor'
import { releaseCode } from './promo-code.js'
import type { CheckoutDeps } from './types.js'

/**
 * Ends an order whose payment failed after the buyer was done, gives its promo code back and runs `onFail`. Only an order that nobody
 * has paid changes. It returns false for any other one, such as an order that is paid, or one of a purchase, which `recordPurchaseOutcome` ends.
 */
export async function failCheckout<S extends OrdersSchema>(deps: Pick<CheckoutDeps<S>, 'db' | 'onFail'>, orderId: string, reason: string): Promise<boolean> {
  return deps.db.transaction((tx) => failInTransaction(deps, tx, orderId, reason))
}

export async function failInTransaction<S extends OrdersSchema>(
  deps: Pick<CheckoutDeps<S>, 'onFail'>, tx: PostgresTransaction<S>, orderId: string, reason: string,
): Promise<boolean> {
  const [row] = await tx.select({ managed: orderTable.financeManaged }).from(orderTable).where(eq(orderTable.id, orderId)).for('update')
  const ordersTx = tx as unknown as PostgresTransaction<OrdersSchema>
  if (!row || row.managed || !(await failOrder(ordersTx, orderId, reason))) return false
  await releaseCode(tx, orderId)
  const order = await getOrderById(ordersTx, system, orderId)
  if (order) await deps.onFail?.(tx, order)
  return true
}
