import type { Cart } from './types.js'

export interface CartStore {
  load(cartId: string): Promise<Cart | null>
  save(cart: Cart): Promise<void>
  merge(guestCartId: string, userId: string): Promise<Cart>
  /**
   * Reads a cart, saves what `change` makes of it, and lets nobody else change it in between. `change` gets null for a cart that
   * is not there. `applyToCart` uses this, so that two changes at the same time both count. With a store that doesn't have it,
   * the last one wins.
   */
  update?(cartId: string, change: (cart: Cart | null) => Cart): Promise<Cart>
}
