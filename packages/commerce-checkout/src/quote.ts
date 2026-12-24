import type { OrdersSchema } from '@openprim/commerce-orders'
import { checkPromo, type PromotionsSchema } from '@openprim/commerce-promotions'
import type { PostgresTransaction } from '@openprim/db'
import { onePerCart } from './one-per-cart.js'
import { priceCheckout } from './price.js'
import { useOf } from './promo-code.js'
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
  const cartOf = deps.onePerCart && onePerCart(deps, deps.onePerCart, { buyerUserId: copied.buyerRef.userId, cartId: input.cart.id, idempotencyKey: '', requestHash: '', lines: [] })
  return deps.db.transaction(async (tx) => {
    const { quote } = await priceCheckout(deps, tx, copied, async (question) => {
      // The buyer went to pay and came back. A new order ends that one and gets its code, so its use doesn't count.
      const open = await cartOf?.open(tx as unknown as PostgresTransaction<OrdersSchema>)
      return checkPromo(tx as unknown as PostgresTransaction<PromotionsSchema>, open ? { ...question, checkoutId: await useOf(open) } : question)
    })
    return quote
  })
}
