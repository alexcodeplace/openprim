import type { Cart } from './types.js'

/** Whose cart it is: the one of a user who is signed in, or the one of a guest, whose cart ID you keep in a cookie. */
export type CartOwner = { userId: string } | { cartId: string }

export interface CartStore {
  /** Null when there is no cart yet. */
  load(owner: CartOwner): Promise<Cart | null>
  /**
   * Reads the cart, or an empty one, saves what `change` makes of it, and lets nobody else change it in between. So two changes at
   * the same time both count. The cart keeps its ID, also when `change` returns another one.
   */
  update(owner: CartOwner, change: (cart: Cart) => Cart): Promise<Cart>
  /** Moves a guest's cart into the one of a user, and returns that. A cart that belongs to another user stays with them. */
  merge(guestCartId: string, userId: string): Promise<Cart>
}
