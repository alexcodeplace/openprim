import { cartReduce } from './reduce.js'
import type { CartStore } from './store.js'
import type { Cart, CartAction } from './types.js'

function emptyCart(cartId: string): Cart {
  return {
    id: cartId,
    currency: '',
    lines: [],
    subtotal: 0n,
  }
}

export async function applyToCart(
  store: CartStore,
  cartId: string,
  action: CartAction,
): Promise<Cart> {
  const change = (cart: Cart | null) => cartReduce(cart ?? emptyCart(cartId), action)
  if (store.update) return store.update(cartId, change)
  const next = change(await store.load(cartId))
  await store.save(next)
  return next
}
