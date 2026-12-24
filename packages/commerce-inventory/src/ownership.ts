import { sql } from 'drizzle-orm'
import { getTransactionIdentity, type Transaction } from '@openprim/db'
import { InventoryValidationError } from './errors.js'
import { orRetry } from './retry.js'
import type { InventorySchema } from './schema.js'
import { setInventory } from './set-inventory.js'
import { assertUuid } from './types.js'

export interface OwnedInventoryInput {
  variantId: string
  vendorId: string
  quantityTotal: number | null
}

/** Preserve the declared owner even when another transaction creates the missing row. */
export function setOwnedInventory<S extends InventorySchema>(
  tx: Transaction<S>, input: OwnedInventoryInput,
): Promise<void> {
  return orRetry(() => applyOwnedInventory(tx, input))
}

async function applyOwnedInventory<S extends InventorySchema>(
  tx: Transaction<S>, input: OwnedInventoryInput,
): Promise<void> {
  getTransactionIdentity(tx)
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new InventoryValidationError('input')
  const { variantId: given, vendorId, quantityTotal } = input
  if (typeof given !== 'string') throw new InventoryValidationError('variantId')
  assertUuid(given, 'variantId')
  const variantId = given.toLowerCase()
  if (typeof vendorId !== 'string' || vendorId.length < 1 || vendorId.length > 512
    || vendorId !== vendorId.trim() || /[\u0000\uD800-\uDFFF]/u.test(vendorId)) {
    throw new InventoryValidationError('vendorId')
  }
  if (quantityTotal !== null && (typeof quantityTotal !== 'number' || !Number.isSafeInteger(quantityTotal)
    || quantityTotal < 0 || quantityTotal > 2_147_483_647)) throw new InventoryValidationError('quantityTotal')

  // Ensure first: a plain SELECT cannot lock a row which a competing creator has not committed.
  await tx.execute(sql`
    INSERT INTO inventory_item (sku_id, vendor_id, quantity_total, quantity_sold)
    VALUES (${variantId}::uuid, ${vendorId}, ${quantityTotal}, 0)
    ON CONFLICT (sku_id) DO NOTHING
  `)
  const rows = await tx.execute<{ vendor_id: string | null }>(sql`
    SELECT vendor_id FROM inventory_item WHERE sku_id=${variantId}::uuid FOR UPDATE
  `)
  if (!rows[0] || rows[0].vendor_id !== vendorId) throw new InventoryValidationError('vendorId')
  // Existing reservation-aware accounting remains the only stock mutation algorithm.
  await setInventory(tx, { variantId, vendorId, quantityTotal })
}
