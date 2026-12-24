import type { Database, PostgresTransaction } from '@openprim/db'
import type { InventorySchema } from './schema.js'
import type { MovementResult } from './types.js'
import { postMovement } from './internal/post-movement.js'
import { withInventoryTransaction } from './internal/public-helpers.js'

export interface PostReceiptInput {
  readonly tenantId: string
  readonly itemId: string
  readonly locationId: string
  readonly qty: number
  readonly unitCost: number
  readonly holderRef?: string
  readonly occurredAt: Date
}

export async function postReceipt(
  db: Database<InventorySchema> | PostgresTransaction<InventorySchema>,
  input: PostReceiptInput,
): Promise<MovementResult> {
  return withInventoryTransaction(db, async (tx) => {
    const { movement } = await postMovement(tx, {
      tenantId: input.tenantId,
      itemId: input.itemId,
      locationId: input.locationId,
      kind: 'receipt',
      qtyDelta: input.qty,
      unitCost: input.unitCost,
      holderRef: input.holderRef,
      occurredAt: input.occurredAt,
    })

    return { movement }
  })
}
