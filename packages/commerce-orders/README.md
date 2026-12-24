# Commerce orders

Orders for an ecommerce app in TypeScript, in your own Postgres with Drizzle: create an order, mark it paid, take returns, and refund all or part of it. It's a package inside your own app, next to your own tables, and `@openprim/commerce-inventory` adds the stock.

More on the package page: [openprim.net/packages/commerce-orders](https://openprim.net/packages/commerce-orders)

```sh
npm install @openprim/commerce-orders @openprim/db @openprim/util drizzle-orm
```

`pushSchema(db)` makes the tables, once. If you use Drizzle's migrations, add `ordersSchema` to your schema.

## Who may do what

Every call that reads or changes an order takes who asks, right after the database:

```ts
import { getOrderById, listOrders } from '@openprim/commerce-orders'
import { executeRefund } from '@openprim/commerce-orders/returns'
import { system } from '@openprim/util/actor'

await getOrderById(db, user, orderId)                   // `user` is what your sign-in returns: { userId, capabilities }
await listOrders(db, { ...user, vendorId })             // a seller: also what they sold. Check first that the shop is theirs
await executeRefund(db, system, orderId, lines, refund) // your own webhook or timer
```

- With `orders.manage` in `capabilities` somebody sees and changes every order, and without it only what they bought.
- For anyone else an order doesn't exist: `getOrderById` returns null, and `executeRefund` throws `OrderNotFoundError`.

## Make an order

You say who buys what, and what the buyer saw as the total. `createOrder` works out the rest, and throws `OrderIntegrityError` when it
doesn't add up to `total`:

```ts
await db.transaction((tx) => createOrder(tx, {
  idempotencyKey, buyerRef: { userId }, currency: 'EUR', priceMode: 'exclusive', shipping: 500n, total: 3500n,
  lines: [{ variantId, kind: 'physical', qty: 2, unitPrice: 1500n }],
}))
```

- Leave out `subtotal`, `tax`, `discount`, and the `lineTotal` and `currency` of a line. `tax` is the sum of `taxMinor` of the lines and
  `shippingTaxMinor`. Give `tax` yourself when your lines don't have it, and `discount` when there is one.
- For a price that the pieces don't divide, such as three for 10.00, give `lineTotal` and leave out `unitPrice`.
- Everything goes to the platform. As soon as a line has a `vendorId`, you have to say with `splits` who gets what.
- **Money that is there already:** with `paid: { chargeRef }` the order starts as `paid`. `chargeRef` is the payment at your provider.
  `createOrder` doesn't ask the provider, so compare its amount and currency with `total` first. One payment pays for one order: another
  order with the same `chargeRef` is an `OrderChargeConflictError`.

## When the money comes, or doesn't

```ts
// The provider says that it is paid. Compare the amount and the currency with the order first.
const isNew = await db.transaction((tx) => markPaid(tx, orderId, paymentId))

// Nobody paid. Give back what you held for the order in the same transaction.
await db.transaction(async (tx) => {
  if (await failOrder(tx, orderId, 'abandoned')) await giveBackStock(tx, orderId)
})
```

- Both work on an order that waits for its payment, also when nobody has started to pay. Both return true once: when this call changed
  the order.
- `failOrder` returns false for an order that is paid or has ended before, and changes nothing.
- `markPaid` returns false when the same payment had paid the order before. Money that has to go back throws: `OrderNotChargeableError` when
  the order has ended, and `OrderChargeConflictError` when another payment had paid it.
- End the payment at your provider before you end the order. Otherwise the buyer can still pay.
- `claimForCharge` marks that a payment starts. Only one call gets the order, so ask your provider for the payment after it.

`@openprim/commerce-checkout` does all of this for you.

[Order statuses and order history in TypeScript](https://openprim.net/guides/order-statuses-and-history-typescript) follows an order from the cart to the parcel, and says which call sets which status.

## What an order keeps

Who asks decides what `getOrderById` and `listOrders` give:

- **With `orders.manage`:** everything.
- **A buyer** gets their order without `splits`, which say how the money is shared out.
- **A seller** gets a `VendorOrder`: their own lines and splits, and no `buyerRef`. The name and the address are with the parcel. With a
  `vendorId` the result can be either, because sellers buy things, too: `if ('buyerRef' in order)` tells them apart.
- **The steps of the delivery** in `fulfillmentState.steps`: buyers and sellers get `kind`, `lineId`, `status`, `carrierName`,
  `trackingNumber`, `trackingUrl` and `sentAt` of each step, as far as you saved them as text with `recordStep`. Everything else in a
  step is for your server.

`getOrderById`, `listOrders` and `createOrder` return when an order was made (`createdAt`) and paid (`paidAt`). An order can also keep
the name of each product and what the buyer paid for it, so that an order page does not change with your catalog:

```ts
await createOrder(tx, {
  idempotencyKey, buyerRef, currency: 'EUR', priceMode: 'inclusive',
  subtotal: 2521n, shipping: 420n, tax: 559n, discount: 0n, total: 3500n,
  lines: [{
    variantId, kind: 'physical', qty: 2, unitPrice: 1261n, lineTotal: 2521n, currency: 'EUR',
    title: 'Mug, blue', paidMinor: 3000n, taxMinor: 479n, taxEvidence: { country: 'DE', percent: '19' },
  }],
  shippingTaxMinor: 80n,
  splits: [{ vendorId: null, amount: 3500n, funder: 'platform' }],
})
```

- All of these fields are optional. Give `paidMinor` and `taxMinor` for every line or for none. Orders without them have null there.
- `paidMinor` is the price with its tax and without its discount. The lines, `shipping` and `shippingTaxMinor` have to add up to the
  total, and the taxes to `tax`. Otherwise `createOrder` throws `OrderIntegrityError`. A discount on shipping lowers `shipping`.
- A line with `taxMinor` may have a `lineTotal` that its pieces do not divide, as above: 12.61 twice is 25.22.
- A retry with the same key may bring another name, evidence or `taxRef`. It gets the first order back. Other amounts are a conflict.
- `taxEvidence`, `shippingTaxEvidence` and `taxRef` are saved for your invoices. Read them from the tables: the calls above leave them
  out, because their result often goes to the browser.

These are new columns. Run `pushSchema` or your Drizzle migration before you deploy the new version. Nothing in old orders changes.

`markFulfilled(tx, orderId)` moves a `paid` order to `fulfilled` once everything was sent. An order with a refund keeps its status and
the call returns false, so you do not lose sight of the refund.

## Refunds made elsewhere

When you send money back on your payment provider's own site, save it with its ID there. It counts for the limits below, and nothing
is sent. For an order that belongs to a purchase, use `requestOrderRefund` instead.

```ts
import { recordRefund } from '@openprim/commerce-orders/returns'

await db.transaction((tx) => recordRefund(tx, { orderId, providerRef: 're_123', amount: 1500n }))
```

### When a refund fails later

A bank can send a refund back days after your provider made it. Then you have the money, and the buyer still waits for it:

```ts
import { recordRefundFailed } from '@openprim/commerce-orders/returns'
import { dbLedger } from '@openprim/ledger'

// In the `dispatch` of your webhook.
if (event.kind === 'refund_failed') {
  await db.transaction(async (tx) => {
    await confirmRefundFailed(event.refundKey, event, { ledger: dbLedger(tx) })
    await recordRefundFailed(tx, { orderId, providerRef: event.providerRef, amount: event.amount })
  })
}
```

The refund doesn't count any more. The order has the status it had before, and its vouchers and downloads can be used again. Then pay
the buyer in another way, and save that with `recordRefund`: `providerRef` is the ID of the new payment, and `intentId` the refund that
failed (`refund_intent.id`). The same lines are refunded again.

It refuses an order that belongs to a purchase. For those, record the outcome of the refund, as the README of
`@openprim/commerce-marketplace` shows.

## Refund limits

`executeRefund` refuses with `REFUND_EXCEEDS_PAID` when a refund is more than the order has left, or more than the buyer can have
paid for a line. `context.orderLineId` names that line.

```ts
// Two mugs for 30.00 in an order of 120.00. Their line keeps the price before tax, 25.22, and the order has 19.15 of tax.
await executeRefund(db, user, orderId, [{ orderLineId: mugs, qty: 2, amount: 3000n }], refund)
// the mugs are paid back

await executeRefund(db, user, orderId, [{ orderLineId: mugs, qty: 1, amount: 4500n }], refund)
// RefundExceedsPaidError
```

If your orders keep `paidMinor`, the limit of a line is exactly that, and shipping as far as other lines did not use it.

Without it, an order does not know the tax or the discount of each line. The limit is what can be said for certain then: the line's
own price, and the order's tax and shipping as far as other lines did not use them. It never refuses what the buyer paid, whatever
the tax rates, but in a large order it can let through more than one small line cost. Work out the amount in your app.

- Shipping goes on any line.
- The refund that gives back the last of the order may be on any line.
- A vendor who shares the order with others also stays within what was paid for their lines, without shipping. When the lines do
  not know that, it is their share by value.

## Refunds in your ledger

If you keep a ledger, book each refund with `confirmRefund` from `@openprim/billing`. You can do it after `executeRefund`, in your
Stripe webhook, or in both. It counts once:

```ts
const ledger = dbLedger(db) // from @openprim/ledger

const result = await executeRefund(db, user, orderId, lines, payments.refund, { operationId, lookup: payments })
if (result.kind === 'refunded') await confirmRefund(result.refundKey, result, { ledger })

// In the `dispatch` of `ingestWebhook`
if (event.kind === 'refund') await confirmRefund(event.refundKey, event, { ledger })
```

Pass the whole result and the whole event, as above. PayPal's webhook doesn't report refunds of orders this way, and Morning has no
refunds, so there you book the result.

If you book in a transaction at `repeatable read` or `serializable`, run the whole transaction again when Postgres reports `40001`.
Somebody else has just booked the same refund then, and the new try finds it.

### Find refunds that were booked twice

Earlier versions could book a Stripe refund twice when an app did both. The money went out once, but the ledger took it off twice.
This query finds refunds with more than one entry of the same amount, and changes nothing:

```sql
WITH booked AS (
  SELECT e.idempotency_key, e.currency, e.delta, coalesce(r.provider_ref, split_part(e.idempotency_key, ':', 3)) AS refund
  FROM ledger_entries e
  LEFT JOIN refund_intent r ON r.refund_key = e.idempotency_key
  WHERE starts_with(e.idempotency_key, 'refund:') AND e.delta < 0
)
SELECT refund, currency, -delta AS amount, (count(*) - 1) * -delta AS too_much, array_agg(idempotency_key) AS keys
FROM booked
WHERE refund ~ '^(re|pyr)_'
  AND NOT EXISTS (SELECT FROM ledger_entries c WHERE c.idempotency_key = 'correction:' || refund || ':' || (-booked.delta))
GROUP BY refund, currency, delta
HAVING count(*) > 1
```

**Look at each row before you correct it.** `keys` tells you what was booked:

- Twice the same refund: one key has the charge key of the payment, like `refund:charge%3A…:re_…`. The other has the payment's ID,
  like `refund:pi_…:re_…`, or only the ID of the request, like `refund:1b9d6bcd-…`.
- Two different things: your app also books a seller's share under a key of its own, like `refund:seller-a:re_…`. The query shows it
  when the share is as high as the whole refund, or as another share. Such a row is right, so leave it.

Book such shares with `ledger.append`. `confirmRefund` is for the refund itself, and takes a share as high as the whole refund for it.

Update first. Then add the amount back for each row that is wrong and that you haven't corrected some other way. Don't delete
entries, because a ledger has to show what happened:

```ts
await ledger.append({
  key: `correction:${row.refund}:${row.amount}`,
  delta: BigInt(row.too_much),
  currency: row.currency,
  reason: `Refund ${row.refund} was booked twice`,
})
```

The query leaves out a row that has this entry, so you can run it again.

### Pure browser contract

Import `ORDER_STATUSES`, `isOrderStatus` and the structural order error guards from
`@openprim/commerce-orders/contract` when validating browser wire data. They are
the original functions and values, not duplicate client enums. DTO/error types are also
re-exported; persistence, schema handles and server effects are absent. The root export
remains compatible for backend consumers. `commerce-orders-react` uses this contract
without changing its existing amount/status revival rules.

## Explicit net shipping

NewOrder accepts `shipping` as nonnegative bigint minor units; omitted and zero are the same
legacy request. Returned Order snapshots always carry `shipping`. Merchandise lines still
sum to subtotal; `subtotal + shipping + tax - discount` equals total, and all splits sum
to that total. Shipping is not a synthetic SKU or a subtraction from merchandise.

The order factory owns a copied, bounded request before its first await. Caller mutation
cannot alter later line/split writes. Valid historical absent/zero-shipping creation hashes
remain unchanged; positive shipping is part of the immutable idempotent request. Upgrade
the owned schema before the runtime and update wire readers rather than treating a missing
column as free shipping. Existing payments and refund state machines are unaffected by
this representation change. Tender allocation and per-line refund economics remain separate
financial/checkout capabilities; a shipping field alone does not implement those flows.

## Financed orders and component refunds

`@openprim/commerce-orders/finance` is an optional composition over the existing
orders, billing and ledger-account owners. Install and migrate orders and accounts first,
then register `orderFinanceSchema` and run `pushOrderFinanceSchema`. Legacy rows keep their
unmanaged marker and original hashes. The optional packages are not needed by root-only
order consumers.

Bind a pending order to its immutable original merchandise and shipping components,
configured rate evidence, exact tax/vendor/platform funding, and cash or already-reserved
buyer account principal. A component's seller and original line values must match its real
order line; the complete totals and seller splits must conserve the root order. Never use
frontend fields as the source of rates, paid status, account ownership or seller commission.

`bindOrderFinance` claims no new account value. `recordOrderPayment` accepts only the exact
verified external provider/currency/amount/reference or the explicit account-only mode,
consumes original credit once, posts only real cash and marks the full economic order paid
in one transaction. Call the actual payment provider outside the transaction and persist
its verified facts before forwarding evidence. Lost or ambiguous provider outcomes require
provider reconciliation; they are not proof of cancellation.

Refunds use `requestOrderRefund`, `claimOrderRefundDispatch` and `recordOrderRefundOutcome`.
Request authorization derives the administrator or vendor identity server-side and checks
every item. One unresolved refund per order retains both the original root claim and each
component's remaining capacity. The dispatch winner receives immutable provider request
data for submission outside the transaction; repeated dispatch returns null. Unknown or
pending outcomes retain capacity. Only an actual definitive provider rejection frees the
claim for a new operation. A network exception is unknown, not definitive failure.

A bank can send a refund back after it succeeded. Record it with the provider's ID of that refund:
`{ kind: 'definite_failure', provider, code: 'SENT_BACK', providerRef: event.providerRef }`. Then the refund is `failed`, its items can
be refunded again, and the ledger has a second entry that cancels the first. The same message counts once. To pay the buyer in another
way, request a new refund, and record it as `refunded` with the ID of the new payment as `providerRef`. When a part of the purchase was
paid with credit, this is refused with `ORDER_FINANCE_CONFLICT`: the refund stays as it is, so only pay the buyer the part in money.

Settlement returns cash and credit to their original sources using the frozen component
allocation. It restores account principal rather than minting new earnings. Cumulative
refund targets are derived from the original values, never from repeatedly rounded deltas.
Payment, refund intent, item projections and existing ledger effects commit atomically;
failed writes leave no partial money or status changes. Handle typed errors outside the
transaction callback; catching a failed nested operation cannot authorize the outer commit.

Full finance allocation reads are administrative. Buyer refund views expose safe outcome
amounts; a seller can read a refund only when all included components belong to that seller.
The unresolved selector is a bounded service operation for the existing jobs system, not a
public endpoint or resubmission loop. Never expose account targets, charge keys or raw
provider errors through buyer-facing routes.

Managed root markers prevent old checkout settlement, stuck-charge selection and legacy
refund execution/sweeps from interpreting a split-tender order as a cash-only order. The
full checkout composition must call these owned finance operations and implement the actual
source/provider adapters. This module alone is not a live payment integration, seller
payout engine or complete marketplace acceptance.
