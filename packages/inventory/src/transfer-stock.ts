import { InventoryValidationError } from './errors.js'
import type { Database, PostgresTransaction } from '@openprim/db'
import type { InventorySchema } from './schema.js'
import type { TransferResult } from './types.js'
import { lockPosition, postMovement, validateInput } from './internal/post-movement.js'
import { withInventoryTransaction } from './internal/public-helpers.js'

export interface TransferStockInput {
  readonly tenantId: string
  readonly itemId: string
  readonly fromLocationId: string
  readonly toLocationId: string
  readonly qty: number
  readonly holderRef: string
  readonly occurredAt: Date
}

export async function transferStock(
  db: Database<InventorySchema> | PostgresTransaction<InventorySchema>,
  input: TransferStockInput,
): Promise<TransferResult> {
  if (input.fromLocationId === input.toLocationId) {
    throw new InventoryValidationError('toLocationId')
  }

  return withInventoryTransaction(db, async (tx) => {
    const transferGroup = crypto.randomUUID()
    const out = {
      tenantId: input.tenantId,
      itemId: input.itemId,
      locationId: input.fromLocationId,
      kind: 'transfer_out',
      qtyDelta: -input.qty,
      holderRef: input.holderRef,
      transferGroup,
      occurredAt: input.occurredAt,
      allowNegative: false,
    } as const
    validateInput(out)
    validateInput({ ...out, locationId: input.toLocationId })
    // In the order that `reverseMovement` uses, too, so that two calls never block each other.
    for (const locationId of [input.fromLocationId, input.toLocationId].sort()) {
      await lockPosition(tx, { tenantId: input.tenantId, itemId: input.itemId, locationId })
    }

    const transferOut = await postMovement(tx, out)

    const unitCost = Number(transferOut.movement.unitCost ?? 0)
    const transferIn = await postMovement(tx, {
      tenantId: input.tenantId,
      itemId: input.itemId,
      locationId: input.toLocationId,
      kind: 'transfer_in',
      qtyDelta: input.qty,
      unitCost,
      holderRef: input.holderRef,
      transferGroup,
      occurredAt: input.occurredAt,
    })

    return {
      transferOut: transferOut.movement,
      transferIn: transferIn.movement,
    }
  })
}
