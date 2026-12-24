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
| `store.save(cart)` | `store.update(owner, () => cart)`. The cart of `owner` keeps its ID |
| your own `CartStore` with `load(cartId)`, `save(cart)` and an optional `update` | `load(owner)`, `update(owner, change)` and `merge`, all three required |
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
| `CartClient.getCart()` always returns a cart | it can return null, as `load` does for a new visitor |
| type `CartAction` from `@openprim/commerce-cart-react` | from `@openprim/commerce-cart` |
| `OwnedCartProvider`, `useOwnedCart`, `reviveOwnedCart` from `@openprim/commerce-cart-react/ownership` | `CartProvider`, `useCart` with `useCartActions`, `reviveCart` from `@openprim/commerce-cart-react` |
| `OwnedCartBindingError`, `isOwnedCartBindingError`, and the types `OwnedCartBindingErrorCode`, `OwnedCartCommand`, `OwnedCartBrowserClient`, `OwnedCartProviderProps`, `OwnedCartBindingState` | gone |

- **Carts that are saved stay.** Run `pushSchema` or your migrations: there are two new indexes, `cart_user_id_idx` and `cart_line_cart_id_idx`.
- **A cart ID opens only the cart of a guest.** If you kept the ID of a user's cart, load it with `{ userId }`.
- **A user with two carts sees the older one.** Two sign-ins at the same moment could make a second one before. `merge(cartId, userId)` with the ID of the other one brings both together.
- **Did you use `/ownership`?** Do three things before the new version runs:
  1. Give the carts to their users. Leave out owners that stand for guests. If a user had carts in several scopes, the oldest one counts:

     ```sql
     UPDATE cart SET user_id = owned_cart.owner_ref FROM owned_cart
     WHERE owned_cart.cart_id = cart.id AND cart.user_id IS NULL;
     ```
  2. Keep the `cart_id` of each guest where their cookie finds it. The new version knows guests by that ID, and not by an `ownerRef`.
  3. Drop `cart_adoption`, `owned_cart_operation` and `owned_cart`, in this order. While `owned_cart` points to a guest's cart, `merge` can't take that cart over, and the sign-in fails.
- A write is not remembered by a key of yours any more. When the answer to an `addLine` gets lost, load the cart before you send it again.
