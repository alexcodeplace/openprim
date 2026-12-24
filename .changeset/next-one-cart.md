---
"@openprim/commerce-cart": minor
"@openprim/commerce-cart-react": minor
---

One cart. It finds the cart of a user by the user, and a change names the product instead of a line. The browser sends no price any more.

| Before | After |
|---|---|
| `createDbCartStore(db)` from `@openprim/commerce-cart/store-db` | `dbCart(db)`, same path |
| `store.load(cartId)` | `store.load({ userId })` for a user who is signed in, `store.load({ cartId })` for a guest |
| `applyToCart(store, cartId, action)` | `applyToCart(store, { userId }, action)` or `applyToCart(store, { cartId }, action)` |
| `store.update(cartId, (cart) => …)` with `cart` null for a new one | `store.update({ userId }, (cart) => …)` with an empty cart for a new one |
| `store.save(cart)` | `store.update(owner, () => cart)` |
| `{ type: 'setQty', lineId, qty }` | `{ type: 'setQty', variantId, qty }` |
| `{ type: 'removeLine', lineId }` | `{ type: 'removeLine', variantId }` |
| `CartValidationError` with `field: 'lineId'` | `field: 'variantId'` |
| `getOwnedCart(tx, { ownerRef, scopeKey, currency })` from `@openprim/commerce-cart/ownership` | `dbCart(tx).load({ userId })` |
| `mutateOwnedCart(tx, scope, { operationId, expectedRevision, action })` | `applyToCart(dbCart(tx), { userId }, action)` |
| `adoptOwnedCart(tx, { source, target, … })` from `@openprim/commerce-cart/ownership/adoption` | `dbCart(tx).merge(guestCartId, userId)` |
| `pushOwnedCartSchema`, `pushCartAdoptionSchema`, `ownedCart`, `ownedCartOperation`, `ownedCartSchema`, `cartAdoption`, `cartAdoptionSchema` | gone. `pushSchema` and `cartSchema` from `@openprim/commerce-cart/store-db` |
| `OwnedCartError`, `isOwnedCartError`, and the types `OwnedCart`, `OwnedCartScope`, `OwnedCartMutation`, `OwnedCartErrorCode`, `OwnedCartSchema`, `OwnedCartAdoption`, `CartAdoptionSchema` | gone |
| **React:** `addLine({ variantId, qty, price, vendorId })` | `addLine({ variantId, qty })` |
| `setQty(lineId, qty)`, `removeLine(lineId)` | `setQty(variantId, qty)`, `removeLine(variantId)` |
| `CartClient.apply(action: CartAction)` | `CartClient.apply(request: CartRequest)`. Your route adds the price and the seller |
| `OwnedCartProvider`, `useOwnedCart`, `reviveOwnedCart` from `@openprim/commerce-cart-react/ownership` | `CartProvider`, `useCart` with `useCartActions`, `reviveCart` from `@openprim/commerce-cart-react` |
| `OwnedCartBindingError`, `isOwnedCartBindingError`, and the types `OwnedCartBindingErrorCode`, `OwnedCartCommand`, `OwnedCartBrowserClient`, `OwnedCartProviderProps`, `OwnedCartBindingState` | gone |

- **Carts that are saved stay.** Run `pushSchema` or your migrations: there are two new indexes, `cart_user_id_idx` and `cart_line_cart_id_idx`.
- **A cart ID opens only the cart of a guest.** If you kept the ID of a user's cart, load it with `{ userId }`.
- **Did you use `/ownership`?** Give the carts to their users, then the three tables `cart_adoption`, `owned_cart_operation` and `owned_cart` can go. Do this for owners that are users, and leave out the ones that stand for guests. If a user had carts in several scopes, the oldest one counts:

  ```sql
  UPDATE cart SET user_id = owned_cart.owner_ref FROM owned_cart
  WHERE owned_cart.cart_id = cart.id AND cart.user_id IS NULL;
  ```
- A write is not remembered by a key of yours any more. When the answer to an `addLine` gets lost, load the cart before you send it again.
