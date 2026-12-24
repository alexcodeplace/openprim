---
"@openprim/commerce-checkout": minor
"@openprim/commerce-checkout-react": minor
"@openprim/commerce-promotions": minor
---

The ready-made checkouts take promo codes and shipping. Your server works both out, and the page of the cart can ask for the same sums without making an order.

**Before you deploy, run `pushSchema(db)` of `@openprim/commerce-checkout` or your Drizzle migration.** `checkout_request` has a new column, `promo_code`, and without it no checkout starts. It is empty for the orders that you have.

```ts
const checkout = stripeCheckout({ db, payments, deliver, shipping: async (tx, { delivery }) => (delivery.service === 'post' ? 490n : null) })

const quote = await checkout.quote({ cart, buyerRef, currency, buyerCountry, promoCode, delivery: { service: 'post' } })
await checkout.start({ cart, buyerRef, currency, buyerCountry, promoCode, delivery: { service: 'post' }, total: quote.total, idempotencyKey })
```

- **New in the input** of `startCheckout`, `stripeCheckout` and `paypalCheckout`: `promoCode`, `delivery`, `isMember` and `total`. All of them are optional, and a request without them works as before.
- **New in the settings:** `shipping`. Without it, shipping costs nothing, as before.
- **`TOTAL_CHANGED`** says the new total in `error.total`.
- **New calls:** `quoteCheckout(deps, input)`, and `quote(input)` of the checkouts for Stripe and PayPal.
- **The same `idempotencyKey` with another `total`** is a `CheckoutRequestConflictError` while its order waits for the money. Take a new key. In React, throw `OrderIdempotencyConflictError` for the code `CHECKOUT_REQUEST_CONFLICT` in your client, and the next `submit` does that.
- **A code is used up together with the order,** and comes back when the order fails or when its cart gets a new one. You don't call `releasePromo` for it.
- **A total of 0 needs no payment.** The order is paid and delivered at once, and `start` returns no `clientSecret`. Before, the provider refused it.
- **In React,** `submit` takes `promoCode`, `delivery` and `total`. When the total is another one by now, `useCheckout` has the new phase `total_changed` and the new `total`, so the page can show it and ask again. For that, throw `new CheckoutWireError(message, { total })` in your client. Without a `total`, everything is as before.

| Before | After |
| --- | --- |
| `validateCheckout({ cart, catalog, currency, priceMode, vatRate })` returns `{ ok: true, lines }` with prices | `validateCheckout({ cart, catalog, currency })` returns `{ ok: true }`. `quoteCheckout(deps, input)` has the sums |
| `CheckoutPhase` of `@openprim/commerce-checkout-react` has eleven values | also `total_changed` |
| type `PricedLine` from `@openprim/commerce-checkout` | gone |
| `CheckoutValidationReason` has seven reasons | also `PROMO_REJECTED`, `DELIVERY_REQUIRED` and `TOTAL_CHANGED` |
| lines of an order from the checkout have `null` in `paidMinor` and `taxMinor` | what the buyer paid for the line, and the tax in it. So a refund of a line can't be more than that |
| a percentage of 5.250 KWD is 0.525 KWD, which Stripe refuses | 0.530 KWD. Percentages are rounded to 10 of the smallest unit in BHD, JOD, KWD, OMR and TND, and to 100 in HUF and TWD |
