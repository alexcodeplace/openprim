import assert from 'node:assert/strict'
import { createPgliteClient } from '@openprim/db/pglite'
import { pushSchema as catalogSchema, getProductById } from '@openprim/commerce-catalog'
import { pushSchema as inventorySchema, reserve } from '@openprim/commerce-inventory'
import { applyAsVendor, approveVendor, pushSchema as marketplaceSchema } from '@openprim/commerce-marketplace'
import { createVendorListing, getVendorListing, updateVendorListing, marketplaceListingDbSchema } from '@openprim/commerce-marketplace/listings'
import { system } from '@openprim/util/actor'

const db = createPgliteClient({ schema: marketplaceListingDbSchema })
try {
  await catalogSchema(db); await inventorySchema(db); await marketplaceSchema(db)
  const owner = { userId: crypto.randomUUID(), capabilities: [] }, other = { userId: crypto.randomUUID(), capabilities: [] }
  for (const actor of [owner, other]) {
    const seller = await db.transaction(tx => applyAsVendor(tx, { ownerUserId: actor.userId, name: 'Smoke seller' }))
    await db.transaction(tx => approveVendor(tx, system, seller.id))
  }
  const product = await db.transaction(tx => createVendorListing(tx, owner, {
    product: { kind: 'physical', title: 'Independent listing', slug: 'independent-listing', status: 'active' },
    variants: [{ sku: 'ONE', status: 'active', attributes: { size: 'M' }, quantityTotal: 5,
      prices: [{ currency: 'JPY', amount: 1400n, priceMode: 'inclusive' }] }],
  }))
  const variantId = product.product.variants[0].id
  assert.equal(product.inventory[0].quantityTotal, 5)
  await assert.rejects(getVendorListing(db, other, product.product.id), { code: 'VENDOR_PRODUCT_NOT_FOUND' })
  await assert.rejects(db.transaction(tx => updateVendorListing(tx, other, product.product.id, { patch: { title: 'Foreign' } })), { code: 'VENDOR_PRODUCT_NOT_FOUND' })
  await db.transaction(tx => reserve(tx, { variantId, qty: 3, holderRef: 'smoke-buyer', now: new Date() }))
  await assert.rejects(db.transaction(tx => updateVendorListing(tx, owner, product.product.id, {
    patch: { title: 'Must roll back' }, variants: [{ ...product.product.variants[0], quantityTotal: 2 }],
  })), { code: 'INVENTORY_VALIDATION' })
  assert.deepEqual(await getVendorListing(db, owner, product.product.id), product)
  const archived = await db.transaction(tx => updateVendorListing(tx, owner, product.product.id, {
    patch: { status: 'archived' }, variants: [],
  }))
  assert.equal(archived.product.variants[0].id, variantId)
  assert.equal(archived.product.variants[0].status, 'archived')
  assert.deepEqual(archived.inventory, product.inventory)
  assert.equal(await getProductById(db, product.product.id, { audience: 'public' }), null)
  console.log('SMOKE PASS: commerce-marketplace/listings + commerce-catalog/variants + commerce-inventory/ownership, independent public-entrypoint composition')
} finally { await db.$client.close() }
