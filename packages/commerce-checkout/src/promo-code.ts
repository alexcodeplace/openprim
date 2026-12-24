import { eq } from 'drizzle-orm'
import { releasePromo, type PromotionsSchema } from '@openprim/commerce-promotions'
import type { OrdersSchema } from '@openprim/commerce-orders'
import type { PostgresTransaction } from '@openprim/db'
import { sha256 } from '@openprim/util/crypto'
import { checkoutRequest, type CheckoutDbSchema } from './schema.js'

/** A request uses its code once. The key of a request can be any text, and `checkoutId` can't. */
export const useOf = (idempotencyKey: string): Promise<string> => sha256(idempotencyKey)

/** Gives back the use of the promo code that the order has, because nobody paid. */
export async function releaseCode<S extends OrdersSchema>(tx: PostgresTransaction<S>, orderId: string): Promise<void> {
  const [request] = await (tx as unknown as PostgresTransaction<CheckoutDbSchema>)
    .select({ key: checkoutRequest.idempotencyKey, code: checkoutRequest.promoCode }).from(checkoutRequest).where(eq(checkoutRequest.orderId, orderId))
  if (request?.code) await releasePromo(tx as unknown as PostgresTransaction<PromotionsSchema>, await useOf(request.key))
}
