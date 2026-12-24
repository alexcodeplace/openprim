import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { pglite } from '@openprim/db/pglite'
import type { PostgresTransaction } from '@openprim/db'
import { pushSchema } from './migrate.js'
import { catalogSchema, variant, variantPrice, type CatalogSchema } from './schema.js'
import { setVariantPrices, upsertProduct } from './writes.js'
import type { VariantPrice } from './types.js'

describe('catalog atomic price replacement', () => {
  let db: ReturnType<typeof pglite<CatalogSchema>>
  beforeAll(async () => { db = pglite(catalogSchema); await pushSchema(db) })
  afterAll(async () => { await db?.$client.close() })
  const price: VariantPrice = { currency: 'USD', amount: 1000n, priceMode: 'exclusive' }
  async function seed() {
    const p = await upsertProduct(db, { kind: 'physical', slug: `price-${crypto.randomUUID()}`, title: 'Priced' })
    const [v] = await db.insert(variant).values({ productId: p.id, sku: 'A' }).returning()
    await db.insert(variantPrice).values({ variantId: v!.id, ...price })
    return v!.id
  }
  it('requires an authentic transaction before deleting prior prices', async () => {
    const id = await seed()
    await expect(setVariantPrices(db as unknown as PostgresTransaction<CatalogSchema>, id, []))
      .rejects.toMatchObject({ code: 'transaction-capability' })
    expect(await db.select().from(variantPrice).where(eq(variantPrice.variantId, id))).toMatchObject([{ ...price }])
  })
  it('rejects duplicate currencies with a typed error and preserves the original set', async () => {
    const id = await seed()
    await expect(db.transaction(tx => setVariantPrices(tx, id, [price, price])))
      .rejects.toMatchObject({ code: 'PRODUCT_VALIDATION' })
    expect(await db.select().from(variantPrice).where(eq(variantPrice.variantId, id))).toMatchObject([{ ...price }])
  })
  it('rejects missing variants rather than writing orphan price rows', async () => {
    const id = crypto.randomUUID()
    await expect(db.transaction(tx => setVariantPrices(tx, id, [price])))
      .rejects.toMatchObject({ code: 'PRODUCT_VALIDATION', field: 'variantId' })
    expect(await db.select().from(variantPrice).where(eq(variantPrice.variantId, id))).toEqual([])
  })
  it('replaces, then explicitly clears, the whole price set inside a transaction', async () => {
    const id = await seed()
    await db.transaction(tx => setVariantPrices(tx, id, [{ currency: 'EUR', amount: 2500n, priceMode: 'inclusive' }]))
    expect(await db.select().from(variantPrice).where(eq(variantPrice.variantId, id))).toMatchObject([{ currency: 'EUR', amount: 2500n }])
    await db.transaction(tx => setVariantPrices(tx, id, []))
    expect(await db.select().from(variantPrice).where(eq(variantPrice.variantId, id))).toEqual([])
  })
})
