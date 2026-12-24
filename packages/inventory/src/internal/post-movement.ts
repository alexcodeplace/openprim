import { and, eq, sql } from 'drizzle-orm'
import type { PostgresTransaction } from '@openprim/db'
import {
  InventoryValidationError,
  ItemNotFoundError,
  LocationNotFoundError,
  OversoldError,
} from '../errors.js'
import {
  stockItem,
  stockLocation,
  type InventorySchema,
} from '../schema.js'
import type { Movement } from '../types.js'
import { consumeFifo, type CostLayer } from '../valuation/fifo.js'
import { blendReceipt, consumeAvg } from '../valuation/weighted-average.js'

type MovementKind =
  | 'receipt'
  | 'issue'
  | 'adjust'
  | 'transfer_out'
  | 'transfer_in'
  | 'count_variance'

interface PostMovementInput {
  readonly tenantId: string
  readonly itemId: string
  readonly locationId: string
  readonly kind: MovementKind
  readonly qtyDelta: number
  readonly unitCost?: number
  readonly holderRef?: string
  readonly transferGroup?: string
  readonly occurredAt: Date
  readonly allowNegative?: boolean
  /** The ID of the movement that this one takes back. If its own goods are still missing, they are covered first. */
  readonly reverses?: string
}

interface Position {
  readonly tenantId: string
  readonly itemId: string
  readonly locationId: string
}

interface PostMovementResult {
  readonly movement: Movement
  readonly pendingCost: boolean
}

type SqlRow = Record<string, unknown>

function numericField(row: SqlRow | undefined, field: string): number {
  const value = row?.[field]
  return Number(value ?? 0)
}

function textField(row: SqlRow | undefined, field: string): string | null {
  const value = row?.[field]
  return value === null || typeof value === 'undefined' ? null : String(value)
}

function requireFiniteNumber(value: number, field: string): void {
  if (!Number.isFinite(value)) {
    throw new InventoryValidationError(field)
  }
}

function requireNonNegativeNumber(value: number, field: string): void {
  requireFiniteNumber(value, field)
  if (value < 0) {
    throw new InventoryValidationError(field)
  }
}

function requireNonEmptyString(value: string, field: string): void {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new InventoryValidationError(field)
  }
}

async function findExistingByHolderRef(
  tx: PostgresTransaction<InventorySchema>,
  input: PostMovementInput,
): Promise<PostMovementResult | undefined> {
  const [row] = await tx.execute(sql`
    SELECT *
    FROM stock_movement
    WHERE tenant_id = ${input.tenantId}::uuid
      AND holder_ref = ${input.holderRef}
      AND kind = ${input.kind}
    LIMIT 1
  `)
  if (!row) {
    return undefined
  }
  const movement = mapMovement(row)
  if (
    movement.itemId !== input.itemId ||
    movement.locationId !== input.locationId ||
    Number(movement.qtyDelta) !== input.qtyDelta
  ) {
    throw new InventoryValidationError('holderRef')
  }
  return { movement, pendingCost: movement.pendingCost }
}

async function readExistingByHolderRef(
  tx: PostgresTransaction<InventorySchema>,
  input: PostMovementInput,
): Promise<PostMovementResult> {
  const result = await findExistingByHolderRef(tx, input)
  if (!result) {
    throw new InventoryValidationError('holderRef')
  }
  return result
}

function requireDate(value: Date, field: string): void {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw new InventoryValidationError(field)
  }
}

function requireIntegerQuantity(value: number, field: string): void {
  requireFiniteNumber(value, field)
  if (!Number.isInteger(value) || value === 0) {
    throw new InventoryValidationError(field)
  }
}

export function validateInput(input: PostMovementInput): void {
  requireNonEmptyString(input.tenantId, 'tenantId')
  requireNonEmptyString(input.itemId, 'itemId')
  requireNonEmptyString(input.locationId, 'locationId')
  requireDate(input.occurredAt, 'occurredAt')
  requireIntegerQuantity(input.qtyDelta, 'qtyDelta')

  if (typeof input.holderRef !== 'undefined') {
    requireNonEmptyString(input.holderRef, 'holderRef')
  }

  if (typeof input.transferGroup !== 'undefined') {
    requireNonEmptyString(input.transferGroup, 'transferGroup')
  }

  switch (input.kind) {
    case 'receipt':
      if (input.qtyDelta <= 0) throw new InventoryValidationError('qtyDelta')
      if (typeof input.unitCost === 'undefined') throw new InventoryValidationError('unitCost')
      requireNonNegativeNumber(input.unitCost, 'unitCost')
      return
    case 'issue':
    case 'transfer_out':
      if (input.qtyDelta >= 0) throw new InventoryValidationError('qtyDelta')
      return
    case 'transfer_in':
      if (input.qtyDelta <= 0) throw new InventoryValidationError('qtyDelta')
      if (typeof input.unitCost === 'undefined') throw new InventoryValidationError('unitCost')
      requireNonNegativeNumber(input.unitCost, 'unitCost')
      return
    case 'adjust':
      if (input.qtyDelta > 0) {
        if (typeof input.unitCost === 'undefined') throw new InventoryValidationError('unitCost')
        requireNonNegativeNumber(input.unitCost, 'unitCost')
      } else if (typeof input.unitCost !== 'undefined') {
        requireNonNegativeNumber(input.unitCost, 'unitCost')
      }
      return
    case 'count_variance':
      if (typeof input.unitCost !== 'undefined') {
        requireNonNegativeNumber(input.unitCost, 'unitCost')
      }
      return
  }
}

function mapMovement(row: SqlRow): Movement {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    itemId: String(row.item_id),
    locationId: String(row.location_id),
    kind: String(row.kind) as Movement['kind'],
    qtyDelta: String(row.qty_delta),
    unitCost: textField(row, 'unit_cost'),
    cogsAmount: textField(row, 'cogs_amount'),
    pendingCost: Boolean(row.pending_cost),
    holderRef: textField(row, 'holder_ref'),
    transferGroup: textField(row, 'transfer_group'),
    occurredAt: new Date(String(row.occurred_at)),
    createdAt: new Date(String(row.created_at)),
  }
}

/** What the last goods cost that came in. A price that was taken back counts only when there is no other one. */
export async function getLastKnownUnitCost(
  tx: PostgresTransaction<InventorySchema>,
  input: Position,
): Promise<number> {
  const [valid] = await tx.execute(sql`
    SELECT unit_cost
    FROM stock_movement AS incoming
    WHERE tenant_id = ${input.tenantId}::uuid
      AND item_id = ${input.itemId}::uuid
      AND location_id = ${input.locationId}::uuid
      AND unit_cost IS NOT NULL
      AND qty_delta > 0
      AND NOT EXISTS (
        SELECT 1
        FROM stock_movement AS reversal
        WHERE reversal.tenant_id = incoming.tenant_id
          AND reversal.holder_ref = incoming.holder_ref || ':reversed'
          AND reversal.item_id = incoming.item_id
          AND reversal.location_id = incoming.location_id
          AND reversal.qty_delta = -incoming.qty_delta
      )
    ORDER BY occurred_at DESC, created_at DESC
    LIMIT 1
  `)
  if (valid) return numericField(valid, 'unit_cost')

  const [row] = await tx.execute(sql`
    SELECT unit_cost
    FROM stock_movement
    WHERE tenant_id = ${input.tenantId}::uuid
      AND item_id = ${input.itemId}::uuid
      AND location_id = ${input.locationId}::uuid
      AND unit_cost IS NOT NULL
    ORDER BY occurred_at DESC, created_at DESC
    LIMIT 1
  `)

  return numericField(row, 'unit_cost')
}

async function requireItemAndLocation(
  tx: PostgresTransaction<InventorySchema>,
  input: PostMovementInput,
): Promise<'fifo' | 'weighted_average'> {
  const [item, location] = await Promise.all([
    tx
      .select({ method: stockItem.method })
      .from(stockItem)
      .where(and(eq(stockItem.id, input.itemId), eq(stockItem.tenantId, input.tenantId)))
      .limit(1),
    tx
      .select({ id: stockLocation.id })
      .from(stockLocation)
      .where(and(eq(stockLocation.id, input.locationId), eq(stockLocation.tenantId, input.tenantId)))
      .limit(1),
  ])

  const itemRow = item[0]
  if (!itemRow) {
    throw new ItemNotFoundError(input.tenantId, input.itemId)
  }

  if (!location[0]) {
    throw new LocationNotFoundError(input.tenantId, input.locationId)
  }

  return itemRow.method as 'fifo' | 'weighted_average'
}

export async function readOnHand(
  tx: PostgresTransaction<InventorySchema>,
  input: Position,
): Promise<number> {
  const [row] = await tx.execute(sql`
    SELECT COALESCE(SUM(qty_delta), 0)::numeric AS qty
    FROM stock_movement
    WHERE tenant_id = ${input.tenantId}::uuid
      AND item_id = ${input.itemId}::uuid
      AND location_id = ${input.locationId}::uuid
  `)

  return numericField(row, 'qty')
}

export async function lockPosition(
  tx: PostgresTransaction<InventorySchema>,
  input: Position,
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO stock_position (tenant_id, item_id, location_id, qty_on_hand, avg_unit_cost, updated_at)
    VALUES (
      ${input.tenantId}::uuid,
      ${input.itemId}::uuid,
      ${input.locationId}::uuid,
      0,
      0,
      now()
    )
    ON CONFLICT (tenant_id, item_id, location_id) DO NOTHING
  `)

  await tx.execute(sql`
    SELECT 1
    FROM stock_position
    WHERE tenant_id = ${input.tenantId}::uuid
      AND item_id = ${input.itemId}::uuid
      AND location_id = ${input.locationId}::uuid
    FOR UPDATE
  `)
}

export async function postMovement(
  tx: PostgresTransaction<InventorySchema>,
  input: PostMovementInput,
): Promise<PostMovementResult> {
  validateInput(input)

  if (typeof input.holderRef !== 'undefined') {
    const existing = await findExistingByHolderRef(tx, input)
    if (existing) {
      return existing
    }
  }

  const method = await requireItemAndLocation(tx, input)
  const allowNegative = input.allowNegative ?? true
  const movementId = crypto.randomUUID()
  const absQty = Math.abs(input.qtyDelta)
  let pendingCost = false
  let unitCost = typeof input.unitCost === 'undefined' ? null : input.unitCost
  let cogsAmount: number | null = null
  let currentOnHand: number

  if (method === 'weighted_average') {
    await lockPosition(tx, input)

    const [position] = await tx.execute(sql`
      SELECT qty_on_hand, avg_unit_cost
      FROM stock_position
      WHERE tenant_id = ${input.tenantId}::uuid
        AND item_id = ${input.itemId}::uuid
        AND location_id = ${input.locationId}::uuid
      FOR UPDATE
    `)
    if (typeof input.holderRef !== 'undefined') {
      const existing = await findExistingByHolderRef(tx, input)
      if (existing) {
        return existing
      }
    }

    currentOnHand = await readOnHand(tx, input)
    const nextOnHand = currentOnHand + input.qtyDelta
    const currentQty = numericField(position, 'qty_on_hand')
    const currentAvgCost = numericField(position, 'avg_unit_cost')

    if (input.qtyDelta > 0) {
      const inboundUnitCost = unitCost ?? currentAvgCost
      const nextState = currentQty >= 0
        ? blendReceipt(
            { quantity: currentQty, averageCost: currentAvgCost },
            { quantity: absQty, unitCost: inboundUnitCost },
          )
        : {
            quantity: nextOnHand,
            averageCost: nextOnHand > 0 ? inboundUnitCost : currentAvgCost,
          }

      await tx.execute(sql`
        UPDATE stock_position
        SET qty_on_hand = ${nextState.quantity},
            avg_unit_cost = ${nextState.averageCost},
            updated_at = now()
        WHERE tenant_id = ${input.tenantId}::uuid
          AND item_id = ${input.itemId}::uuid
          AND location_id = ${input.locationId}::uuid
      `)
    } else {
      if (nextOnHand < 0 && !allowNegative) {
        throw new OversoldError(input.tenantId, input.itemId, input.locationId, absQty)
      }

      const lastKnownUnitCost = currentAvgCost > 0 ? currentAvgCost : await getLastKnownUnitCost(tx, input)
      unitCost = currentAvgCost > 0 ? currentAvgCost : lastKnownUnitCost

      if (currentQty >= absQty && currentQty >= 0) {
        const nextState = consumeAvg(
          { quantity: currentQty, averageCost: currentAvgCost },
          absQty,
        )
        cogsAmount = nextState.consumedValue
        await tx.execute(sql`
          UPDATE stock_position
          SET qty_on_hand = ${nextState.quantity},
              avg_unit_cost = ${nextState.averageCost},
              updated_at = now()
          WHERE tenant_id = ${input.tenantId}::uuid
            AND item_id = ${input.itemId}::uuid
            AND location_id = ${input.locationId}::uuid
        `)
      } else {
        pendingCost = true
        cogsAmount = absQty * lastKnownUnitCost
        await tx.execute(sql`
          UPDATE stock_position
          SET qty_on_hand = ${nextOnHand},
              avg_unit_cost = ${lastKnownUnitCost},
              updated_at = now()
          WHERE tenant_id = ${input.tenantId}::uuid
            AND item_id = ${input.itemId}::uuid
            AND location_id = ${input.locationId}::uuid
        `)
      }
    }
  } else {
    await lockPosition(tx, input)

    const layers = await tx.execute(sql`
      SELECT id, unit_cost, qty_remaining, created_at
      FROM stock_cost_layer
      WHERE tenant_id = ${input.tenantId}::uuid
        AND item_id = ${input.itemId}::uuid
        AND location_id = ${input.locationId}::uuid
      -- Goods can come in at the same moment, or on the same day when the app saves no time.
      ORDER BY created_at ASC, (SELECT receipt.created_at FROM stock_movement AS receipt WHERE receipt.id = receipt_movement_id) ASC, id ASC
      FOR UPDATE
    `)
    if (typeof input.holderRef !== 'undefined') {
      const existing = await findExistingByHolderRef(tx, input)
      if (existing) {
        return existing
      }
    }

    currentOnHand = await readOnHand(tx, input)
    const nextOnHand = currentOnHand + input.qtyDelta

    if (input.qtyDelta > 0) {
      const inboundUnitCost = unitCost ?? 0
      // Below zero, a part of what comes in has gone out already.
      const stillThere = Math.max(0, Math.min(absQty, nextOnHand))
      await tx.execute(sql`
        INSERT INTO stock_cost_layer (
          id,
          tenant_id,
          item_id,
          location_id,
          receipt_movement_id,
          unit_cost,
          qty_remaining,
          created_at
        )
        VALUES (
          ${crypto.randomUUID()}::uuid,
          ${input.tenantId}::uuid,
          ${input.itemId}::uuid,
          ${input.locationId}::uuid,
          ${movementId}::uuid,
          ${inboundUnitCost},
          ${stillThere},
          ${input.occurredAt.toISOString()}::timestamptz
        )
      `)
    } else {
      if (nextOnHand < 0 && !allowNegative) {
        throw new OversoldError(input.tenantId, input.itemId, input.locationId, absQty)
      }

      let fifoLayers: CostLayer[] = layers.map((layer) => ({
        id: String(layer.id),
        quantityRemaining: numericField(layer, 'qty_remaining'),
        unitCost: numericField(layer, 'unit_cost'),
      }))
      // Versions up to 0.1.7 kept goods in the layers that had gone out before they came in.
      const goneAlready = sumOf(fifoLayers) - Math.max(0, currentOnHand)
      if (goneAlready > 0) fifoLayers = consumeFifo(fifoLayers, goneAlready).updatedLayers

      if (currentOnHand >= absQty) {
        const consumed = consumeFifo(fifoLayers, absQty)
        cogsAmount = consumed.cogs
        for (const layer of consumed.updatedLayers) {
          await tx.execute(sql`
            UPDATE stock_cost_layer
            SET qty_remaining = ${layer.quantityRemaining}
            WHERE id = ${layer.id}::uuid
          `)
        }
        unitCost = absQty === 0 ? unitCost : consumed.cogs / absQty
      } else {
        pendingCost = true
        const lastKnownUnitCost = await getLastKnownUnitCost(tx, input)
        // What is there has a cost. Only for the rest it is a guess.
        const there = Math.min(Math.max(0, currentOnHand), sumOf(fifoLayers))
        cogsAmount = consumeFifo(fifoLayers, there).cogs + (absQty - there) * lastKnownUnitCost
        unitCost = lastKnownUnitCost
        for (const layer of fifoLayers) {
          await tx.execute(sql`
            UPDATE stock_cost_layer
            SET qty_remaining = 0
            WHERE id = ${layer.id}::uuid
          `)
        }
      }
    }
  }

  const [row] = await tx.execute(sql`
    INSERT INTO stock_movement (
      id,
      tenant_id,
      item_id,
      location_id,
      kind,
      qty_delta,
      unit_cost,
      cogs_amount,
      pending_cost,
      holder_ref,
      transfer_group,
      occurred_at,
      created_at
    )
    VALUES (
      ${movementId}::uuid,
      ${input.tenantId}::uuid,
      ${input.itemId}::uuid,
      ${input.locationId}::uuid,
      ${input.kind},
      ${input.qtyDelta},
      ${unitCost},
      ${cogsAmount},
      ${pendingCost},
      ${input.holderRef ?? null},
      ${input.transferGroup ?? null},
      ${input.occurredAt.toISOString()}::timestamptz,
      ${nextCreatedAt(input)}
    )
    ON CONFLICT (tenant_id, holder_ref, kind) DO NOTHING
    RETURNING *
  `)

  if (!row) {
    // holder_ref sits in the conflict target, so DO NOTHING only fires when it
    // was set — a replayed request racing/repeating the same insert.
    return readExistingByHolderRef(tx, input)
  }

  const movement = mapMovement(row)
  if (input.qtyDelta > 0 && currentOnHand < 0) {
    await correctEarlierCosts(tx, movement, -currentOnHand, input.reverses)
  }
  return { movement, pendingCost }
}

const sumOf = (layers: readonly CostLayer[]): number => layers.reduce((sum, layer) => sum + layer.quantityRemaining, 0)

/**
 * Movements of one position are saved one after the other, and `created_at` says in which order. The default of the column is the start of the
 * transaction, which is the same for all that a transaction saves.
 */
export const nextCreatedAt = ({ tenantId, itemId, locationId }: Position) => sql`GREATEST(clock_timestamp(), (
  SELECT MAX(earlier.created_at) + interval '1 microsecond'
  FROM stock_movement AS earlier
  WHERE earlier.tenant_id = ${tenantId}::uuid
    AND earlier.item_id = ${itemId}::uuid
    AND earlier.location_id = ${locationId}::uuid
))`

/** The reference of a correction: whose cost it corrects, what came in, the ID of the corrected movement, and how many. Up to 0.1.7 it had no ID. */
const CORRECTION = /^(.*?):trueup:[^:]+(?::([^:]+))?:q:(\d+(?:\.\d+)?)$/s

/**
 * What went out before it was there, and is not covered yet: the last ones, `missing` goods in all. The oldest comes first. Lock the position
 * before you call it.
 */
export async function findUncovered(
  tx: PostgresTransaction<InventorySchema>,
  position: Position,
  missing: number,
): Promise<{ movement: Movement; qty: number }[]> {
  if (missing <= 0) return []
  const rows = await tx.execute(sql`
    SELECT *
    FROM stock_movement
    WHERE tenant_id = ${position.tenantId}::uuid
      AND item_id = ${position.itemId}::uuid
      AND location_id = ${position.locationId}::uuid
      AND (pending_cost = true OR (kind = 'adjust' AND qty_delta = 0 AND holder_ref LIKE '%:trueup:%'))
    ORDER BY created_at DESC, occurred_at DESC, id DESC
  `)
  const movements = rows.map(mapMovement)

  const corrected = new Map<string, number>()
  for (const { pendingCost, holderRef } of movements) {
    const correction = pendingCost ? null : CORRECTION.exec(holderRef ?? '')
    if (!correction) continue
    const owner = String(correction[2] ?? correction[1])
    corrected.set(owner, (corrected.get(owner) ?? 0) + Number(correction[3]))
  }

  const uncovered: { movement: Movement; qty: number }[] = []
  for (const movement of movements) {
    if (missing <= 0) break
    if (!movement.pendingCost) continue
    const done = (corrected.get(movement.id) ?? 0) + (movement.holderRef === null ? 0 : corrected.get(movement.holderRef) ?? 0)
    const qty = Math.min(-Number(movement.qtyDelta) - done, missing)
    if (qty <= 0) continue
    uncovered.unshift({ movement, qty })
    missing -= qty
  }
  return uncovered
}

/**
 * Goods that went out before they were there have a guessed cost. What comes in
 * covers them first and says what they really cost, so each of them gets a
 * correction. `getCogs` counts the correction of a sale with the sale.
 * `missing` is how many are not covered yet, and `first` is the movement that
 * gets its goods before the others.
 */
async function correctEarlierCosts(
  tx: PostgresTransaction<InventorySchema>,
  incoming: Movement,
  missing: number,
  first?: string,
): Promise<void> {
  const uncovered = await findUncovered(tx, incoming, missing)
  uncovered.sort((a, b) => Number(b.movement.id === first) - Number(a.movement.id === first))

  let left = Number(incoming.qtyDelta)
  for (const { movement, qty } of uncovered) {
    const covered = Math.min(left, qty)
    if (covered <= 0) break
    left -= covered
    const cost = covered * (Number(incoming.unitCost ?? 0) - Number(movement.unitCost ?? 0))
    // A cost of a sale can't change before the sale: goods may be entered late, with the date on which they came.
    const occurredAt = incoming.occurredAt > movement.occurredAt ? incoming.occurredAt : movement.occurredAt
    await tx.execute(sql`
      INSERT INTO stock_movement (
        id, tenant_id, item_id, location_id, kind, qty_delta, unit_cost, cogs_amount, pending_cost, holder_ref, transfer_group, occurred_at, created_at
      )
      VALUES (
        ${crypto.randomUUID()}::uuid,
        ${movement.tenantId}::uuid,
        ${movement.itemId}::uuid,
        ${movement.locationId}::uuid,
        'adjust',
        0,
        ${incoming.unitCost},
        ${cost},
        false,
        ${`${movement.holderRef ?? movement.id}:trueup:${incoming.id}:${movement.id}:q:${covered}`},
        null,
        ${occurredAt.toISOString()}::timestamptz,
        ${nextCreatedAt(movement)}
      )
    `)
  }
}
