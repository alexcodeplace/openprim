---
"@openprim/commerce-checkout": minor
"@openprim/commerce-checkout-react": minor
---

The checkout reads from the cart whether its prices include tax.

| Before | After |
| --- | --- |
| `startCheckout(deps, { cart, priceMode, buyerRef, currency, buyerCountry, idempotencyKey })` | the same without `priceMode`, also in `paypalCheckout(…).start` and `stripeCheckout(…).start` |
| `cartId` in the same input, which was never read | removed. Load the cart on your server and pass it as `cart` |
| `submit({ cartId, priceMode, currency, buyerCountry })` of `useCheckout` | `submit({ cartId, currency, buyerCountry })` |
| `CheckoutStartInput.priceMode` in `client.start(input)` | removed. The route on your server doesn't need it |

A cart with prices of both kinds is refused with `INVALID_INPUT`, as before. A missing `cart` is `INVALID_INPUT` too, and no longer `EMPTY_CART`. A checkout that was started before the update can be repeated with the same `idempotencyKey` and finds its order.
