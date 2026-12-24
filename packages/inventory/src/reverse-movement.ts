import { sql } from 'drizzle-orm'
import type { Database, PostgresTransaction } from '@openprim/db'
import { MovementNotFoundError } from './errors.js'
import type { InventorySchema } from './schema.js'
import type { Movement, MovementResult } from './types.js'
import { findUncovered, lockPosition, postMovement, readOnHand } from './internal/post-movement.js'
import { mapMovement, numericValue, withInventoryTransaction } from './internal/public-helpers.js'

export interface ReverseMovementInput {
  readonly tenantId: string
  readonly holderRef: string
}

function reversalKindFor(movement: Movement): Movement['kind'] {
  switch (movement.kind) {
    case 'transfer_out':
      return 'transfer_in'
    case 'transfer_in':
      return 'transfer_out'
    case 'count_variance':
      return 'count_variance'
    default:
      return 'adjust'
  }
}

/**
 * What one unit cost when it went out, with the corrections since then if the cost was a guess. Goods that are still missing have no cost yet,
 * so only the others count.
 */
async function unitCostOf(
  tx: PostgresTransaction<InventorySchema>,
  movement: Movement,
): Promise<number> {
  if (!movement.pendingCost) {
    return Number(movement.unitCost ?? 0)
  }

  const [corrections] = await tx.execute(sql`
    SELECT COALESCE(SUM(cogs_amount), 0)::numeric AS total
    FROM stock_movement
    WHERE tenant_id = ${movement.tenantId}::uuid
      AND item_id = ${movement.itemId}::uuid
      AND location_id = ${movement.locationId}::uuid
      AND kind = 'adjust'
      AND qty_delta = 0
      AND starts_with(holder_ref, ${`${movement.holderRef}:trueup:`})
      -- Another movement can have the same reference. Corrections of versions up to 0.1.7 have no ID in it.
      AND (holder_ref ~ ':trueup:[^:]+:q:' OR strpos(holder_ref, ${`:${movement.id}:q:`}) > 0)
  `)
  const cost = Number(movement.cogsAmount ?? 0) + numericValue(corrections?.total)
  const guess = Number(movement.unitCost ?? 0)
  const uncovered = await findUncovered(tx, movement, -(await readOnHand(tx, movement)))
  const missing = uncovered.find((each) => each.movement.id === movement.id)?.qty ?? 0
  const known = -Number(movement.qtyDelta) - missing
  return known > 0 ? Math.max(0, (cost - missing * guess) / known) : guess
}

/**
 * Takes back what was posted with this `holderRef`, once. Sold goods come back at what they cost. Goods that came in go out like any others: at the
 * cost of the oldest ones, or at the average. So a wrong price of a receipt stays in the stock, and the README says how to correct it. A transfer
 * goes back at what the goods cost where they are now.
 */
export async function reverseMovement(
  db: Database<InventorySchema> | PostgresTransaction<InventorySchema>,
  input: ReverseMovementInput,
): Promise<MovementResult[]> {
  return withInventoryTransaction(db, async (tx) => {
    const originals = await tx.execute(sql`
      SELECT *
      FROM stock_movement
      WHERE tenant_id = ${input.tenantId}::uuid
        AND holder_ref = ${input.holderRef}
      ORDER BY occurred_at ASC, created_at ASC
    `)

    const matching = originals.map(mapMovement)

    if (matching.length === 0) {
      throw new MovementNotFoundError(input.tenantId, input.holderRef)
    }

    // In the order of `transferStock`, and before anything is read, so that nothing changes in between.
    const positionOf = ({ itemId, locationId }: Movement) => `${itemId} ${locationId}`
    for (const movement of [...matching].sort((a, b) => (positionOf(a) < positionOf(b) ? -1 : 1))) {
      await lockPosition(tx, movement)
    }

    const reversedHolderRef = `${input.holderRef}:reversed`
    const existing = await tx.execute(sql`
      SELECT *
      FROM stock_movement
      WHERE tenant_id = ${input.tenantId}::uuid
        AND holder_ref = ${reversedHolderRef}
      ORDER BY occurred_at ASC, created_at ASC
    `)
    const existingRows = existing.map(mapMovement)
    if (existingRows.length > 0) {
      return existingRows.map((movement) => ({ movement }))
    }

    const occurredAt = new Date()
    const reversed: MovementResult[] = []
    // What goes out comes first: a transfer takes back what the goods cost where they are now.
    const outgoingFirst = [...matching].sort((a, b) => Number(b.qtyDelta) - Number(a.qtyDelta))
    let sentBack: Movement | undefined
    for (const movement of outgoingFirst) {
      const qtyDelta = -Number(movement.qtyDelta)
      let unitCost: number | undefined
      if (qtyDelta > 0) {
        unitCost = movement.kind === 'transfer_out' && sentBack
          ? Number(sentBack.cogsAmount ?? 0) / qtyDelta
          : await unitCostOf(tx, movement)
      }
      const result = await postMovement(tx, {
        tenantId: movement.tenantId,
        itemId: movement.itemId,
        locationId: movement.locationId,
        kind: reversalKindFor(movement),
        qtyDelta,
        unitCost,
        holderRef: reversedHolderRef,
        transferGroup: movement.transferGroup ?? undefined,
        reverses: movement.id,
        occurredAt,
      })
      if (movement.kind === 'transfer_in') {
        sentBack = result.movement
      }
      reversed.push(result)
    }

    return reversed
  })
}
