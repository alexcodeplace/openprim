# Commerce cart

More on the package page: [openprim.net/packages/commerce-cart](https://openprim.net/packages/commerce-cart)

A shopping cart in your Postgres, for guests and for users who are signed in.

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
  variant says which line you mean.
- **Two changes at the same time both count,** and a user has one cart, also when they sign in on two devices at once.
- The ID in a cookie opens the cart of a guest, and never the one of a user. Make a new random ID for a guest, with `crypto.randomUUID()`.
- A cart has one currency. Another one is a `MixedCurrencyError`, and so is merging two carts with different ones.
- Prices in a cart are what the buyer saw. The checkout looks at your catalog again.
- To change a cart together with something else, pass your open transaction: `dbCart(tx)`.
- Tests can use `createMemoryCartStore()` from `@openprim/commerce-cart/testing`. For another database, write a `CartStore` of your own.
