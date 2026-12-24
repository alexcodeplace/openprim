# Checkout React bindings

More on the package page: [openprim.net/packages/commerce-checkout-react](https://openprim.net/packages/commerce-checkout-react)

The payment page of a shop: it starts the checkout, shows how the payment is going, and knows when it is paid.

## What to show

`useCheckout()` tells you the `phase`. Show the payment form whenever there is a `clientSecret`.

| `phase` | What to show the buyer |
| --- | --- |
| `settling` | "Your payment is on its way." The checkout asks your server how it went, for two minutes. |
| `settle_timeout` | The same, and that you'll send an email. A bank debit can take days. `retry()` asks your server again. |
| `paid` | Your server has the money. |
| `unfulfillable` | You have the money, but can't deliver. Say that, and that you'll send it back. |
| `failed` | Not paid, or nobody knows yet when the error has the code `payment_unknown` or `payment_not_finished`. With a `clientSecret` the form still works, for example after a refused card. Without one, `submit` starts a new order. |

**While a payment is on its way, nobody can start a second one.** `submit` asks your server about the first order instead, also when
the cart changed, and `reset` does nothing. That lasts until your server says that the order is paid, failed or cancelled, also after
a reload and in every tab of the browser. The same holds as long as nobody knows if the buyer paid: the connection dropped, they left
the page while they paid, or a QR code or their bank's app can still finish the payment. The form stays, because it pays the same order.
`submit` asks Stripe again, and once Stripe says that nobody paid, the buyer can start over.

When you know that a payment failed and your server still waits for it, call `resetFailedPayment`. If you are wrong, the buyer can pay
twice, so ask your payment provider first.

**A promo code or a way of shipping** goes into `submit({ cartId, currency, buyerCountry, promoCode, delivery })`. Put both into
`cartVersion`, too, for example `${cartVersion}:${promoCode}:${service}`. Then a buyer who changes one gets a new order.

The checkout remembers the order in `sessionStorage`, and a payment on its way in `localStorage`, by `cartId`. So give every cart an
ID of its own. A bank app that opens your shop in another browser starts without it.

**A bank debit can fail days later, and a voucher can run out.** Stripe then reports `payment_intent.payment_failed`, and your server
has to mark the order. `makeSettlementDispatch` from `@openprim/commerce-checkout/webhook` does that when your webhook gets this event.
Stripe sends the same event for every refused card. Those orders stay open, because the buyer can still try again.
