# Commerce promotions

Discount codes for an ecommerce app in TypeScript: a percentage, a fixed amount, or buy one and get one. They live in your Postgres with Drizzle, and a limit still holds when two buyers use the last code at the same moment.

More on the package page: [openprim.net/packages/commerce-promotions](https://openprim.net/packages/commerce-promotions)

```sh
npm install @openprim/commerce-promotions @openprim/commerce-orders @openprim/db drizzle-orm
```

Codes can have an end, a limit for everybody, a limit for each buyer, and a list of buyers.

## Check, use, give back

```ts
import { createOrder, failOrder, order } from '@openprim/commerce-orders'
import { checkPromo, redeemPromo, releasePromo } from '@openprim/commerce-promotions'
import { eq } from 'drizzle-orm'

const cart = {
  currency: 'USD',
  lines: [{ lineId: 'mug', unitPrice: 1500n, qty: 2, vendorId: null, productId: 'mug' }],
}

// While the buyer looks at the cart. It saves nothing.
const offer = await checkPromo(db, { code: 'SAVE10', userId, cart })
if (offer.ok) show(offer.discount.total) // 300n
else explain(offer.reason) // 'expired', for example

// When you save the order, in the same transaction. The key of the order is a good `checkoutId`: a repeated request has the same one.
await db.transaction(async (tx) => {
  const used = await redeemPromo(tx, { code: 'SAVE10', userId, cart, checkoutId: idempotencyKey })
  if (!used.ok) throw new CodeNoLongerWorks(used.reason)
  await createOrder(tx, { ...newOrder, idempotencyKey, discount: used.discount.total })
})

// When nobody paid. `failOrder` returns false for an order that was paid, and that one keeps its code.
await db.transaction(async (tx) => {
  if (!(await failOrder(tx, orderId, 'abandoned'))) return
  const [failed] = await tx.select({ checkoutId: order.idempotencyKey }).from(order).where(eq(order.id, orderId))
  await releasePromo(tx, failed!.checkoutId)
})
```

- **The last use goes to one buyer.** `redeemPromo` counts, and two buyers at the same moment wait for each other. So call it also when `checkPromo` said yes before.
- **You can call each of them again.** For the same `checkoutId` a code counts once, and it is given back once.
- **A checkout uses one code.** For another code or a changed cart, call `releasePromo` first. Without it, `redeemPromo` throws a `PROMOTION_CONFLICT`.
- **The buyer went to pay and came back?** The code is used then. Pass `checkoutId` of that checkout to `checkPromo`, and its use doesn't count.
- **Only you know some things.** Pass `isFirstPurchase` for `firstPurchaseOnly`, and `isMember` for `membersOnly`. Without them, the answer is no.
  A buyer uses one code with `firstPurchaseOnly`, also when nobody has paid the order yet. Any other one is `not_first_purchase` until
  `releasePromo` gives the use back.
- **A code of a vendor** needs `vendorId`, and takes something off their products only.
- **What the lines need:** `productId`, `categoryIds` and `tags` are for promotions that are not for everything. A line without them doesn't match.

`discount` is `{ total, perLine: [{ lineId, amount }], funder }`. The lines add up to the total exactly.

**Tax:** the discount is of the same kind as the `unitPrice` you pass. An order of `@openprim/commerce-orders` keeps its lines and its discount
without tax. So pass prices without tax for it, and work out the tax after the discount.

The reasons are `not_found`, `inactive`, `not_started`, `expired`, `currency_mismatch`, `min_order_not_met`, `max_order_exceeded`, `out_of_scope`, `authentication_required`, `not_first_purchase`, `not_member`, `not_on_allowlist`, `quota_exhausted`, `per_user_cap_reached` and `no_discount`.

## Make promotions

```ts
import { createPromotion } from '@openprim/commerce-promotions'

await db.transaction((tx) => createPromotion(tx, { vendorId: null }, {
  operationId: 'welcome-2026',
  definition: {
    code: 'WELCOME', kind: 'percentage', percent: 10, active: true,
    scope: { kind: 'all' }, eligibility: { allowlistOnly: true }, perUserCap: 1,
  },
  recipientUserIds: [userId],
}))
```

`percent` is a number or a text with at most two decimals, such as `12.5` or `'12.5'`. In HUF and TWD the discount is rounded to whole forints and dollars,
and in BHD, JOD, KWD, OMR and TND to 10 of the smallest unit, because nobody can pay less.

The second argument says whose promotion it is: `{ vendorId: null }` for the shop, or a vendor, who then pays for it. Take it from the user who is signed in, not from the request. The same `operationId` gives you the same promotion again.

- `listPromotions(db, owner, { limit, cursor })` and `getPromotion(db, { vendorId, promoId })` say how often each was used.
- `replacePromotion` changes everything but the code, until somebody has used it.
- `setPromotionActive` switches one on or off.
- `sealPromotionPolicy` makes sure that nobody changes one any more, for example because you have promised it to somebody.

These calls throw a `PromotionError`. Ask with `isPromotionError(error)` and look at `error.code`.

## Promotions of your own

Do you keep promotions somewhere else? `validatePromo(promo, cart, buyer)` says whether one fits, and `applyPromo(promo, cart)` computes the discount. Both read nothing. For a promotion with `maxUses` or `perUserCap`, `buyer` needs `uses` or `usesByBuyer`, and `validatePromo` throws when it is missing.

## Tables

`pushSchema(db)` makes the tables. If you use Drizzle's migrations, add `promotionsSchema` to your schema.
