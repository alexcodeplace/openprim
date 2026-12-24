import { sql } from 'drizzle-orm'
import type { Database, PostgresTransaction } from '@openprim/db'
import { MovementNotFoundError } from './errors.js'
import type { InventorySchema } from './schema.js'
import type { Movement, MovementResult } from './types.js'
import { postMovement } from './internal/post-movement.js'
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

/** What one unit cost when it went out, with the corrections since then if the cost was a guess. */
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
  `)
  const cost = Number(movement.cogsAmount ?? 0) + numericValue(corrections?.total)
  return cost / Math.abs(Number(movement.qtyDelta))
}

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
          ? Number(sentBack.unitCost ?? 0)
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
