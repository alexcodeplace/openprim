import { getTransactionIdentity, type PostgresTransaction } from '@openprim/db'
import type { InventorySchema } from './schema.js'
import { assertUuid } from './types.js'
import { StockReservationError } from './commitment-errors.js'
import { lockReservation } from './reservation-lock.js'
import { applyRelease } from './reservation-effects.js'
import { orRetry } from './retry.js'

/** Legacy uncommitted release; protected payment promises require authoritative resolution. */
export async function release<S extends InventorySchema>(tx: PostgresTransaction<S>, reservationId: string): Promise<void> {
  getTransactionIdentity(tx)
  assertUuid(reservationId, 'reservationId')
  await orRetry(() => tx.transaction(async scoped => {
    const locked = await lockReservation(scoped, reservationId)
    if (!locked) return
    if (locked.row.committedAt !== null) throw new StockReservationError('STOCK_RESERVATION_COMMITMENT_REQUIRED')
    await applyRelease(scoped, locked)
  }))
}
