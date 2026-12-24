import { sql } from 'drizzle-orm'
import type { Database, PostgresTransaction } from '@openprim/db'
import type { InventorySchema } from '../schema.js'
import type { CogsResult, Movement } from '../types.js'
import { mapMovement } from '../internal/public-helpers.js'

export interface GetCogsInput {
  readonly tenantId: string
  readonly from: Date
  readonly to: Date
  readonly itemId?: string
}

export interface GetMovementsInput {
  readonly tenantId: string
  readonly itemId?: string
  readonly locationId?: string
  readonly from?: Date
  readonly to?: Date
}

/**
 * What the goods cost that were sold in this time, and the goods that a count
 * found missing. If their cost was corrected later, or `reverseMovement` took
 * them back, that counts on the day it happened. Transfers and adjustments are
 * no sales.
 */
export async function getCogs(
  db: Database<InventorySchema> | PostgresTransaction<InventorySchema>,
  input: GetCogsInput,
): Promise<CogsResult> {
  const itemFilter = input.itemId ? sql`AND item_id = ${input.itemId}::uuid` : sql``
  const rows = await db.execute(sql`
    SELECT item_id,
           COALESCE(SUM(COALESCE(cogs_amount, -ROUND(qty_delta * unit_cost, 4))), 0)::numeric AS total
    FROM stock_movement AS movement
    WHERE tenant_id = ${input.tenantId}::uuid
      AND occurred_at BETWEEN ${input.from.toISOString()}::timestamptz AND ${input.to.toISOString()}::timestamptz
      AND (
        kind = 'issue'
        OR (
          -- Corrections and reversals carry the reference of what they belong to.
          (kind = 'count_variance' OR (kind = 'adjust' AND holder_ref ~ '(:trueup:.*|:reversed)$'))
          AND EXISTS (
            SELECT 1
            FROM stock_movement AS sale
            WHERE sale.tenant_id = movement.tenant_id
              AND sale.item_id = movement.item_id
              AND sale.location_id = movement.location_id
              AND (sale.kind = 'issue' OR (sale.kind = 'count_variance' AND sale.qty_delta < 0))
              AND COALESCE(sale.holder_ref, sale.id::text) = regexp_replace(
                split_part(COALESCE(movement.holder_ref, movement.id::text), ':trueup:', 1),
                '(:reversed)+$',
                ''
              )
          )
        )
      )
      ${itemFilter}
    GROUP BY item_id
    ORDER BY item_id ASC
  `)

  const total = rows.reduce((sum, row) => sum + Number(row.total ?? 0), 0)
  return {
    total: String(total),
    byItem: rows.map((row) => ({
      itemId: String(row.item_id),
      total: String(row.total ?? 0),
    })),
  }
}

export async function getMovements(
  db: Database<InventorySchema> | PostgresTransaction<InventorySchema>,
  input: GetMovementsInput,
): Promise<Movement[]> {
  const itemFilter = input.itemId ? sql`AND item_id = ${input.itemId}::uuid` : sql``
  const locationFilter = input.locationId ? sql`AND location_id = ${input.locationId}::uuid` : sql``
  const fromFilter = input.from ? sql`AND occurred_at >= ${input.from.toISOString()}::timestamptz` : sql``
  const toFilter = input.to ? sql`AND occurred_at <= ${input.to.toISOString()}::timestamptz` : sql``

  const rows = await db.execute(sql`
    SELECT *
    FROM stock_movement
    WHERE tenant_id = ${input.tenantId}::uuid
      ${itemFilter}
      ${locationFilter}
      ${fromFilter}
      ${toFilter}
    ORDER BY occurred_at ASC, created_at ASC
  `)

  return rows.map(mapMovement)
}
