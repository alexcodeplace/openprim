import { sql } from 'drizzle-orm'
import type { Transaction } from '@openprim/db'
import {
  InventoryItemNotFoundError,
  OversoldError,
} from './errors.js'
import { orRetry } from './retry.js'
import type { InventorySchema } from './schema.js'
import { assertPositiveInt, assertUuid } from './types.js'

export function commitStock(
  tx: Transaction<InventorySchema>,
  variantId: string,
  qty: number,
): Promise<void> {
  return orRetry(() => sellDirectly(tx, variantId, qty))
}

async function sellDirectly(
  tx: Transaction<InventorySchema>,
  variantId: string,
  qty: number,
): Promise<void> {
  assertPositiveInt(qty, 'qty')
  assertUuid(variantId, 'variantId')

  const [item] = await tx.execute(sql`
    SELECT quantity_total, quantity_sold
    FROM inventory_item
    WHERE sku_id = ${variantId}::uuid
    FOR UPDATE
  `)
  if (!item) {
    throw new InventoryItemNotFoundError(variantId)
  }

  const [sumRow] = await tx.execute(sql`
    SELECT COALESCE(SUM(qty), 0)::int AS reserved
    FROM stock_reservation
    WHERE sku_id = ${variantId}::uuid
      AND consumed_at IS NULL
      AND released_at IS NULL
  `)
  const reserved = Number(sumRow?.reserved ?? 0)
  const total = item.quantity_total === null || item.quantity_total === undefined
    ? null
    : Number(item.quantity_total)
  const sold = Number(item.quantity_sold ?? 0)

  if (total !== null && total - sold - reserved < qty) {
    throw new OversoldError(variantId, qty)
  }

  await tx.execute(sql`
    UPDATE inventory_item
    SET quantity_sold = quantity_sold + ${qty}, updated_at = now()
    WHERE sku_id = ${variantId}::uuid
  `)
}
