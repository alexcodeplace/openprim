# Commerce inventory

More on the package page: [openprim.net/packages/commerce-inventory](https://openprim.net/packages/commerce-inventory)

A PostgreSQL reservation ledger with one active-capacity definition: a hold counts until
it is consumed or released. Expiry alone does not make capacity available. The existing
reserve, direct commit and stock-correction operations serialize on the item row and read
a fresh child-reservation sum; do not replace them with a single-statement child-SUM CTE.
`reserve` also writes the item row when it takes stock. Keep that write: a lock alone does not
protect a transaction at a higher isolation level.

## Isolation levels

Two buyers never get the same item, whatever isolation level your transactions run at. At "read committed", the default of
PostgreSQL, the second buyer waits for the first and gets `OversoldError`.

At "repeatable read" and "serializable" a transaction sees the stock as it was when it began. If another one takes the same item
in the meantime, the functions of this package throw `StockReservationError` with the code `STOCK_RESERVATION_RETRY`. Nothing was
saved, so run the whole transaction again:

```ts
import { isRetryableStockError, reserve } from '@openprim/commerce-inventory'

async function hold(skuId: string, qty: number, holderRef: string) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await db.transaction(
        (tx) => reserve(tx, { skuId, qty, holderRef, now: new Date() }),
        { isolationLevel: 'repeatable read' },
      )
    } catch (error) {
      if (!isRetryableStockError(error) || attempt === 5) throw error
    }
  }
}
```

`isRetryableStockError` also knows a deadlock, and the bare error of PostgreSQL when the conflict only shows at commit. Calling
`reserve` again inside the same transaction does not help, because it keeps seeing the old stock. Charge cards and send mail
outside, since the transaction may run more than once.

Stock that comes back while such a transaction runs is not visible to it. It can get `OversoldError` for an item that has just
been released, and a new transaction gets the item.

## Putting a returned item back

A refund does not touch your stock, because a returned item may be broken. Once somebody has looked at it, put it back on sale:

```ts
import { putBack } from '@openprim/commerce-inventory'

await db.transaction((tx) => putBack(tx, { key: `${refundId}:${orderLineId}`, skuId, qty: 1, reservationId }))
```

- `reservationId` is the hold the item was sold from. No more can come back than was sold there, across all returns. Otherwise it
  throws `ReturnExceedsSoldError`. A hold that was never consumed is refused.
- If you sell with `commitStock`, there is no hold. Pass the order line: `soldOn: { ref: orderLineId, qty: 2 }`, with the quantity
  that was sold on it. Take that from the order, not from the request.
- Without either, the only limit is how many were sold of the product.
- `key` makes a retry safe: the same return counts once, and the second call returns false. Use one key per returned line.

It lowers `quantity_sold` and leaves `quantity_total` alone. Returns are kept in the new table `stock_return`. Run `pushSchema` before
you deploy. With Drizzle Kit, add `stockReturn` to your schema file if you list the tables there one by one, and run
`drizzle-kit generate` and `drizzle-kit migrate`.

## Tables made with Drizzle Kit

`uq_active_holder` allows one open hold per item and holder. Versions up to 0.1.4 left it out of the Drizzle tables, so a database
made with Drizzle Kit does not have it. The next `drizzle-kit generate` adds it. If two open holds of one holder for one item
exist, `drizzle-kit migrate` fails and changes nothing. Version 0.31 does not say why. Look for them first:

```sql
SELECT sku_id, holder_ref, array_agg(id ORDER BY created_at) AS holds FROM stock_reservation
WHERE consumed_at IS NULL AND released_at IS NULL
GROUP BY sku_id, holder_ref HAVING count(*) > 1;
```

Release the ones that no open checkout refers to with `release(tx, id)`, then run the migration again. `release` refuses a hold that
is committed to a payment. Nothing is released for you, because only your app knows which hold a checkout uses.

## Payment commitments

The optional `@openprim/commerce-inventory/commitments` entrypoint adds
`commitStockReservation`, `reconcileStockReservation` and holder-scoped `getStockReservation`.
Register the root inventory schema and run its additive upgrade before using this runtime.
Existing uncommitted holds keep their original deadlines and IDs.

```ts
import { reserve } from '@openprim/commerce-inventory'
import { commitStockReservation, reconcileStockReservation,
  type StockCommitmentReader,
} from '@openprim/commerce-inventory/commitments'

// reserve and source-line linkage belong to one authoritative checkout transaction.
const reservation = await db.transaction(async tx => {
  const held = await reserve(tx, { skuId, qty, holderRef: checkoutId, now: serverNow })
  await recordOriginalCheckoutStock(tx, checkoutId, held.reservationId, skuId, qty)
  return { reservationId: held.reservationId, holderRef: checkoutId }
})

// Before provider I/O, commit both the source and its stock promise in one transaction.
await db.transaction(async tx => {
  await commitOriginalCheckoutIntent(tx, checkoutId)
  await commitStockReservation(tx, source, reservation)
})

// A verified outcome is persisted and reconciled later, without recharging the provider.
await db.transaction(async tx => {
  await recordVerifiedCheckoutOutcome(tx, checkoutId, outcome)
  await reconcileStockReservation(tx, source, reservation)
})
```

The example host functions are source-domain adapters, not missing stock algorithms.
`StockCommitmentReader<S>` locks the actual owned checkout and reads its original
reservation/SKU/quantity linkage using the supplied active transaction. It must derive paid
or definitive cancellation from real source records, not request flags. Authentication
happens at the caller's buyer/seller/admin boundary; holderRef is derived from that owned
checkout, not freely selected client JSON. No provider I/O occurs inside the adapter.

After commitment, the ordinary expiry sweep skips the hold and legacy consume/release
refuse it. Unknown outcomes retain capacity, even after the original quote deadline. Paid
resolution consumes the original hold exactly once; definitive cancellation releases it
exactly once. A cancelled source cannot later be treated as paid without an integrity
conflict. A new commitment on an already expired/released hold fails and must roll back the
source's own commit transition. It never silently renews a quote or mints replacement stock.

The older delayed-payment strategy remains available when explicitly chosen: allocate at
settlement using the reservation-aware direct stock operation, and handle a failed claim
as unfulfillable/refund/backorder through the order workflow. Do not mix that strategy with
a protected commitment or assume consume-false means a paid order has stock backing.

All consuming paths now lock the inventory parent before the reservation and reuse the
original consumption/release SQL. The active sum, stock-counter arithmetic and oversell
checks are unchanged. Exact postconditions detect suppressed or altered database effects;
a failed nested mutation prevents the outer transaction from partially committing.

Errors are structural (`isStockReservationError` and the existing stock/transaction guards).
Unknown source/persistence failures through the new capability have safe error codes, not
raw provider/SQL payloads. Public snapshots preserve original IDs, deadlines and commitment
history. Schedule recovery through the existing checkout/outbox jobs; this module does not
introduce a payment provider, customer table, scheduler or another inventory counter.

Co-located tests and the mandatory native public-export proof cover both sweep/commit lock
orders, payment-versus-cancellation, competing stock use, legacy bypass and failed effects.
Those fixture proofs do not establish a working marketplace adapter until the actual
checkout composition is separately verified.
