# Commerce inventory

Stock for an ecommerce app in TypeScript, with Drizzle and Postgres: hold an item while the buyer pays, then sell it or put it back. When two buyers want the last one, one of them gets it and the other gets an `OversoldError`.

More on the package page: [openprim.net/packages/commerce-inventory](https://openprim.net/packages/commerce-inventory)

```sh
npm install @openprim/commerce-inventory @openprim/db drizzle-orm
```

```ts
import { consume, pushSchema, release, reserve, setInventory } from '@openprim/commerce-inventory'

await pushSchema(db) // makes the tables, once. Or use your Drizzle migrations.
await db.transaction((tx) => setInventory(tx, { variantId, quantityTotal: 10 }))

// The buyer goes to pay. Nobody else gets these two.
const { reservationId } = await db.transaction((tx) => reserve(tx, { variantId, qty: 2, holderRef: orderId, now: new Date() }))

// They paid, or they gave up.
if (paid) await db.transaction((tx) => consume(tx, reservationId))
else await db.transaction((tx) => release(tx, reservationId))
```

`db` is a client of `@openprim/db`, and `variantId` is a UUID, such as the one of a variant in `@openprim/commerce-catalog`.

[Stock that never oversells, with Drizzle and Postgres](https://openprim.net/guides/stock-that-never-oversells-drizzle-postgres) has the route that holds an item, the timer that frees old holds, and the return.

## Isolation levels

Two buyers never get the same item, whatever isolation level your transactions run at. At "read committed", the default of
PostgreSQL, the second buyer waits for the first and gets `OversoldError`.

At "repeatable read" and "serializable" a transaction sees the stock as it was when it began. If another one takes the same item
in the meantime, the functions of this package throw `StockReservationError` with the code `STOCK_RESERVATION_RETRY`. Nothing was
saved, so run the whole transaction again:

```ts
import { isRetryableStockError, reserve } from '@openprim/commerce-inventory'

async function hold(variantId: string, qty: number, holderRef: string) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await db.transaction(
        (tx) => reserve(tx, { variantId, qty, holderRef, now: new Date() }),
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

A PostgreSQL reservation ledger with one active-capacity definition: a hold counts until
it is consumed or released. Expiry alone does not make capacity available. The existing
reserve, direct commit and stock-correction operations serialize on the item row and read
a fresh child-reservation sum; do not replace them with a single-statement child-SUM CTE.
`reserve` also writes the item row when it takes stock. Keep that write: a lock alone does not
protect a transaction at a higher isolation level.

## Putting a returned item back

A refund does not touch your stock, because a returned item may be broken. Once somebody has looked at it, put it back on sale:

```ts
import { putBack } from '@openprim/commerce-inventory'

await db.transaction((tx) => putBack(tx, { key: `${refundId}:${orderLineId}`, variantId, qty: 1, reservationId }))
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

## Holds with rules of your own

`reserve`, `consume` and `release` are what a shop needs. A package that ties a hold to a payment, as the purchases of
`@openprim/commerce-marketplace` do, finds the steps they are made of in `@openprim/commerce-inventory/holds`: `lockReservation` first, then
`applyConsumption` or `applyRelease` in the same transaction.
