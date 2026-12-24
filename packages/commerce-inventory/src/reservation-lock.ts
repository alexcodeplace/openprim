import { and, eq } from 'drizzle-orm'
import type { PostgresTransaction } from '@openprim/db'
import { inventoryItem, stockReservation, type InventorySchema } from './schema.js'
import { StockReservationError } from './commitment-errors.js'
import type { StockReservation } from './commitment-types.js'

export type ReservationRow = typeof stockReservation.$inferSelect
export interface LockedReservation { row: ReservationRow; item: typeof inventoryItem.$inferSelect }
export function reservationView(row: ReservationRow): StockReservation {
  if (!Number.isSafeInteger(row.qty) || row.qty < 1 || row.qty > 2147483647
    || (row.consumedAt !== null && row.releasedAt !== null)) throw new StockReservationError('STOCK_RESERVATION_INTEGRITY')
  for (const value of [row.expiresAt, row.committedAt, row.consumedAt, row.releasedAt]) {
    if (value !== null && (!(value instanceof Date) || !Number.isFinite(value.getTime()))) throw new StockReservationError('STOCK_RESERVATION_INTEGRITY')
  }
  if (row.committedAt !== null && row.committedAt >= row.expiresAt) throw new StockReservationError('STOCK_RESERVATION_INTEGRITY')
  return { reservationId: row.id, holderRef: row.holderRef, variantId: row.variantId, qty: row.qty,
    expiresAt: new Date(row.expiresAt), committedAt: row.committedAt === null ? null : new Date(row.committedAt),
    consumedAt: row.consumedAt === null ? null : new Date(row.consumedAt), releasedAt: row.releasedAt === null ? null : new Date(row.releasedAt) }
}
/** All active stock mutations use parent -> reservation ordering, including legacy consume/release. */
export async function lockReservation<S extends InventorySchema>(tx: PostgresTransaction<S>, id: string, holderRef?: string): Promise<LockedReservation | null> {
  const predicate = and(eq(stockReservation.id, id), holderRef === undefined ? undefined : eq(stockReservation.holderRef, holderRef))
  const [identity] = await tx.select({ variantId: stockReservation.variantId }).from(stockReservation).where(predicate).limit(1)
  if (!identity) return null
  const [item] = await tx.select().from(inventoryItem).where(eq(inventoryItem.variantId, identity.variantId)).for('update')
  if (!item || !Number.isSafeInteger(item.quantitySold) || item.quantitySold < 0) throw new StockReservationError('STOCK_RESERVATION_INTEGRITY')
  const [row] = await tx.select().from(stockReservation).where(and(predicate, eq(stockReservation.variantId, identity.variantId))).for('update')
  if (!row) throw new StockReservationError('STOCK_RESERVATION_INTEGRITY')
  reservationView(row)
  return { row, item }
}
