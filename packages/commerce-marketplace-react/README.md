# @openprim/commerce-marketplace-react

Hooks for the pages of a seller: open a shop, add products, and see orders and earnings. They call routes of your own, which know who's signed in.

More on the package page: [openprim.net/packages/commerce-marketplace-react](https://openprim.net/packages/commerce-marketplace-react)

```sh
npm install @openprim/commerce-marketplace-react @openprim/ui-primitives @openprim/util react react-dom
```

```tsx
import { useApplyAsVendor, useVendorOrders, useVendorProfile, type MarketplaceClient } from '@openprim/commerce-marketplace-react'
import { Button } from '@openprim/ui-primitives'
import { httpJson } from '@openprim/util/calls/browser'

const api = httpJson('/api/shop')

/** Your routes. Each reads the person from the session, and finds the shop of that person itself. */
const market: MarketplaceClient = {
  getVendorProfile: () => api.get(''), // null before there is a shop
  getVendorOrders: ({ status, cursor } = {}) => api.get('/orders', { query: { status, cursor } }),
  applyAsVendor: (input) => api.post('', input),
  createVendorProduct: (input) => api.post('/products', input),
  updateVendorProduct: (id, patch) => api.patch(`/products/${encodeURIComponent(id)}`, patch),
}

export function Shop() {
  const { data: shop, loading, error, reload } = useVendorProfile(market)
  const { apply } = useApplyAsVendor(market)
  if (loading) return <p>Loading</p>
  if (error) return <p role="alert">{error.message}</p>
  if (shop) return <Sales />
  return <Button onClick={() => apply({ name: 'My shop' }).then(reload)}>Open a shop</Button>
}

function Sales() {
  const { items, hasMore, loadMore } = useVendorOrders(market, { status: 'paid' })
  return (
    <>
      <ul>{items.map((order) => <li key={order.id}>{order.lines.map((line) => line.title).join(', ')}</li>)}</ul>
      {hasMore && <button onClick={() => loadMore()}>Show more</button>}
    </>
  )
}
```

`useCreateVendorProduct` and `useUpdateVendorProduct` work like `useApplyAsVendor`: the call gives back what your server saved. When it fails, it
throws, and `error` says why. A `Button` of `@openprim/ui-primitives` waits for the call, and with a `ToastProvider` it shows the error, unless your screen uses `error`. With a button of
your own, use `pending` and `error` of the hook. Send amounts as text, because JSON has no bigint. The hooks turn them back, and the dates, too.

## Seller settlement workspace

The optional `@openprim/commerce-marketplace-react/settlement` exports a headless
SellerSettlementProvider, useSellerSettlement and reviveSellerWorkspace.

Supply the authenticated display user, stable scope key and a client whose read and named
mutation methods call your authenticated server routes. Each response is a bounded native
workspace composed from getSellerProfile, getSellerBalances, listSellerEarnings,
listSellerPayouts and getSellerDestinations. After apply/shipping/payout/maturity operations,
the server returns refreshed first-page native data. It never calculates a separate balance.

A validated SSR seed renders without a mount request. An explicit `reload` supports native page
cursors. Account changes remount immediately; retired clients cannot apply their replies.
Only one request is in flight. A call that fails throws, and `error` says why. After a failed
mutation, call `reload` before the next one. Original application and payout operation IDs remain caller-supplied and must be
reused on retry. No optimistic approval, account movement, paid state or automatic provider
retry exists in the binding.

The workspace preserves exact bigint values and native date/owner/source fields. It never
sums currencies or displays a frozen account as a fabricated zero balance. Render the actual
account status separately and use existing money formatters. Seller source and payout rows
must match the original authenticated seller; missing or inconsistent wire fields are typed
safe errors, not defaults. No raw transport/credential message is retained for display.

Use shared accessible form controls and live status/error regions. Disable action buttons
while `pending` or `needsReload`, and render seller/account restrictions from server data. Server
routes still enforce every role, source and amount check. The browser client has no method
for verified destination records, payout approval, send or paid provider evidence. Those
belong to actual provider/admin integrations, not user-controlled form flags.

## Purchases

Import PurchaseProvider, usePurchase, revivePurchaseResponse and the typed client from
`@openprim/commerce-marketplace-react/purchase`.

Supply authenticated buyer identity and a stable scope key, plus a transport client whose
prepare/commit/read/cancel methods call your authorized server endpoints and return unknown
JSON. The binding validates complete native purchase responses, including exact bigint money,
source identity, dates and explicit transient provider actions. Its buyer/scope values isolate
browser state; they never replace server authentication. Keep original prepare operation IDs
stable through retry using the existing idempotency helpers or your persisted SSR cart key.

With `initialData` from your server it renders without a mount fetch. Without it, call `reload(id)` to
read an existing purchase, or prepare with the native request. New account scopes remount
immediately and retired clients cannot apply late replies. Only one request runs at a time.
An ambiguous commit/cancel leaves the original display and requires a read before enabling
another mutation. `reload` never prepares or confirms a charge. A browser SDK completing
its action is not payment proof; read the actual server result afterwards.

The provider is headless. Render shared labelled buttons with canCommit/canCancel and `pending`,
a live status region and visible safe error text. A call that fails throws, and `error` says why. Payment actions are explicit HTTPS redirects or bounded provider client secrets
kept only in memory; no credential is logged or persisted by this binding. There is no
browser API accepting paid flags, provider evidence, seller prices, admin roles or ledger
changes. Host server composition remains the financial authority.

### Payment pages on your own site

The `/purchase` response reviver accepts either the existing credential-free absolute HTTPS
provider URL or a validated rooted same-origin path. The latter uses `util/relative-url`;
scheme-relative hosts and absolute HTTP remain invalid. The action still requires original
committed/unknown purchase state and positive external funding. Render an explicit navigation,
never evidence of paid status. Status recovery reads the real server/provider outcome and
cannot authorize another charge.
