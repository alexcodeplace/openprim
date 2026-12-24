import type { Database, PostgresTransaction } from '@openprim/db'
import type { InventorySchema } from './schema.js'
import type { MovementResult } from './types.js'
import { postMovement } from './internal/post-movement.js'
import { withInventoryTransaction } from './internal/public-helpers.js'

export interface PostAdjustmentInput {
  readonly tenantId: string
  readonly itemId: string
  readonly locationId: string
  readonly qtyDelta: number
  readonly unitCost?: number
  /**
   * An ID of your own for this adjustment, as in `postIssue` and `transferStock`: the same call again books nothing, and you get the first one
   * back. With another item, location or quantity it throws `InventoryValidationError`. Another `unitCost` changes nothing.
   *
   * **`reason` isn't saved then,** and the movement that you get back doesn't have it. Keep it with your ID.
   */
  readonly holderRef?: string
  /**
   * **Without `holderRef`, this is the ID.** A second adjustment with the same reason, item, location and quantity is taken for the first one: it
   * books nothing, and you get the first one back. With another item, location or quantity it throws `InventoryValidationError`.
   *
   * With `holderRef`, it is only text for whoever reads your code, and isn't saved.
   */
  readonly reason: string
  readonly occurredAt: Date
}

export async function postAdjustment(
  db: Database<InventorySchema> | PostgresTransaction<InventorySchema>,
  input: PostAdjustmentInput,
): Promise<MovementResult> {
  return withInventoryTransaction(db, async (tx) =>
    postMovement(tx, {
      tenantId: input.tenantId,
      itemId: input.itemId,
      locationId: input.locationId,
      kind: 'adjust',
      qtyDelta: input.qtyDelta,
      unitCost: input.unitCost,
      holderRef: input.holderRef ?? input.reason,
      occurredAt: input.occurredAt,
    }),
  )
}
