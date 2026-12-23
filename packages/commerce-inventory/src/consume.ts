import { getTransactionIdentity, type PostgresTransaction } from '@openprim/db'
import type { InventorySchema } from './schema.js'
import { assertUuid } from './types.js'
import { StockReservationError } from './commitment-errors.js'
import { lockReservation } from './reservation-lock.js'
import { applyConsumption } from './reservation-effects.js'
import { orRetry } from './retry.js'

/** Legacy uncommitted consumption; protected payment promises resolve through commitments. */
export async function consume<S extends InventorySchema>(tx: PostgresTransaction<S>, reservationId: string): Promise<boolean> {
  getTransactionIdentity(tx)
  assertUuid(reservationId, 'reservationId')
  return orRetry(() => tx.transaction(async scoped => {
    const locked = await lockReservation(scoped, reservationId)
    if (!locked) return false
    if (locked.row.committedAt !== null) throw new StockReservationError('STOCK_RESERVATION_COMMITMENT_REQUIRED')
    return (await applyConsumption(scoped, locked)).consumed
  }))
}
