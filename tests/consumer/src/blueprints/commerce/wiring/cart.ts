import { cartReduce, type Cart } from '@openprim/commerce-cart'

/** Takes out what was bought, and no more: while they paid, the buyer can have raised the number or added something else. */
export const takeOut = (cart: Cart, bought: readonly { variantId: string; qty: number }[]): Cart =>
  bought.reduce((left, { variantId, qty }) => {
    const rest = (left.lines.find((line) => line.variantId === variantId)?.qty ?? 0) - qty
    return cartReduce(left, rest > 0 ? { type: 'setQty', variantId, qty: rest } : { type: 'removeLine', variantId })
  }, cart)
