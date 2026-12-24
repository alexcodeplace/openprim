# @openprim/inventory

Stock across several locations: receipts, transfers, counts and cost of goods.

More on the package page: [openprim.net/packages/inventory](https://openprim.net/packages/inventory)

```sh
npm install @openprim/inventory @openprim/db drizzle-orm @electric-sql/pglite
```

```ts
import { getOnHand, inventorySchema, postIssue, postReceipt, pushSchema, stockItem, stockLocation } from '@openprim/inventory'
import { pglite } from '@openprim/db/pglite'

const db = pglite(inventorySchema)
await pushSchema(db)

const tenantId = crypto.randomUUID()
const locationId = crypto.randomUUID()
const itemId = crypto.randomUUID()
await db.insert(stockLocation).values({ id: locationId, tenantId, name: 'Main warehouse' })
await db.insert(stockItem).values({ id: itemId, tenantId, name: 'Oak table' })

const stock = { tenantId, itemId, locationId }
await postReceipt(db, { ...stock, qty: 10, unitCost: 80, occurredAt: new Date() })
await postIssue(db, { ...stock, qty: 3, method: 'weighted_average', allowNegative: false, occurredAt: new Date() })

const { qty } = await getOnHand(db, { tenantId, itemId }) // '7'
```

**Pass `allowNegative: false` to `postIssue` if you only sell what is there.** It then throws an `OversoldError` when the stock is too low. Without it, `postIssue` sells more than there is: the stock goes below zero, and the cost of those goods is a guess until the next ones arrive.

**Was something entered by mistake? `reverseMovement` takes it back by its `holderRef`, once.** A receipt with a wrong price goes out at that price, and what was sold or moved since then gets the cost that it has without it, on the day of the reversal. **Post the receipt with the right price first, and then reverse the wrong one.** The other way round, goods that are gone already are missing for a while. Their cost is a guess until the next ones arrive, and `getCogs` counts that correction, also when the goods were moved or written off and not sold.

**Pass a `holderRef` to `postAdjustment`, an ID of your own for each adjustment.** Without it, `reason` is the ID: a second broken mug with the same reason, item, location and quantity is taken for the first one, so nothing is booked and no error tells you. With a `holderRef`, `reason` is only text and isn't saved, so keep it with your ID.

**Did you use version 0.1.7 or earlier, and sell goods before they arrived?** Wrong costs that it booked for those sales stay in `getCogs`, and the FIFO stock value for days between several such sales can be off. A receipt whose goods were booked that way may only be reversible at the cost of the oldest goods.

The example runs on PGlite, a Postgres that lives inside your process. In production, use another client from `@openprim/db`.

`transferStock`, `recordCount`, `getValuation` and `getCogs` handle transfers, counts, stock value and cost of goods. `getCogs` counts sales and goods that a count found missing, but no transfers or adjustments. Extra goods that a count finds raise the stock value, and don't lower the cost. With the weighted average they are booked at cost 0 when the count finds them at zero stock, while FIFO takes the last known cost. Pick weighted average or FIFO when you create an item, and read `tenantId` from the session. To hold items during checkout, use [`@openprim/commerce-inventory`](https://www.npmjs.com/package/@openprim/commerce-inventory).
