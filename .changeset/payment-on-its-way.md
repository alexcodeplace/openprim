---
"@openprim/billing-react": minor
"@openprim/commerce-checkout-react": minor
---

A payment that takes longer no longer leaves the button on "confirming", and the payment form no longer comes back after the buyer paid. Update both packages together.

**`reset()` does nothing while a payment is on its way.** A buyer who starts over could pay for both orders. `submit()` asks your server about the first order then, also when the cart changed. This lasts until your server says that the order is paid, failed or cancelled. If you know that the payment failed and your server doesn't, for example a bank debit, call the new `resetFailedPayment()`. The README says how your server marks such an order.

- `confirm` returns `{ kind: 'processing' }` and `status` becomes `processing` when the buyer is done but the money isn't there yet: a bank debit, a voucher, or money that you only reserved. This was `requires_redirect`, although the browser stayed on the page. If your code lists every result or every `status`, add this one, and tell the buyer that the payment is on its way.
- When the buyer closes a QR code without paying, `confirm` returns an error with the code `payment_not_finished`, and the form still works. The code can still be paid, so the checkout keeps the order until Stripe says that nobody paid.
- The checkout goes to `settling` after the payment and asks your server how it went. It stays there while the server waits for the payment webhook. Before, the payment form came back in that time, also after a normal card payment.
- When a buyer comes back from their bank's page, `StripePaymentProvider` asks Stripe how the payment went, also after the Back button. The form stays away if they paid.
- When the connection drops while the buyer pays, `confirm` asks Stripe, too. Without an answer, the error has the code `payment_unknown`. The checkout keeps the order until Stripe or your server knows more: `reset()` and a changed cart don't start a new one. An answer from Stripe or your server that takes longer than 15 seconds counts as no answer.
- A payment on its way counts in every tab of the browser. The checkout remembers it in `localStorage` under `checkout-paying:<cartId>`, so give every cart an ID of its own.
- When the cart changed before a reload, the checkout says `cart_changed`. It showed the form for the old cart.
- When the buyer pays again for a payment that went through already, `confirm` returns `succeeded` or `processing`. That was an error.
- After a refused card, the buyer can try again in the same form. Pay did nothing before, until `submit()`.
- An order that was paid but can't be delivered has the new `phase` `unfulfillable`. It was `failed`, as if nobody had paid. If your code lists every `phase`, add it. `refunded` and `partially_refunded` orders are `paid`; the checkout kept asking before.
- After your server says that an order failed, `submit()` starts a new one. It kept failing before, until `reset()`.
- `StripePaymentProvider` refuses the client secret of a SetupIntent (`seti_…`) with a clear error. It accepted one before, but `confirm` can only take payments, so the card was never saved. Use Stripe's own form for that.
