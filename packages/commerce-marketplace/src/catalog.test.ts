import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { createPgliteClient } from '@openprim/db/pglite'
import { pushSchema as pushCatalog, product, variant, variantPrice, type Product } from '@openprim/commerce-catalog'
import { pushSchema as pushInventory } from '@openprim/commerce-inventory'
import { system } from '@openprim/util/actor'
import { pushSchema } from './migrate.js'
import { vendor } from './schema.js'
import { applyAsVendor, approveVendor, suspendVendor } from './vendor.js'
import { createVendorListing, marketplaceListingDbSchema, type CreateVendorListingInput } from './listings.js'
import { listPublicMarketplaceProducts, getPublicMarketplaceProduct, MarketplaceCatalogError, isMarketplaceCatalogError } from './catalog.js'

let db: ReturnType<typeof createPgliteClient<typeof marketplaceListingDbSchema>>
const market = { currency: 'USD', priceMode: 'exclusive' as const }
beforeAll(async () => { db = createPgliteClient({ schema: marketplaceListingDbSchema }); await pushSchema(db); await pushCatalog(db); await pushInventory(db) })
beforeEach(async () => { await db.execute(sql`TRUNCATE vendor, product, inventory_item CASCADE`) })
afterAll(async () => { await db?.$client.close() })
async function seller() {
  const actor = { userId: crypto.randomUUID(), capabilities: [] }, created = await db.transaction(tx => applyAsVendor(tx, { ownerUserId: actor.userId, name: 'Public Seller' }))
  await db.transaction(tx => approveVendor(tx, system, created.id))
  return { actor, id: created.id }
}
async function listing(owner: Awaited<ReturnType<typeof seller>>, title = 'Original item', amount = 1000n): Promise<Product> {
  const input: CreateVendorListingInput = { product: { kind: 'physical', slug: `item-${crypto.randomUUID()}`, title, status: 'active' }, variants: [
    { sku: `first-${crypto.randomUUID()}`, status: 'active', attributes: { size: 'M' }, quantityTotal: 0,
      prices: [{ currency: 'USD', amount, priceMode: 'exclusive' }, { currency: 'EUR', amount: 900n, priceMode: 'inclusive' }] },
    { sku: `other-${crypto.randomUUID()}`, status: 'active', attributes: { size: 'L' }, quantityTotal: 10,
      prices: [{ currency: 'EUR', amount: 1800n, priceMode: 'inclusive' }] },
  ] }
  return (await db.transaction(tx => createVendorListing(tx, owner.actor, input))).product
}
const get = (id: string) => getPublicMarketplaceProduct(db, { productId: id, ...market })
describe('seller-aware public marketplace catalog', () => {
  it('returns only approved seller data and the actual requested active variant prices, never private metadata', async () => {
    const owner = await seller(), item = await listing(owner)
    const result = await get(item.id)
    expect(result?.seller).toEqual({ id: owner.id, name: 'Public Seller' })
    expect(result?.product.variants).toHaveLength(1)
    expect(result?.product.variants[0]?.prices).toEqual([{ currency: 'USD', amount: 1000n, priceMode: 'exclusive' }])
    expect(JSON.stringify(result, (_key, value: unknown) => typeof value === 'bigint' ? value.toString() : value)).not.toContain(owner.actor.userId)
    expect(result?.seller).not.toHaveProperty('commissionBps')
    expect(result).not.toHaveProperty('inventory')
    const euro = await getPublicMarketplaceProduct(db, { productId: item.id, currency: 'EUR', priceMode: 'inclusive' })
    expect(euro?.product.variants).toHaveLength(2)
    expect(await getPublicMarketplaceProduct(db, { productId: item.id, currency: 'EUR', priceMode: 'exclusive' })).toBeNull()
  })
  it('composes direct public reads with genuine and nested native transaction handles', async () => {
    const owner = await seller(), item = await listing(owner)
    const expected = await get(item.id)
    expect(expected).not.toBeNull()
    expect(await db.transaction(tx => getPublicMarketplaceProduct(tx, { productId: item.id, ...market }))).toEqual(expected)
    expect(await db.transaction(tx => tx.transaction(nested => getPublicMarketplaceProduct(nested, { productId: item.id, ...market })))).toEqual(expected)
  })
  it('keeps paginated public predicates and current seller visibility inside native transactions', async () => {
    const owner = await seller(), item = await listing(owner)
    const expected = await listPublicMarketplaceProducts(db, { ...market, limit: 2 })
    expect(await db.transaction(tx => listPublicMarketplaceProducts(tx, { ...market, limit: 2 }))).toEqual(expected)
    await db.transaction(async tx => {
      await tx.update(vendor).set({ status: 'suspended' }).where(eq(vendor.id, owner.id))
      expect(await getPublicMarketplaceProduct(tx, { productId: item.id, ...market })).toBeNull()
      expect((await listPublicMarketplaceProducts(tx, { ...market, limit: 2 })).items).toEqual([])
    })
  })

  it('hides pending, suspended, platform-owned and unpublished or unavailable records on both read paths', async () => {
    const owner = await seller(), item = await listing(owner)
    await db.transaction(tx => suspendVendor(tx, system, owner.id))
    expect(await get(item.id)).toBeNull()
    expect((await listPublicMarketplaceProducts(db, { ...market, limit: 20 })).items).toEqual([])
    await db.update(vendor).set({ status: 'pending' }).where(eq(vendor.id, owner.id))
    expect(await get(item.id)).toBeNull()
    await db.update(vendor).set({ status: 'approved' }).where(eq(vendor.id, owner.id))
    for (const change of [{ status: 'draft' as const }, { status: 'archived' as const },
      { status: 'active' as const, availableFrom: new Date('9999-01-01T00:00:00Z') },
      { status: 'active' as const, availableFrom: null, availableUntil: new Date(0) }]) {
      await db.update(product).set(change).where(eq(product.id, item.id))
      expect(await get(item.id)).toBeNull()
      expect((await listPublicMarketplaceProducts(db, { ...market, limit: 20 })).items).toEqual([])
    }
    await db.update(product).set({ status: 'active', availableFrom: null, availableUntil: null, vendorId: null }).where(eq(product.id, item.id))
    expect(await get(item.id)).toBeNull()
    expect(await get(crypto.randomUUID())).toBeNull()
  })
  it('never treats missing or archived priced variants as a purchasable display price', async () => {
    const owner = await seller(), item = await listing(owner)
    const usd = item.variants.find(value => value.prices.some(price => price.currency === 'USD'))!
    await db.update(variant).set({ status: 'archived' }).where(eq(variant.id, usd.id))
    expect(await get(item.id)).toBeNull()
    expect((await listPublicMarketplaceProducts(db, { ...market, limit: 20 })).items).toEqual([])
    await db.update(variant).set({ status: 'active' }).where(eq(variant.id, usd.id))
    await db.delete(variantPrice).where(eq(variantPrice.variantId, usd.id))
    expect(await get(item.id)).toBeNull()
  })
  it('returns exact zero-price items without claiming stock availability', async () => {
    const owner = await seller(), item = await listing(owner, 'Free item', 0n)
    expect((await get(item.id))?.product.variants[0]?.prices[0]?.amount).toBe(0n)
  })
  it('paginates a stable UUID order across sellers with no duplicate or missing page items', async () => {
    const a = await seller(), b = await seller(), ids: string[] = []
    for (let i = 0; i < 7; i++) ids.push((await listing(i % 2 ? a : b, `Product ${i}`)).id)
    const pages = []
    let cursor: string | undefined
    do {
      const page = await listPublicMarketplaceProducts(db, { ...market, limit: 2, ...(cursor ? { cursor } : {}) })
      pages.push(...page.items.map(item => item.product.id))
      cursor = page.nextCursor ?? undefined
    } while (cursor)
    expect(pages).toEqual(ids.sort())
    expect((await listPublicMarketplaceProducts(db, { ...market, limit: 64, vendorId: a.id })).items.every(item => item.seller.id === a.id)).toBe(true)
    expect((await listPublicMarketplaceProducts(db, { ...market, limit: 64, kind: 'digital' })).items).toEqual([])
  })
  it('treats search text as a literal substring rather than a wildcard or SQL expression', async () => {
    const a = await seller(), literal = await listing(a, 'Save 10%_today'), unrelated = await listing(a, 'Save everything')
    const page = await listPublicMarketplaceProducts(db, { ...market, limit: 20, query: '%_' })
    expect(page.items.map(item => item.product.id)).toEqual([literal.id])
    expect((await listPublicMarketplaceProducts(db, { ...market, limit: 20, query: "' OR TRUE --" })).items).toEqual([])
    expect((await listPublicMarketplaceProducts(db, { ...market, limit: 20, query: 'EVERYTHING' })).items.map(item => item.product.id)).toEqual([unrelated.id])
  })
  it('copies the original market and filters before awaiting a candidate query', async () => {
    const a = await seller(), b = await seller(), item = await listing(a)
    await listing(b)
    const input = { ...market, limit: 20, vendorId: a.id }
    const pending = listPublicMarketplaceProducts(db, input)
    input.vendorId = b.id; input.currency = 'EUR'
    const page = await pending
    expect(page.items.map(value => value.product.id)).toEqual([item.id])
    expect(page.items[0]?.product.variants[0]?.prices[0]?.currency).toBe('USD')
  })
  it('refuses malformed filters instead of broadening access and retains safe structural errors', async () => {
    for (const input of [{ ...market, limit: 0 }, { ...market, limit: 65 }, { ...market, limit: 1, cursor: '' },
      { ...market, limit: 1, vendorId: 'invalid' }, { ...market, limit: 1, query: ' ' }, { ...market, limit: 1, query: 'x'.repeat(101) },
      { ...market, limit: 1, audience: 'admin' }, { ...market, limit: 1, currency: 'usd' }]) {
      await expect(listPublicMarketplaceProducts(db, input)).rejects.toMatchObject({ code: 'MARKETPLACE_CATALOG_INVALID_INPUT', httpStatus: 422 })
    }
    await expect(getPublicMarketplaceProduct(db, { ...market, productId: 'invalid' })).rejects.toSatisfy(isMarketplaceCatalogError)
    const error = new MarketplaceCatalogError('MARKETPLACE_CATALOG_INVALID_INPUT', 'input')
    expect(isMarketplaceCatalogError(error)).toBe(true)
    expect(isMarketplaceCatalogError({ name: error.name, code: error.code, message: error.message, httpStatus: error.httpStatus })).toBe(true)
    expect(isMarketplaceCatalogError({ name: error.name, code: 'OTHER' })).toBe(false)
  })
})
