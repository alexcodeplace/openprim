import { eq, sql } from 'drizzle-orm'
import { getTransactionIdentity, type PostgresTransaction } from '@openprim/db'
import { StockReservationError } from './commitment-errors.js'
import { InventoryItemNotFoundError, InventoryValidationError, ReturnExceedsSoldError } from './errors.js'
import { orRetry } from './retry.js'
import { inventoryItem, stockReservation, stockReturn, type InventorySchema } from './schema.js'
import { assertPositiveInt, assertUuid } from './types.js'

export interface PutBackInput {
  /** One per returned line, for example `${refundId}:${orderLineId}`. The same key again changes nothing. */
  key: string
  variantId: string
  qty: number
  /** The hold it was sold from. */
  reservationId?: string
  /** For stock that was sold without a hold: the order line, and how many were sold on it. */
  soldOn?: { ref: string; qty: number }
}

function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.length || value.length > 200 || value.trim() !== value
    || /[\x00-\x1f\x7f\ud800-\udfff]/u.test(value)) throw new InventoryValidationError(field)
  return value
}

/** What was sold where the goods come from, or null when the app did not say. */
async function origin<S extends InventorySchema>(tx: PostgresTransaction<S>, input: PutBackInput): Promise<{ ref: string; qty: number } | null> {
  if (input.reservationId === undefined) {
    return input.soldOn === undefined ? null : { ref: `line:${input.soldOn.ref}`, qty: input.soldOn.qty }
  }
  const [hold] = await tx.select({ variantId: stockReservation.variantId, qty: stockReservation.qty, consumedAt: stockReservation.consumedAt })
    .from(stockReservation).where(eq(stockReservation.id, input.reservationId))
  if (!hold) throw new StockReservationError('STOCK_RESERVATION_NOT_FOUND')
  if (hold.variantId !== input.variantId.toLowerCase()) throw new StockReservationError('STOCK_RESERVATION_CONFLICT', 'variantId')
  if (hold.consumedAt === null) throw new StockReservationError('STOCK_RESERVATION_INVALID_STATE')
  return { ref: `hold:${input.reservationId.toLowerCase()}`, qty: hold.qty }
}

/**
 * Puts returned goods back on sale. True if this call did it, false if the same key had done so before. Nothing in this package
 * calls it: whether an item can be sold again is for the app to say. Pass where it was sold, so that no more can come back than
 * was sold there. The limit is all that was sold of the product otherwise.
 */
export async function putBack<S extends InventorySchema>(tx: PostgresTransaction<S>, input: PutBackInput): Promise<boolean> {
  getTransactionIdentity(tx)
  const { variantId, qty, reservationId, soldOn } = input
  const key = text(input.key, 'key')
  assertUuid(variantId, 'variantId')
  assertPositiveInt(qty, 'qty')
  if (reservationId !== undefined) assertUuid(reservationId, 'reservationId')
  if (soldOn !== undefined) {
    if (reservationId !== undefined) throw new InventoryValidationError('soldOn')
    text(soldOn.ref, 'soldOn')
    assertPositiveInt(soldOn.qty, 'soldOn')
    if (soldOn.qty > 2_147_483_647) throw new InventoryValidationError('soldOn')
  }

  return orRetry(async () => {
    const [item] = await tx.select({ sold: inventoryItem.quantitySold }).from(inventoryItem).where(eq(inventoryItem.variantId, variantId)).for('update')
    if (!item) throw new InventoryItemNotFoundError(variantId)
    const from = await origin(tx, input)

    const [same] = await tx.select().from(stockReturn).where(eq(stockReturn.key, key))
    if (same) {
      if (same.variantId === variantId.toLowerCase() && same.qty === qty && same.soldRef === (from?.ref ?? null)) return false
      throw new StockReservationError('STOCK_RESERVATION_CONFLICT', 'key')
    }

    if (from) {
      const before = await tx.select({ qty: stockReturn.qty, soldQty: stockReturn.soldQty }).from(stockReturn).where(eq(stockReturn.soldRef, from.ref))
      if (before.some((row) => row.soldQty !== from.qty)) throw new StockReservationError('STOCK_RESERVATION_CONFLICT', 'soldOn')
      const returned = before.reduce((sum, row) => sum + row.qty, 0)
      if (returned + qty > from.qty) throw new ReturnExceedsSoldError({ variantId, requested: qty, sold: from.qty, returned })
    }
    if (qty > item.sold) throw new ReturnExceedsSoldError({ variantId, requested: qty, sold: item.sold, returned: 0 })

    const [changed] = await tx.execute(sql`
      WITH back AS (
        INSERT INTO stock_return (key, sku_id, qty, sold_ref, sold_qty)
        VALUES (${key}, ${variantId}::uuid, ${qty}, ${from?.ref ?? null}, ${from?.qty ?? null}::integer)
        ON CONFLICT (key) DO NOTHING
        RETURNING sku_id, qty
      )
      UPDATE inventory_item item
      SET quantity_sold = item.quantity_sold - back.qty, updated_at = now()
      FROM back
      WHERE item.sku_id = back.sku_id
      RETURNING item.sku_id
    `)
    // Only another product can have taken the key in the meantime, because this one is locked.
    if (!changed) throw new StockReservationError('STOCK_RESERVATION_CONFLICT', 'key')
    return true
  })
}
