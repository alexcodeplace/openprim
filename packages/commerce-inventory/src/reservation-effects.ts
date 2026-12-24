import { and, eq } from 'drizzle-orm'
import type { PostgresTransaction } from '@openprim/db'
import { consumeReservationBody } from './consume-body.js'
import { releaseReservationBody } from './release-body.js'
import { inventoryItem, stockReservation, type InventorySchema } from './schema.js'
import { StockReservationError } from './commitment-errors.js'
import { reservationView, type LockedReservation, type ReservationRow } from './reservation-lock.js'

async function reload<S extends InventorySchema>(tx: PostgresTransaction<S>, before: ReservationRow): Promise<ReservationRow> {
  const [row] = await tx.select().from(stockReservation).where(and(eq(stockReservation.id, before.id),
    eq(stockReservation.variantId, before.variantId), eq(stockReservation.holderRef, before.holderRef))).limit(1)
  if (!row || row.qty !== before.qty || row.expiresAt.getTime() !== before.expiresAt.getTime()
    || row.committedAt?.getTime() !== before.committedAt?.getTime()) throw new StockReservationError('STOCK_RESERVATION_INTEGRITY')
  reservationView(row)
  return row
}
/** Preserve the original CTE while checking that both required writes actually persisted. */
export async function applyConsumption<S extends InventorySchema>(tx: PostgresTransaction<S>, locked: LockedReservation): Promise<{ row: ReservationRow; consumed: boolean }> {
  if (locked.row.consumedAt !== null || locked.row.releasedAt !== null) return { row: locked.row, consumed: false }
  const consumed = await consumeReservationBody(tx, locked.row.id)
  const row = await reload(tx, locked.row)
  const [item] = await tx.select({ sold: inventoryItem.quantitySold }).from(inventoryItem).where(eq(inventoryItem.variantId, row.variantId)).limit(1)
  if (!consumed || row.consumedAt === null || row.releasedAt !== null || !item
    || item.sold !== locked.item.quantitySold + row.qty) throw new StockReservationError('STOCK_RESERVATION_INTEGRITY')
  return { row, consumed }
}
export async function applyRelease<S extends InventorySchema>(tx: PostgresTransaction<S>, locked: LockedReservation): Promise<ReservationRow> {
  if (locked.row.consumedAt !== null || locked.row.releasedAt !== null) return locked.row
  await releaseReservationBody(tx, locked.row.id)
  const row = await reload(tx, locked.row)
  if (row.releasedAt === null || row.consumedAt !== null) throw new StockReservationError('STOCK_RESERVATION_INTEGRITY')
  return row
}
