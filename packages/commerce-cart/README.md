# Commerce cart

A shopping cart for an ecommerce app in TypeScript, saved in your own Postgres with Drizzle. Guests have a cart before they sign in, and `merge` moves it to their account afterwards.

More on the package page: [openprim.net/packages/commerce-cart](https://openprim.net/packages/commerce-cart)

```sh
npm install @openprim/commerce-cart @openprim/db drizzle-orm
```

`db` is a client of `@openprim/db`, `user` is what your sign-in returns, and `cookie` holds the ID of a guest's cart.

```ts
import { applyToCart, type CartOwner, type CartRequest } from '@openprim/commerce-cart'
import { dbCart, pushSchema } from '@openprim/commerce-cart/store-db'

await pushSchema(db) // makes the tables, or use your Drizzle migrations
const carts = dbCart(db)

/** A user's cart is found by the user, and a guest's by the ID in their cookie. */
const owner: CartOwner = user ? { userId: user.userId } : { cartId: cookie }

const cart = await carts.load(owner) // null when there is none yet

async function change(request: CartRequest) {
  // The browser says what and how many. The price and the seller come from your catalog.
  return applyToCart(carts, owner, request.type === 'addLine' ? { ...request, ...(await priceOf(request.variantId)) } : request)
}

// After the sign-in. The user keeps the prices of what they had.
await carts.merge(cookie, user.userId)
```

- **The actions:** `addLine` with `price` and `vendorId`, `setQty`, `removeLine` and `clear`. A cart has one line for each variant, so the
  variant says which line you mean. The lines come in the order in which they were added.
- **Two changes at the same time both count,** and a user has one cart, also when they sign in on two devices at once.
- The ID in a cookie opens the cart of a guest, and never the one of a user. Make a new random ID for a guest, with `crypto.randomUUID()`.
- A cart has one currency. Another one is a `MixedCurrencyError`, and so is merging two carts with different ones.
- Prices in a cart are what the buyer saw. The checkout looks at your catalog again.
- To change a cart together with something else, pass your open transaction: `dbCart(tx)`.
- Tests can use `createMemoryCartStore()` from `@openprim/commerce-cart/testing`. For another database, write a `CartStore` of your own.

## Before you update a shop

For a shop that ran with version 0.2 or earlier of this package. Its carts, orders and codes stay. Do this in the given order:

1. **Stop every server of the earlier version.** The two versions lock by different names, so they don't wait for each other.
2. **Did you use `@openprim/commerce-cart/ownership`?** Do this before the tables change, because Drizzle Kit drops tables that it doesn't know:
   - Give the carts to their users. Leave out owners that stand for guests:

     ```sql
     UPDATE cart SET user_id = owned_cart.owner_ref FROM owned_cart
     WHERE owned_cart.cart_id = cart.id AND cart.user_id IS NULL;
     ```
   - Save `owner_ref` and `cart_id` of the guests in a table of your own. Their cookies need it in step 6.
   - Drop `cart_adoption`, `owned_cart_operation` and `owned_cart`, in this order.
3. **Change the tables.** Run `pushSchema` of every commerce package you use, or your Drizzle migrations. The checkout needs its new column
   `promo_code`, promotions have three tables more, and orders two indexes. With many orders, those take a while.
4. **Did you keep the buyers of an `allowlistOnly` promotion yourself?** Save them in `promo_recipient`.
5. **Look for users with two carts.** The older one counts, and `dbCart(db).merge(cartId, userId)` brings another one into it. It throws a
   `MixedCurrencyError` when the two have different currencies.

   ```sql
   SELECT user_id, array_agg(id ORDER BY created_at, id) AS carts FROM cart
   WHERE user_id IS NOT NULL GROUP BY user_id HAVING count(*) > 1;
   ```
6. **Look at your cookies.** A cart ID opens the cart of a guest only, so load the one of a user with `{ userId }`. A guest's cookie has to hold
   the `cart_id`, which is a UUID. If yours holds an `ownerRef`, find the `cart_id` in the table of step 2 and write a new cookie.
7. **Start the new version.**
