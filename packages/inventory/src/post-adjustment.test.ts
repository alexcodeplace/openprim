import { describe, expect, it } from 'vitest'
import { isInventoryValidationError } from './errors.js'
import { postAdjustment } from './post-adjustment.js'
import { getOnHand } from './reads/on-hand-valuation.js'
import {
  AVG_ITEM_ID,
  LOCATION_A,
  NOW,
  TENANT_ID,
  freshDb,
  seedItem,
  seedLocation,
} from './test-helpers.js'

describe('postAdjustment', () => {
  it('books the same thing again under another ID, and once under the same one', async () => {
    const db = await freshDb()
    await seedLocation(db, LOCATION_A)
    await seedItem(db, AVG_ITEM_ID, 'weighted_average')
    const mug = { tenantId: TENANT_ID, itemId: AVG_ITEM_ID, locationId: LOCATION_A, qtyDelta: -1, reason: 'broken', occurredAt: NOW }

    const [first, second, again] = [
      await postAdjustment(db, { ...mug, holderRef: 'mug-1' }), await postAdjustment(db, { ...mug, holderRef: 'mug-2' }),
      await postAdjustment(db, { ...mug, holderRef: 'mug-1' }),
    ]
    expect([first.movement.holderRef, second.movement.holderRef]).toEqual(['mug-1', 'mug-2'])
    expect(again.movement.id).toBe(first.movement.id)
    await expect(postAdjustment(db, { ...mug, qtyDelta: -2, holderRef: 'mug-1' })).rejects.toSatisfy(isInventoryValidationError)
    // Without an ID, the reason is the ID.
    const old = await postAdjustment(db, mug)
    expect(old.movement.holderRef).toBe('broken')
    expect((await postAdjustment(db, mug)).movement.id).toBe(old.movement.id)
    expect((await getOnHand(db, { tenantId: TENANT_ID, itemId: AVG_ITEM_ID })).qty).toBe('-3')
  })

  it('posts signed adjustments through postMovement', async () => {
    const db = await freshDb()
    await seedLocation(db, LOCATION_A)
    await seedItem(db, AVG_ITEM_ID, 'weighted_average')

    const increase = await postAdjustment(db, {
      tenantId: TENANT_ID,
      itemId: AVG_ITEM_ID,
      locationId: LOCATION_A,
      qtyDelta: 4,
      unitCost: 6,
      reason: 'cycle-count-open',
      occurredAt: NOW,
    })
    const decrease = await postAdjustment(db, {
      tenantId: TENANT_ID,
      itemId: AVG_ITEM_ID,
      locationId: LOCATION_A,
      qtyDelta: -1,
      reason: 'cycle-count-close',
      occurredAt: NOW,
    })

    expect(Number(increase.movement.qtyDelta)).toBe(4)
    expect(Number(decrease.movement.qtyDelta)).toBe(-1)
    expect(Number(decrease.movement.cogsAmount)).toBe(6)
  })
})
