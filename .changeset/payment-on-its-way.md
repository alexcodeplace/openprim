---
"@openprim/billing-react": minor
"@openprim/commerce-checkout-react": minor
---

A payment that takes longer no longer leaves the button on "confirming", and the payment form no longer comes back after the buyer paid. Update both packages together.

- `confirm` returns `{ kind: 'processing' }` and `status` becomes `processing` when the buyer is done but the money isn't there yet: a bank debit, a voucher, or money that you only reserved. This was `requires_redirect`, although the browser stayed on the page. If your code lists every result or every `status`, add this one, and tell the buyer that the payment is on its way.
- The checkout then goes to `settling` and asks your server until the order is paid or failed. It stays there while the server waits for the payment webhook. Before, the payment form came back in that time, also after a normal card payment.
- When the buyer pays again for a payment that went through already, `confirm` returns `succeeded` or `processing`. That was an error.
- `StripePaymentProvider` refuses the client secret of a SetupIntent (`seti_…`) with a clear error. It accepted one before, but `confirm` can only take payments, so the card was never saved. Use Stripe's own form for that.
