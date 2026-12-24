import assert from 'node:assert/strict'
import { eq } from 'drizzle-orm'
import { getProductsByIds, getProductById, product, pushSchema as pushCatalog, upsertProduct } from '@openprim/commerce-catalog'
import { pushSchema as pushInventory } from '@openprim/commerce-inventory'
import { applyAsVendor, approveVendor, suspendVendor, pushSchema as pushMarketplace } from '@openprim/commerce-marketplace'
import { marketplaceListingDbSchema, createVendorListing } from '@openprim/commerce-marketplace/listings'
import { listPublicMarketplaceProducts, getPublicMarketplaceProduct, isMarketplaceCatalogError } from '@openprim/commerce-marketplace/catalog'
import { system } from '@openprim/util/actor'
import { startNativeProofDatabase } from '../../../tools/native-financial-proof-db.mjs'

const harness = await startNativeProofDatabase(marketplaceListingDbSchema, async db => {
  await pushMarketplace(db); await pushCatalog(db); await pushInventory(db)
})
const { db } = harness
try {
  const sellers = [], products = []
  for (let i = 0; i < 2; i++) {
    const actor = { userId: crypto.randomUUID(), capabilities: [] }
    const vendor = await db.transaction(tx => applyAsVendor(tx, { ownerUserId: actor.userId, name: `Public seller ${i}` }))
    await db.transaction(tx => approveVendor(tx, system, vendor.id))
    const listing = await db.transaction(tx => createVendorListing(tx, actor, {
      product: { kind: 'physical', slug: `native-public-${i}`, title: i === 0 ? 'Original 50%_ offer' : 'Other original', status: 'active' },
      variants: [{ sku: `PRIMARY-${i}`, status: 'active', attributes: { size: 'M' }, quantityTotal: 0,
        prices: [{ currency: 'USD', priceMode: 'exclusive', amount: BigInt(i * 1000) }, { currency: 'EUR', priceMode: 'inclusive', amount: 1200n }] },
        { sku: `EURO-${i}`, status: 'active', attributes: { size: 'L' }, quantityTotal: 20,
          prices: [{ currency: 'EUR', priceMode: 'inclusive', amount: 2200n }] }],
    }))
    sellers.push({ actor, vendor }); products.push(listing.product)
  }
  await db.transaction(tx => upsertProduct(tx, { kind: 'physical', slug: 'platform-private', title: 'No approved vendor', status: 'active' }))
  const market = { currency: 'USD', priceMode: 'exclusive' }
  const result = await listPublicMarketplaceProducts(db, { ...market, limit: 64 })
  assert.deepEqual(result.items.map(item => item.product.id), products.map(item => item.id).sort())
  assert.equal(result.nextCursor, null)
  for (const item of result.items) {
    assert.deepEqual(Object.keys(item.vendor).sort(), ['id', 'name'])
    assert.equal(item.product.variants.length, 1)
    assert.equal(item.product.variants[0].prices.length, 1)
    assert.equal(item.product.variants[0].prices[0].currency, 'USD')
    assert.equal('inventory' in item, false)
    assert.ok(!JSON.stringify(item, (_key, value) => typeof value === 'bigint' ? value.toString() : value).includes(sellers.find(seller => seller.vendor.id === item.vendor.id).actor.userId))
  }
  assert.deepEqual(await db.transaction(tx => listPublicMarketplaceProducts(tx, { ...market, limit: 64 })), result)
  const direct = await getPublicMarketplaceProduct(db, { ...market, productId: products[0].id })
  assert.deepEqual(await db.transaction(tx => getPublicMarketplaceProduct(tx, { ...market, productId: products[0].id })), direct)
  assert.deepEqual(await db.transaction(tx => tx.transaction(nested => getPublicMarketplaceProduct(nested,
    { ...market, productId: products[0].id }))), direct)
  const first = await listPublicMarketplaceProducts(db, { ...market, limit: 1 })
  assert.ok(first.nextCursor)
  const second = await listPublicMarketplaceProducts(db, { ...market, limit: 1, cursor: first.nextCursor })
  assert.equal(second.nextCursor, null)
  assert.deepEqual([...first.items, ...second.items], result.items)
  const ids = products.map(item => item.id).reverse()
  assert.deepEqual(await getProductsByIds(db, ids, { audience: 'public' }), await Promise.all(ids.map(id => getProductById(db, id, { audience: 'public' }))))
  assert.equal((await getPublicMarketplaceProduct(db, { ...market, productId: products[0].id })).product.variants[0].prices[0].amount, 0n)
  assert.equal((await getPublicMarketplaceProduct(db, { currency: 'EUR', priceMode: 'inclusive', productId: products[0].id })).product.variants.length, 2)
  assert.equal(await getPublicMarketplaceProduct(db, { currency: 'EUR', priceMode: 'exclusive', productId: products[0].id }), null)
  assert.deepEqual((await listPublicMarketplaceProducts(db, { ...market, limit: 10, query: '%_' })).items.map(item => item.product.id), [products[0].id])
  await db.transaction(async tx => {
    await suspendVendor(tx, system, sellers[0].vendor.id)
    assert.equal(await getPublicMarketplaceProduct(tx, { ...market, productId: products[0].id }), null)
    assert.equal((await listPublicMarketplaceProducts(tx, { ...market, limit: 64 })).items.some(item => item.vendor.id === sellers[0].vendor.id), false)
  })
  assert.equal(await getPublicMarketplaceProduct(db, { ...market, productId: products[0].id }), null)
  await db.update(product).set({ status: 'draft' }).where(eq(product.id, products[1].id))
  assert.deepEqual((await listPublicMarketplaceProducts(db, { ...market, limit: 64 })).items, [])
  assert.equal(await getPublicMarketplaceProduct(db, { ...market, productId: crypto.randomUUID() }), null)
  await assert.rejects(listPublicMarketplaceProducts(db, { ...market, limit: 1, audience: 'admin' }), isMarketplaceCatalogError)
  console.log('SMOKE PASS: native public marketplace catalog, approved seller SQL scope, original batched catalog hydration, explicit two-market prices, literal search, stable UUID pagination and genuine nested transaction visibility')
} finally { await harness.stop() }
