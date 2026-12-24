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
await postIssue(db, { ...stock, qty: 3, method: 'weighted_average', occurredAt: new Date() })

const { qty } = await getOnHand(db, { tenantId, itemId }) // '7'
```

The example runs on PGlite, a Postgres that lives inside your process. In production, use another client from `@openprim/db`.

`transferStock`, `recordCount`, `getValuation` and `getCogs` handle transfers, counts, stock value and cost of goods. Pick weighted average or FIFO when you create an item, and read `tenantId` from the session. To hold items during checkout, use [`@openprim/commerce-inventory`](https://www.npmjs.com/package/@openprim/commerce-inventory).
