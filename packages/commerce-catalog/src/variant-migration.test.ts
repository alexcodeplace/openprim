import { eq, sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { pglite } from '@openprim/db/pglite'
import { pushSchema } from './migrate.js'
import { catalogSchema, variant, variantPrice } from './schema.js'

// Real old schema fixture: no status column, stable variant and relational price identities.
describe('variant lifecycle forward migration', () => {
  it('adds active status to old variants without changing identity or precise prices', async () => {
    const db = pglite(catalogSchema)
    try {
      const id = crypto.randomUUID(), productId = crypto.randomUUID()
      await db.execute(sql`CREATE TABLE variant (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), product_id uuid NOT NULL, sku text NOT NULL,
        attributes jsonb NOT NULL DEFAULT '{}'::jsonb, created_at timestamptz(3) NOT NULL DEFAULT now()
      )`)
      await db.execute(sql`CREATE TABLE variant_price (
        variant_id uuid NOT NULL, currency text NOT NULL, amount bigint NOT NULL,
        price_mode text NOT NULL, PRIMARY KEY(variant_id,currency)
      )`)
      await db.execute(sql`INSERT INTO variant(id,product_id,sku) VALUES(${id}::uuid,${productId}::uuid,'OLD')`)
      await db.execute(sql`INSERT INTO variant_price VALUES(${id}::uuid,'USD',9007199254740993,'exclusive')`)
      await pushSchema(db)
      await pushSchema(db)
      expect(await db.select().from(variant).where(eq(variant.id, id)))
        .toMatchObject([{ id, productId, sku: 'OLD', status: 'active' }])
      expect(await db.select().from(variantPrice).where(eq(variantPrice.variantId, id)))
        .toMatchObject([{ amount: 9_007_199_254_740_993n }])
      await expect(db.execute(sql`UPDATE variant SET status='invalid' WHERE id=${id}::uuid`)).rejects.toThrow()
      expect((await db.select().from(variant).where(eq(variant.id, id)))[0]?.status).toBe('active')
    } finally { await db.$client.close() }
  })
})
