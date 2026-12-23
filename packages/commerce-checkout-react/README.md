# Checkout React bindings

More on the package page: [openprim.net/packages/commerce-checkout-react](https://openprim.net/packages/commerce-checkout-react)

The root exports retain the existing CheckoutProvider, confirmation and idempotency helpers
for the legacy checkout client. The optional complete purchase binding is a separate
capability and does not change that established API.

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

The checkout remembers the order in `sessionStorage`, and a payment on its way in `localStorage`, by `cartId`. So give every cart an
ID of its own. A bank app that opens your shop in another browser starts without it.

**A bank debit can fail days later, and a voucher can run out.** Stripe then reports `payment_intent.payment_failed`, and your server
has to mark the order. `makeSettlementDispatch` from `@openprim/commerce-checkout/webhook` does that when your webhook gets this event.
Stripe sends the same event for every refused card. Those orders stay open, because the buyer can still try again.

## Complete purchase capability

Import PurchaseProvider, usePurchase, revivePurchaseResponse and the typed client from
`@openprim/commerce-checkout-react/purchase` for the newer physical purchase API.

Supply authenticated buyer identity and a stable scope key, plus a transport client whose
prepare/commit/read/cancel methods call your authorized server endpoints and return unknown
JSON. The binding validates complete native purchase responses, including exact bigint money,
source identity, dates and explicit transient provider actions. Its buyer/scope values isolate
browser state; they never replace server authentication. Keep original prepare operation IDs
stable through retry using the existing idempotency helpers or your persisted SSR cart key.

An SSR initial response renders without a mount fetch. With no seed, call refresh(id) to
read an existing purchase, or prepare with the native request. New account scopes remount
immediately and retired clients cannot apply late replies. Only one request runs at a time.
An ambiguous commit/cancel leaves the original display and requires a read before enabling
another mutation. Refresh never prepares or confirms a charge. A browser SDK completing
its action is not payment proof; read the actual server result afterwards.

The provider is headless. Render shared labelled buttons with canCommit/canCancel and busy,
a live status region and visible safe error text. Handle returned null without treating it
as success. Payment actions are explicit HTTPS redirects or bounded provider client secrets
kept only in memory; no credential is logged or persisted by this binding. There is no
browser API accepting paid flags, provider evidence, seller prices, admin roles or ledger
changes. Host server composition remains the financial authority.

## Same-origin payment continuation

The `/purchase` response reviver accepts either the existing credential-free absolute HTTPS
provider URL or a validated rooted same-origin path. The latter uses `util/relative-url`;
scheme-relative hosts and absolute HTTP remain invalid. The action still requires original
committed/unknown purchase state and positive external funding. Render an explicit navigation,
never evidence of paid status. Status recovery reads the real server/provider outcome and
cannot authorize another charge.
