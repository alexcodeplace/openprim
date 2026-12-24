import { sql } from 'drizzle-orm'
import type { Database, PostgresTransaction } from '@openprim/db'
import type { InventorySchema } from '../schema.js'
import type { OnHand, Valuation } from '../types.js'
import { mapMovement } from '../internal/public-helpers.js'
import { isNewPrice, readHistory } from '../internal/undo.js'
import { blendReceipt, consumeAvg, type AvgValuation } from '../valuation/weighted-average.js'

export interface GetOnHandInput {
  readonly tenantId: string
  readonly itemId: string
  readonly locationId?: string
}

export interface GetValuationInput {
  readonly tenantId: string
  readonly itemId?: string
  readonly asOf: Date
  readonly locationId?: string
}

export async function getOnHand(
  db: Database<InventorySchema> | PostgresTransaction<InventorySchema>,
  input: GetOnHandInput,
): Promise<OnHand> {
  if (input.locationId) {
    const [row] = await db.execute(sql`
      SELECT COALESCE(SUM(qty_delta), 0)::numeric AS qty
      FROM stock_movement
      WHERE tenant_id = ${input.tenantId}::uuid
        AND item_id = ${input.itemId}::uuid
        AND location_id = ${input.locationId}::uuid
    `)
    return {
      itemId: input.itemId,
      locationId: input.locationId,
      qty: String(row?.qty ?? 0),
    }
  }

  const byLocation = await db.execute(sql`
    SELECT location_id, COALESCE(SUM(qty_delta), 0)::numeric AS qty
    FROM stock_movement
    WHERE tenant_id = ${input.tenantId}::uuid
      AND item_id = ${input.itemId}::uuid
    GROUP BY location_id
    ORDER BY location_id ASC
  `)

  const total = byLocation.reduce((sum, row) => sum + Number(row.qty ?? 0), 0)
  return {
    itemId: input.itemId,
    qty: String(total),
    byLocation: byLocation.map((row) => ({
      locationId: String(row.location_id),
      qty: String(row.qty ?? 0),
    })),
  }
}

const averageOf = ({ quantity, value }: { quantity: number; value: number }): AvgValuation =>
  ({ quantity, averageCost: quantity === 0 ? 0 : Math.max(0, value / quantity) })

export async function getValuation(
  db: Database<InventorySchema> | PostgresTransaction<InventorySchema>,
  input: GetValuationInput,
): Promise<Valuation> {
  const itemFilter = input.itemId
    ? sql`AND item_id = ${input.itemId}::uuid`
    : sql``
  const locationFilter = input.locationId
    ? sql`AND location_id = ${input.locationId}::uuid`
    : sql``

  const weightedMovementRows = await db.execute(sql`
    SELECT *
    FROM stock_movement
    WHERE tenant_id = ${input.tenantId}::uuid
      ${itemFilter}
      ${locationFilter}
      AND occurred_at <= ${input.asOf.toISOString()}::timestamptz
      AND item_id IN (
        SELECT id FROM stock_item WHERE tenant_id = ${input.tenantId}::uuid AND method = 'weighted_average'
      )
    -- As they were posted, also when goods were entered late with an earlier date: the cost of a sale is the one of that moment.
    ORDER BY item_id ASC, location_id ASC, created_at ASC, occurred_at ASC
  `)

  const weightedMovements = weightedMovementRows.map(mapMovement)
  const history = readHistory(weightedMovements)
  const perLocation = new Map<string, AvgValuation>()
  // Goods that count as never come in go out with their own price, and new prices for other movements follow. The average is known after that.
  const reversing = new Map<string, { quantity: number; value: number }>()
  for (const movement of weightedMovements) {
    const key = `${movement.itemId}:${movement.locationId}`
    const known = perLocation.get(key) ?? { quantity: 0, averageCost: 0 }
    const changed = reversing.get(key)
    const qty = Number(movement.qtyDelta)

    if (history.undoing.has(movement.id) || isNewPrice(movement)) {
      const { quantity, value } = changed ?? { quantity: known.quantity, value: known.quantity * known.averageCost }
      const cost = Number(movement.cogsAmount ?? 0)
      reversing.set(key, { quantity: quantity + qty, value: value + (qty > 0 ? qty * Number(movement.unitCost ?? 0) : -cost) })
      continue
    }
    const state = changed ? averageOf(changed) : known
    reversing.delete(key)
    const rowUnitCost = movement.unitCost === null ? state.averageCost : Number(movement.unitCost)

    let next: AvgValuation
    if (qty > 0) {
      next = state.quantity >= 0
        ? blendReceipt(state, { quantity: qty, unitCost: rowUnitCost })
        : {
            quantity: state.quantity + qty,
            averageCost: state.quantity + qty > 0 ? rowUnitCost : state.averageCost,
          }
    } else if (qty < 0) {
      const absQty = -qty
      next = state.quantity >= absQty && state.quantity >= 0
        ? consumeAvg(state, absQty)
        : { quantity: state.quantity + qty, averageCost: rowUnitCost }
    } else {
      next = state
    }

    perLocation.set(key, next)
  }
  for (const [key, changed] of reversing) perLocation.set(key, averageOf(changed))

  const perItem = new Map<string, { qty: number; value: number }>()
  for (const [key, state] of perLocation) {
    const itemId = key.split(':')[0] as string
    const agg = perItem.get(itemId) ?? { qty: 0, value: 0 }
    agg.qty += state.quantity
    agg.value += state.quantity * state.averageCost
    perItem.set(itemId, agg)
  }

  const weightedRows = [...perItem.entries()].map(([itemId, agg]) => ({
    item_id: itemId,
    qty: agg.qty,
    unit_cost: agg.qty === 0 ? 0 : agg.value / agg.qty,
    value: agg.value,
  }))

  // From the movements and not from the layers, which only know what is there today. Versions up to 0.1.7 could book a wrong cost for goods that
  // were sold before they arrived. Once such a version had corrected a sale, the difference to what is really there today is taken off, unless it
  // comes from rounding.
  const asOf = sql`${input.asOf.toISOString()}::timestamptz`
  const fifoRows = await db.execute(sql`
    WITH booked AS (
      SELECT item_id, location_id,
             SUM(qty_delta) AS qty_today,
             SUM(COALESCE(-cogs_amount, qty_delta * unit_cost, 0)) AS value_today,
             SUM(qty_delta) FILTER (WHERE occurred_at <= ${asOf}) AS qty,
             SUM(COALESCE(-cogs_amount, qty_delta * unit_cost, 0)) FILTER (WHERE occurred_at <= ${asOf}) AS value,
             SUM(qty_delta) >= 0
               AND COALESCE(BOOL_OR(pending_cost) FILTER (WHERE occurred_at <= ${asOf}), false)
               -- Only those versions wrote a correction without the ID of the sale.
               AND NOT COALESCE(BOOL_OR(holder_ref ~ ':trueup:[^:]+:q:') FILTER (WHERE occurred_at > ${asOf}), false) AS was_short,
             COUNT(*) * 0.0001 + SUM(ABS(qty_delta)) * 0.000001 AS rounding
      FROM stock_movement
      WHERE tenant_id = ${input.tenantId}::uuid
        ${itemFilter}
        ${locationFilter}
        AND item_id IN (
          SELECT id FROM stock_item WHERE tenant_id = ${input.tenantId}::uuid AND method = 'fifo'
        )
      GROUP BY item_id, location_id
    ), newest_first AS (
      SELECT layer.item_id, layer.location_id, layer.unit_cost, layer.qty_remaining, booked.qty_today,
             SUM(layer.qty_remaining) OVER (
               PARTITION BY layer.item_id, layer.location_id ORDER BY layer.created_at DESC, receipt.created_at DESC, layer.id DESC
             ) - layer.qty_remaining AS newer
      FROM booked
      JOIN stock_cost_layer AS layer
        ON layer.tenant_id = ${input.tenantId}::uuid AND layer.item_id = booked.item_id AND layer.location_id = booked.location_id
      LEFT JOIN stock_movement AS receipt ON receipt.id = layer.receipt_movement_id
      WHERE booked.was_short AND layer.qty_remaining > 0
    ), really AS (
      -- Only the newest goods, as many as there are: those versions kept some that were gone.
      SELECT item_id, location_id, SUM(unit_cost * LEAST(qty_remaining, GREATEST(0, qty_today - newer))) AS value
      FROM newest_first
      GROUP BY item_id, location_id
    )
    SELECT booked.item_id,
           booked.qty::numeric AS qty,
           (booked.value - CASE
             WHEN booked.was_short AND ABS(booked.value_today - COALESCE(really.value, 0)) > booked.rounding
               THEN booked.value_today - COALESCE(really.value, 0)
             ELSE 0
           END)::numeric AS value
    FROM booked
    LEFT JOIN really ON really.item_id = booked.item_id AND really.location_id = booked.location_id
    WHERE booked.qty <> 0
  `)

  const rows = [...weightedRows, ...fifoRows]
  const totalQty = rows.reduce((sum, row) => sum + Number(row.qty ?? 0), 0)
  const totalValue = rows.reduce((sum, row) => sum + Number(row.value ?? 0), 0)
  const unitCost = totalQty === 0 ? 0 : totalValue / totalQty

  return {
    itemId: input.itemId ?? '*',
    locationId: input.locationId,
    qty: String(totalQty),
    unitCost: String(unitCost),
    value: String(totalValue),
  }
}
