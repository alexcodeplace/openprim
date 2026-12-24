import { sql } from 'drizzle-orm'
import type { Transaction } from '@openprim/db'
import {
  InventoryItemNotFoundError,
  InventoryValidationError,
  OversoldError,
} from './errors.js'
import { orRetry } from './retry.js'
import type { InventorySchema } from './schema.js'
import { assertPositiveInt, assertUuid, type ReserveArgs } from './types.js'

const DEFAULT_TTL_MS = 15 * 60 * 1000

/**
 * Holds stock for `holderRef`, or throws `OversoldError`. Above "read committed" it can also throw `STOCK_RESERVATION_RETRY`
 * when another transaction took some of the same item: see `isRetryableStockError`.
 */
export function reserve<S extends InventorySchema>(
  tx: Transaction<S>,
  args: ReserveArgs,
): Promise<{ reservationId: string }> {
  return orRetry(() => takeHold(tx, args))
}

async function takeHold<S extends InventorySchema>(
  tx: Transaction<S>,
  args: ReserveArgs,
): Promise<{ reservationId: string }> {
  assertPositiveInt(args.qty, 'qty')
  assertUuid(args.variantId, 'variantId')
  if (args.holderRef.trim().length === 0) {
    throw new InventoryValidationError('holderRef')
  }

  const ttlMs = args.ttlMs ?? DEFAULT_TTL_MS
  const expiresAt = new Date(args.now.getTime() + ttlMs)

  const [item] = await tx.execute(sql`
    SELECT quantity_total, quantity_sold
    FROM inventory_item
    WHERE sku_id = ${args.variantId}::uuid
    FOR UPDATE
  `)
  if (!item) {
    throw new InventoryItemNotFoundError(args.variantId)
  }

  // Locked, so that a hold which was released or swept in the meantime is never handed out again.
  const [existing] = await tx.execute(sql`
    SELECT id
    FROM stock_reservation
    WHERE sku_id = ${args.variantId}::uuid
      AND holder_ref = ${args.holderRef}
      AND consumed_at IS NULL
      AND released_at IS NULL
    LIMIT 1
    FOR UPDATE
  `)
  if (existing?.id) {
    return { reservationId: String(existing.id) }
  }

  const [sumRow] = await tx.execute(sql`
    SELECT COALESCE(SUM(qty), 0)::int AS reserved
    FROM stock_reservation
    WHERE sku_id = ${args.variantId}::uuid
      AND consumed_at IS NULL
      AND released_at IS NULL
  `)
  const reserved = Number(sumRow?.reserved ?? 0)
  const total = item.quantity_total === null || item.quantity_total === undefined
    ? null
    : Number(item.quantity_total)
  const sold = Number(item.quantity_sold ?? 0)

  if (total !== null && total - sold - reserved < args.qty) {
    throw new OversoldError(args.variantId, args.qty)
  }

  // The write to inventory_item is what makes this safe above "read committed". A lock alone leaves no trace: the next
  // transaction would get it and count the holds from before this one. After a write Postgres refuses that transaction.
  const [inserted] = await tx.execute(sql`
    WITH hold AS (
      INSERT INTO stock_reservation (sku_id, qty, holder_ref, expires_at)
      VALUES (${args.variantId}::uuid, ${args.qty}, ${args.holderRef}, ${expiresAt.toISOString()}::timestamptz)
      RETURNING id
    ),
    taken AS (
      UPDATE inventory_item
      SET updated_at = now()
      WHERE sku_id = ${args.variantId}::uuid
    )
    SELECT id FROM hold
  `)
  if (!inserted?.id) {
    throw new OversoldError(args.variantId, args.qty)
  }

  return { reservationId: String(inserted.id) }
}
