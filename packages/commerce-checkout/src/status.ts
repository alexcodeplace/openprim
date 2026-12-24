import { eq } from 'drizzle-orm'
import { getOrderById, OrderNotFoundError, type Order, type OrdersSchema } from '@openprim/commerce-orders'
import type { Querier } from '@openprim/db'
import { checkoutSession } from './schema.js'
import type { CheckoutDeps } from './types.js'

export async function getCheckoutStatus<S extends OrdersSchema>(
  deps: CheckoutDeps<S>,
  buyer: { userId: string },
  orderId: string,
): Promise<{ status: Order['status']; clientSecret?: string }> {
  const order = await getOrderById(deps.db as unknown as Querier<OrdersSchema>, { userId: buyer.userId, capabilities: [] }, orderId)
  if (!order) {
    throw new OrderNotFoundError(orderId)
  }

  const result: { status: Order['status']; clientSecret?: string } = {
    status: order.status,
  }

  if (order.status === 'charging') {
    const [session] = await deps.db
      .select()
      .from(checkoutSession)
      .where(eq(checkoutSession.orderId, orderId))
    if (session) {
      result.clientSecret = session.clientSecret
    }
  }

  return result
}
