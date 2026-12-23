# @openprim/billing-react

Stripe's payment form for React, with hooks to confirm the payment.

More on the package page: [openprim.net/packages/billing-react](https://openprim.net/packages/billing-react)

```sh
npm install @openprim/billing-react @stripe/stripe-js @stripe/react-stripe-js react react-dom
```

```tsx
import { PaymentElement, StripePaymentProvider, useConfirmPayment } from '@openprim/billing-react'

export function Pay({ publishableKey, clientSecret }: { publishableKey: string; clientSecret: string }) {
  return (
    <StripePaymentProvider publishableKey={publishableKey} clientSecret={clientSecret}>
      <PaymentElement />
      <PayButton />
    </StripePaymentProvider>
  )
}

function PayButton() {
  const { confirm, status, error } = useConfirmPayment()
  if (status === 'succeeded') return <p role="status">Thank you! We're checking your payment.</p>
  if (status === 'processing') return <p role="status">Your payment is on its way. We'll send you an email.</p>
  return (
    <>
      <button
        disabled={status === 'confirming'}
        onClick={() => void confirm({ returnUrl: 'https://shop.example.com/orders' })}
      >
        Pay
      </button>
      {error && <p role="alert">{error.message}</p>}
    </>
  )
}
```

You get the `clientSecret` from a charge your server started, for example with [`@openprim/billing`](https://www.npmjs.com/package/@openprim/billing). When `status` is `succeeded`, the browser is done. Wait for the payment webhook on your server before you deliver the order.

`processing` means that the buyer is done, but you don't have the money yet. A bank debit can take days, a voucher has to be paid first, and money that you only reserved stays there until you take it. Stripe tells your server how it ends, so don't ask the buyer to pay again.

A buyer who closes a QR code without paying gets an `error`, and the form stays. The next try confirms the same payment, so it can't charge twice.

Put the same form on the page at `returnUrl`. When a buyer comes back from their bank, it asks Stripe how the payment went, and `status` tells you, without the form in between. It also asks when they come back in another way, for example with the Back button.

When the connection drops while the buyer pays, the form asks Stripe, too. Without an answer, the error has the code `payment_unknown`. Keep the same form then, or ask your server, but don't start a new payment: the buyer may have paid. The same goes for `payment_not_finished`: a QR code or the bank's app can still finish that payment.

The form takes payments (`pi_…`). It refuses the secret of a card that is only saved (`seti_…`).
