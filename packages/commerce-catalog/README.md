# Commerce catalog

Products, variants, categories and prices in any currency for an ecommerce app in TypeScript, in your own Postgres with Drizzle. Visitors see what's published, and your admin pages see the rest.

More on the package page: [openprim.net/packages/commerce-catalog](https://openprim.net/packages/commerce-catalog)

```sh
npm install @openprim/commerce-catalog @openprim/db drizzle-orm
```

```ts
import { listProducts, pushSchema, upsertProduct } from '@openprim/commerce-catalog'
import { replaceProductVariants } from '@openprim/commerce-catalog/variants'

await pushSchema(db) // makes the tables, once. Or use your Drizzle migrations.

const mug = await upsertProduct(db, { kind: 'physical', slug: 'blue-mug', title: 'Blue mug', status: 'active' })
await db.transaction((tx) => replaceProductVariants(tx, {
  productId: mug.id,
  variants: [{ sku: 'blue-mug', status: 'active', attributes: {}, prices: [{ currency: 'EUR', amount: 1500n, priceMode: 'inclusive' }] }],
}))

const { items } = await listProducts(db, { audience: 'public' })
```

`db` is a client of `@openprim/db`. Amounts are in the smallest unit: `1500n` is 15.00 EUR.

## Lists

```ts
import { listProducts } from '@openprim/commerce-catalog'

const { items, nextCursor } = await listProducts(db, { audience: 'public', category: 'mugs', limit: 24 })
const next = nextCursor && await listProducts(db, { audience: 'public', category: 'mugs', limit: 24, cursor: nextCursor })
```

The oldest products come first, so new ones are at the end and every product comes once. `total: true` also counts all that match. A cursor
that isn't one of ours is a `ProductValidationError`.

## Bounded batch reads

`getProductsByIds(q, ids, { audience, vendorId?, now? })` is the bulk counterpart of the
existing single-product read. It accepts up to256 unique UUIDs, copies the explicit options
before asynchronous queries, preserves requested ID order and omits missing/hidden records.
It uses the original product, variant and price hydration in bounded batch queries. Public
visibility still applies even when a requested ID came from another query; malformed inputs
reject with the existing typed ProductValidationError instead of widening access.

The returned native Product/Variant/VariantPrice types retain bigint amounts and explicit
price modes. A public batch excludes unpublished products and archived variants. Market
and seller eligibility beyond generic catalog publication are separate owner capabilities,
including commerce-marketplace/catalog. The batch is a read operation, not a stock hold or
an immutable checkout price guarantee.

Native product, variant, explicit currency pricing and public/admin read contracts. The root
module is headless; optional capabilities are separate public subpaths. Use the documented
schema/migrations and native write operations, not application-private copies of the engine.
