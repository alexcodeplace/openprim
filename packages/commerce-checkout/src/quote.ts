import type { OrdersSchema } from '@openprim/commerce-orders'
import { checkPromo, type CheckPromoInput, type PromoOffer, type PromotionsSchema } from '@openprim/commerce-promotions'
import type { PostgresTransaction } from '@openprim/db'
import { onePerCart } from './one-per-cart.js'
import { priceCheckout } from './price.js'
import { releaseCode } from './promo-code.js'
import { copyCheckoutInput } from './request.js'
import type { CheckoutDeps, CheckoutInput, CheckoutQuote } from './types.js'

/**
 * What the buyer would pay, for the page of the cart. `startCheckout` works it out in the same way. It makes no order, and a promo code
 * stays unused. One that doesn't work is no error here: `promo` says why.
 */
export async function quoteCheckout<S extends OrdersSchema>(
  deps: Pick<CheckoutDeps<S>, 'db' | 'shipping' | 'onFail' | 'onePerCart'>,
  input: Omit<CheckoutInput, 'idempotencyKey' | 'total'>,
): Promise<CheckoutQuote> {
  const copied = copyCheckoutInput({ ...input, idempotencyKey: 'quote', total: undefined })
  const cartOf = deps.onePerCart && onePerCart(deps, deps.onePerCart, { buyerUserId: copied.buyerRef.userId, cartId: input.cart.id, idempotencyKey: '' })
  return deps.db.transaction(async (tx) => {
    const { quote } = await priceCheckout(deps, tx, copied, async (question) => {
      const open = await cartOf?.open(tx as unknown as PostgresTransaction<OrdersSchema>)
      return open ? checkWithout(tx, open, question) : checkPromo(tx as unknown as PostgresTransaction<PromotionsSchema>, question)
    })
    return quote
  })
}

/** The buyer went to pay and came back. A new order would end that one and give its code back, so its use doesn't count. */
async function checkWithout<S extends OrdersSchema>(tx: PostgresTransaction<S>, orderId: string, question: CheckPromoInput): Promise<PromoOffer> {
  let offer: PromoOffer | undefined
  try {
    await tx.transaction(async (undone) => {
      await releaseCode(undone, orderId)
      offer = await checkPromo(undone as unknown as PostgresTransaction<PromotionsSchema>, question)
      throw new Error('undo')
    })
  } catch (error) {
    if (!offer) throw error
  }
  return offer!
}
