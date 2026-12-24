import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createPgliteClient } from '@openprim/db/pglite'
import type { Transaction } from '@openprim/db'
import { inventorySchema, type InventorySchema } from './schema.js'
import { pushSchema } from './migrate.js'
import { setInventory } from './set-inventory.js'
import { reserve } from './reserve.js'
import { commitStock } from './commit-stock.js'
import { setOwnedInventory } from './ownership.js'

describe('owner-bound inventory writes', () => {
  let db: ReturnType<typeof createPgliteClient<InventorySchema>>
  beforeAll(async () => { db = createPgliteClient({ schema: inventorySchema }); await pushSchema(db) })
  afterAll(async () => { await db?.$client.close() })
  async function row(variantId: string) {
    const result = await db.execute(sql`SELECT vendor_id, quantity_total, quantity_sold FROM inventory_item WHERE sku_id=${variantId}::uuid`)
    return (Array.isArray(result) ? result : result.rows)[0]
  }
  it('initializes and updates only the declared owner while supporting explicit unlimited stock', async () => {
    const variantId = crypto.randomUUID()
    await db.transaction(tx => setOwnedInventory(tx, { variantId, vendorId: 'seller-a', quantityTotal: 5 }))
    expect(await row(variantId)).toMatchObject({ vendor_id: 'seller-a', quantity_total: 5, quantity_sold: 0 })
    await db.transaction(tx => setOwnedInventory(tx, { variantId, vendorId: 'seller-a', quantityTotal: null }))
    expect(await row(variantId)).toMatchObject({ vendor_id: 'seller-a', quantity_total: null })
  })
  it('does not reassign foreign or unattributed existing stock', async () => {
    for (const vendorId of ['seller-a', null]) {
      const variantId = crypto.randomUUID()
      await db.transaction(tx => setInventory(tx, { variantId, vendorId, quantityTotal: 5 }))
      await expect(db.transaction(tx => setOwnedInventory(tx, { variantId, vendorId: 'seller-b', quantityTotal: 99 })))
        .rejects.toMatchObject({ code: 'INVENTORY_VALIDATION', field: 'vendorId' })
      expect(await row(variantId)).toMatchObject({ vendor_id: vendorId, quantity_total: 5 })
    }
  })
  it('preserves sold and reserved promises through the existing stock algorithm', async () => {
    const variantId = crypto.randomUUID()
    await db.transaction(tx => setOwnedInventory(tx, { variantId, vendorId: 'seller-a', quantityTotal: 10 }))
    await db.transaction(tx => commitStock(tx, variantId, 2))
    await db.transaction(tx => reserve(tx, { variantId, qty: 3, holderRef: 'buyer', now: new Date() }))
    await expect(db.transaction(tx => setOwnedInventory(tx, { variantId, vendorId: 'seller-a', quantityTotal: 4 })))
      .rejects.toMatchObject({ code: 'INVENTORY_VALIDATION', field: 'quantityTotal' })
    expect(await row(variantId)).toMatchObject({ quantity_total: 10, quantity_sold: 2 })
    await db.transaction(tx => setOwnedInventory(tx, { variantId, vendorId: 'seller-a', quantityTotal: 5 }))
    expect(await row(variantId)).toMatchObject({ quantity_total: 5, quantity_sold: 2 })
  })
  it('validates and copies input before a database wait', async () => {
    const input = { variantId: crypto.randomUUID(), vendorId: 'seller-a', quantityTotal: 5 }
    const id = input.variantId
    await db.transaction(async tx => {
      const pending = setOwnedInventory(tx, input)
      input.vendorId = 'changed'; input.quantityTotal = 90
      await pending
    })
    expect(await row(id)).toMatchObject({ vendor_id: 'seller-a', quantity_total: 5 })
    for (const bad of [
      { variantId: 'bad', vendorId: 'seller-a', quantityTotal: 1 },
      { variantId: crypto.randomUUID(), vendorId: '', quantityTotal: 1 },
      { variantId: crypto.randomUUID(), vendorId: 'bad\u0000', quantityTotal: 1 },
      { variantId: crypto.randomUUID(), vendorId: 'seller-a', quantityTotal: 2147483648 },
      { variantId: crypto.randomUUID(), vendorId: 'seller-a', quantityTotal: -1 },
    ]) await expect(db.transaction(tx => setOwnedInventory(tx, bad))).rejects.toMatchObject({ code: 'INVENTORY_VALIDATION' })
  })
  it('rejects plain and expired transaction handles before touching stock', async () => {
    let expired: Transaction<InventorySchema> | undefined
    await db.transaction(async tx => { expired = tx })
    for (const tx of [db, expired, {}]) {
      await expect(setOwnedInventory(tx as Transaction<InventorySchema>, { variantId: crypto.randomUUID(), vendorId: 'seller-a', quantityTotal: 1 }))
        .rejects.toMatchObject({ code: 'transaction-capability' })
    }
  })
})
