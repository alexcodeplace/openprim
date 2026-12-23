import type { Cart, CartRequest } from '@openprim/commerce-cart'

/**
 * How the hooks reach your server. Each method calls a route of yours, which knows from the session or the cookie whose cart it is.
 */
export interface CartClient {
  getCart(): Promise<Cart>
  /**
   * Changes the cart and returns it as it is now. The browser says what and how many; your route adds the price and the seller from
   * your catalog, and calls `applyToCart`.
   */
  apply(request: CartRequest): Promise<Cart>
  /** After the sign-in: moves the guest's cart into the one of the user. */
  merge(guestCartId: string): Promise<Cart>
}
