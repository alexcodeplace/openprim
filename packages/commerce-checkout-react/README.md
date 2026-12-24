# Checkout React bindings

More on the package page: [openprim.net/packages/commerce-checkout-react](https://openprim.net/packages/commerce-checkout-react)

```sh
npm install @openprim/commerce-checkout-react @openprim/billing-react @openprim/util @stripe/stripe-js @stripe/react-stripe-js react react-dom
```

The payment page of a shop: it starts the checkout, shows how the payment is going, and knows when it is paid.

```tsx
import { PaymentElement, StripePaymentProvider } from '@openprim/billing-react'
import { CheckoutProvider, useCheckout, useCheckoutConfirm, type CheckoutClient } from '@openprim/commerce-checkout-react'
import { httpJson } from '@openprim/util/calls/browser'

const api = httpJson('/api/checkout')

/** Your routes. They call `start` and `finish` of your `stripeCheckout`, and read the buyer and the cart from the session. */
const client: CheckoutClient = {
  start: ({ total, ...input }) => api.post('', { ...input, total: total?.toString() }),
  getStatus: (orderId) => api.get(`/${encodeURIComponent(orderId)}`),
}

/** `version` has to change with the cart, for example with the time when it was saved. */
export function CheckoutPage({ cart, publishableKey }: { cart: { id: string; version: string; currency: string }; publishableKey: string }) {
  return (
    <CheckoutProvider client={client} cartId={cart.id} cartVersion={cart.version}>
      <Checkout cartId={cart.id} currency={cart.currency} publishableKey={publishableKey} />
    </CheckoutProvider>
  )
}

function Checkout({ cartId, currency, publishableKey }: { cartId: string; currency: string; publishableKey: string }) {
  const { phase, clientSecret, error, submit } = useCheckout()
  if (phase === 'paid') return <p role="status">Thank you! Your order is paid.</p>
  if (phase === 'unfulfillable') return <p role="alert">We have your money, but we can't deliver. You get it back.</p>
  if (phase === 'settling' || phase === 'settle_timeout') return <p role="status">Your payment is on its way.</p>
  return (
    <>
      {clientSecret ? (
        <StripePaymentProvider publishableKey={publishableKey} clientSecret={clientSecret}>
          <PaymentElement />
          <PayButton />
        </StripePaymentProvider>
      ) : (
        <button disabled={phase === 'starting'} onClick={() => submit({ cartId, currency, buyerCountry: 'DE' })}>Go to payment</button>
      )}
      {phase === 'failed' && <p role="alert">{error?.message ?? 'That did not work. Please try again.'}</p>}
    </>
  )
}

function PayButton() {
  const { confirm, status } = useCheckoutConfirm()
  return <button disabled={status === 'confirming'} onClick={() => confirm({ returnUrl: location.href })}>Pay</button>
}
```

This is enough to begin. The `start` further down also knows a new total and an open order, and the table says what to show in the other phases.

## What to show

`useCheckout()` tells you the `phase`. Show the payment form whenever there is a `clientSecret`.

| `phase` | What to show the buyer |
| --- | --- |
| `settling` | "Your payment is on its way." The checkout asks your server how it went, for two minutes. |
| `settle_timeout` | The same, and that you'll send an email. A bank debit can take days. `retry()` asks your server again. |
| `paid` | Your server has the money. |
| `unfulfillable` | You have the money, but can't deliver. Say that, and that you'll send it back. |
| `total_changed` | The new `total`, and ask again. There is no order yet. |
| `cart_changed` | The cart or the sums are others than in the order. Show them again. `submit` starts a new order. |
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

**The buyer pays what they saw.** Pass the `total` of your quote to `submit`. When it is another one by now, nothing starts and the phase
is `total_changed`:

```tsx
const { phase, total, submit } = useCheckout()
if (phase === 'total_changed') return <button onClick={() => submit({ ...input, total: total! })}>Pay {price(total!)} now</button>
```

JSON has no bigint, so send the total as text, in both directions:

```ts
// In your route. `body.total` is the text from the browser.
try {
  return Response.json(await checkout.start({ ...input, ...(body.total ? { total: BigInt(body.total) } : {}) }))
} catch (error) {
  if (isCheckoutValidationError(error) && error.total !== undefined) return Response.json({ total: String(error.total) }, { status: 409 })
  return errorResponse(error, texts) // from `@openprim/util/errors`
}

// In your `CheckoutClient`.
async start({ total, ...input }) {
  const response = await fetch('/api/checkout', { method: 'POST', body: JSON.stringify({ ...input, total: total?.toString() }) })
  const body = await response.json()
  if (response.status === 409 && body.total !== undefined) throw new CheckoutWireError('the total changed', { total: BigInt(body.total) })
  // The buyer has an open order with the earlier total. The phase is `cart_changed`, and the next `submit` starts a new order.
  if (body.error?.code === 'CHECKOUT_REQUEST_CONFLICT') throw new OrderIdempotencyConflictError({ idempotencyKey: input.idempotencyKey })
  if (!response.ok) throw new CheckoutWireError('no order was made')
  return body
}
```

The checkout remembers the order in `sessionStorage`, and a payment on its way in `localStorage`, by `cartId`. So give every cart an
ID of its own. A bank app that opens your shop in another browser starts without it.

**A bank debit can fail days later, and a voucher can run out.** Stripe then reports `payment_intent.payment_failed`, and your server
has to mark the order. `createSettlementDispatch` from `@openprim/commerce-checkout/webhook` does that when your webhook gets this event.
Stripe sends the same event for every refused card. Those orders stay open, because the buyer can still try again.
