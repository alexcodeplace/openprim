# Checkout React bindings

More on the package page: [openprim.net/packages/commerce-checkout-react](https://openprim.net/packages/commerce-checkout-react)

The root exports retain the existing CheckoutProvider, confirmation and idempotency helpers
for the legacy checkout client. The optional complete purchase binding is a separate
capability and does not change that established API.

## What to show

`useCheckout()` tells you the `phase`. Show the payment form in `awaiting_payment` and `confirming`.

| `phase` | What to show the buyer |
| --- | --- |
| `settling` | "Your payment is on its way." The checkout asks your server until the order is paid or failed. |
| `settle_timeout` | The same, and that you'll send an email. A bank debit can take days. `retry()` asks your server again. |
| `paid` | Your server has the money. |
| `failed` | The payment didn't go through. After a refused card, `submit` brings the form back for the same order. |

Once the buyer paid, the form stays away, also after a reload. `reset()` starts a new order, so don't offer it in `settling` and
`settle_timeout`: the buyer could pay twice.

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
