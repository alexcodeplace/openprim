import { sql } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { orRetry } from './retry.js'
import type { InventorySchema } from './schema.js'

export async function sweepStaleReservations(
  q: Querier<InventorySchema>,
  now: Date,
): Promise<{ released: number }> {
  const nowIso = now.toISOString()

  const released = await orRetry(() => q.execute(sql`
    UPDATE stock_reservation
    SET released_at = ${nowIso}::timestamptz
    WHERE expires_at < ${nowIso}::timestamptz
      AND consumed_at IS NULL
      AND released_at IS NULL
      AND committed_at IS NULL
    RETURNING id
  `))

  return { released: released.length }
}
