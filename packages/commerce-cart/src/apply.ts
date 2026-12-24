import { cartReduce } from './reduce.js'
import type { CartOwner, CartStore } from './store.js'
import type { Cart, CartAction } from './types.js'

/** Changes a cart and saves it. The first change of a user or guest makes the cart. */
export function applyToCart(store: CartStore, owner: CartOwner, action: CartAction): Promise<Cart> {
  return store.update(owner, (cart) => cartReduce(cart, action))
}
