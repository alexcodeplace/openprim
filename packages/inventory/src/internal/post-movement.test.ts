import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { pglite } from '@openprim/db/pglite'
import type { TransactionalDatabase } from '@openprim/db'
import { isOversoldError } from '../errors.js'
import { pushSchema } from '../migrate.js'
import { inventorySchema, type InventorySchema } from '../schema.js'
import { getCogs } from '../reads/cogs-movements.js'
import { getValuation } from '../reads/on-hand-valuation.js'
import { reverseMovement } from '../reverse-movement.js'
import { startPg } from './pg-harness.js'
import { postMovement } from './post-movement.js'

const TENANT_ID = '10000000-0000-4000-8000-000000000001'
const WEIGHTED_ITEM_ID = '10000000-0000-4000-8000-000000000002'
const FIFO_ITEM_ID = '10000000-0000-4000-8000-000000000003'
const LOCATION_ID = '10000000-0000-4000-8000-000000000004'
const CONCURRENCY_ITEM_ID = '10000000-0000-4000-8000-000000000005'
const NOW = new Date('2026-07-04T12:00:00.000Z')

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function freshDb() {
  const db = pglite(inventorySchema)
  await pushSchema(db)
  return db
}

async function seedLocation(db: TransactionalDatabase<InventorySchema>, locationId = LOCATION_ID): Promise<void> {
  await db.execute(sql`
    INSERT INTO stock_location (id, tenant_id, name, code)
    VALUES (${locationId}::uuid, ${TENANT_ID}::uuid, 'Main', 'MAIN')
  `)
}

async function seedItem(
  db: TransactionalDatabase<InventorySchema>,
  itemId: string,
  method: 'fifo' | 'weighted_average',
): Promise<void> {
  await db.execute(sql`
    INSERT INTO stock_item (id, tenant_id, name, method)
    VALUES (${itemId}::uuid, ${TENANT_ID}::uuid, ${itemId}, ${method})
  `)
}

describe('postMovement', () => {
  it('weighted-average receipt then issue computes avg cost and cogs', async () => {
    const db = await freshDb()
    await seedLocation(db)
    await seedItem(db, WEIGHTED_ITEM_ID, 'weighted_average')

    await db.transaction((tx) =>
      postMovement(tx, {
        tenantId: TENANT_ID,
        itemId: WEIGHTED_ITEM_ID,
        locationId: LOCATION_ID,
        kind: 'receipt',
        qtyDelta: 10,
        unitCost: 5,
        occurredAt: NOW,
      }),
    )

    const result = await db.transaction((tx) =>
      postMovement(tx, {
        tenantId: TENANT_ID,
        itemId: WEIGHTED_ITEM_ID,
        locationId: LOCATION_ID,
        kind: 'issue',
        qtyDelta: -4,
        occurredAt: NOW,
      }),
    )

    expect(result.pendingCost).toBe(false)
    expect(Number(result.movement.cogsAmount)).toBe(20)
    expect(Number(result.movement.unitCost)).toBe(5)

    const [position] = await db.execute(sql`
      SELECT qty_on_hand, avg_unit_cost
      FROM stock_position
      WHERE tenant_id = ${TENANT_ID}::uuid
        AND item_id = ${WEIGHTED_ITEM_ID}::uuid
        AND location_id = ${LOCATION_ID}::uuid
    `)
    expect(Number(position?.qty_on_hand ?? 0)).toBe(6)
    expect(Number(position?.avg_unit_cost ?? 0)).toBe(5)
  })

  it('fifo multi-layer issue computes fifo cogs and updates layers', async () => {
    const db = await freshDb()
    await seedLocation(db)
    await seedItem(db, FIFO_ITEM_ID, 'fifo')

    await db.transaction((tx) =>
      postMovement(tx, {
        tenantId: TENANT_ID,
        itemId: FIFO_ITEM_ID,
        locationId: LOCATION_ID,
        kind: 'receipt',
        qtyDelta: 2,
        unitCost: 3,
        occurredAt: new Date('2026-07-04T12:00:00.000Z'),
      }),
    )
    await db.transaction((tx) =>
      postMovement(tx, {
        tenantId: TENANT_ID,
        itemId: FIFO_ITEM_ID,
        locationId: LOCATION_ID,
        kind: 'receipt',
        qtyDelta: 4,
        unitCost: 5,
        occurredAt: new Date('2026-07-04T12:05:00.000Z'),
      }),
    )

    const result = await db.transaction((tx) =>
      postMovement(tx, {
        tenantId: TENANT_ID,
        itemId: FIFO_ITEM_ID,
        locationId: LOCATION_ID,
        kind: 'issue',
        qtyDelta: -5,
        occurredAt: new Date('2026-07-04T12:10:00.000Z'),
      }),
    )

    expect(result.pendingCost).toBe(false)
    expect(Number(result.movement.cogsAmount)).toBe(21)

    const layers = await db.execute(sql`
      SELECT unit_cost, qty_remaining
      FROM stock_cost_layer
      WHERE tenant_id = ${TENANT_ID}::uuid
        AND item_id = ${FIFO_ITEM_ID}::uuid
        AND location_id = ${LOCATION_ID}::uuid
      ORDER BY created_at ASC
    `)
    expect(layers.map((layer) => Number(layer.qty_remaining ?? 0))).toEqual([0, 1])
    expect(layers.map((layer) => Number(layer.unit_cost ?? 0))).toEqual([3, 5])
  })

  it('allowNegative=true issue against zero stock sets pendingCost', async () => {
    const db = await freshDb()
    await seedLocation(db)
    await seedItem(db, WEIGHTED_ITEM_ID, 'weighted_average')

    const result = await db.transaction((tx) =>
      postMovement(tx, {
        tenantId: TENANT_ID,
        itemId: WEIGHTED_ITEM_ID,
        locationId: LOCATION_ID,
        kind: 'issue',
        qtyDelta: -2,
        occurredAt: NOW,
        allowNegative: true,
      }),
    )

    expect(result.pendingCost).toBe(true)
    expect(result.movement.pendingCost).toBe(true)
    expect(Number(result.movement.cogsAmount)).toBe(0)
  })

  it('allowNegative=false issue against insufficient stock throws OversoldError', async () => {
    const db = await freshDb()
    await seedLocation(db)
    await seedItem(db, WEIGHTED_ITEM_ID, 'weighted_average')

    await expect(
      db.transaction((tx) =>
        postMovement(tx, {
          tenantId: TENANT_ID,
          itemId: WEIGHTED_ITEM_ID,
          locationId: LOCATION_ID,
          kind: 'issue',
          qtyDelta: -1,
          occurredAt: NOW,
          allowNegative: false,
        }),
      ),
    ).rejects.toSatisfy((error) => isOversoldError(error))
  })

  it('idempotent replay returns the same movement without inserting a second row', async () => {
    const db = await freshDb()
    await seedLocation(db)
    await seedItem(db, WEIGHTED_ITEM_ID, 'weighted_average')

    const first = await db.transaction((tx) =>
      postMovement(tx, {
        tenantId: TENANT_ID,
        itemId: WEIGHTED_ITEM_ID,
        locationId: LOCATION_ID,
        kind: 'receipt',
        qtyDelta: 3,
        unitCost: 9,
        holderRef: 'holder-1',
        occurredAt: NOW,
      }),
    )

    const replay = await db.transaction((tx) =>
      postMovement(tx, {
        tenantId: TENANT_ID,
        itemId: WEIGHTED_ITEM_ID,
        locationId: LOCATION_ID,
        kind: 'receipt',
        qtyDelta: 3,
        unitCost: 9,
        holderRef: 'holder-1',
        occurredAt: NOW,
      }),
    )

    expect(replay.movement.id).toBe(first.movement.id)
    const [counted] = await db.execute(sql`
      SELECT COUNT(*)::int AS count
      FROM stock_movement
      WHERE tenant_id = ${TENANT_ID}::uuid
        AND item_id = ${WEIGHTED_ITEM_ID}::uuid
        AND location_id = ${LOCATION_ID}::uuid
    `)
    expect(Number(counted?.count ?? 0)).toBe(1)
  })
})

describe('postMovement concurrency (real Postgres)', () => {
  let db: TransactionalDatabase<InventorySchema>
  let stop: (() => Promise<void>) | undefined

  beforeAll(async () => {
    const pg = await startPg()
    db = pg.db
    stop = pg.stop
  }, 120_000)

  afterAll(async () => {
    await stop?.()
  }, 30_000)

  it('two concurrent allowNegative=false issues cannot both succeed when only one unit exists', async () => {
    await seedLocation(db)
    await seedItem(db, CONCURRENCY_ITEM_ID, 'weighted_average')
    await db.transaction((tx) =>
      postMovement(tx, {
        tenantId: TENANT_ID,
        itemId: CONCURRENCY_ITEM_ID,
        locationId: LOCATION_ID,
        kind: 'receipt',
        qtyDelta: 1,
        unitCost: 10,
        occurredAt: NOW,
      }),
    )

    let resolveHold!: () => void
    const hold = new Promise<void>((resolve) => {
      resolveHold = resolve
    })

    let txALocked!: () => void
    const txAHasLock = new Promise<void>((resolve) => {
      txALocked = resolve
    })

    const txA = db.transaction(async (tx) => {
      await postMovement(tx, {
        tenantId: TENANT_ID,
        itemId: CONCURRENCY_ITEM_ID,
        locationId: LOCATION_ID,
        kind: 'issue',
        qtyDelta: -1,
        occurredAt: NOW,
        allowNegative: false,
      })
      txALocked()
      await hold
    })

    await txAHasLock

    const txB = db.transaction((tx) =>
      postMovement(tx, {
        tenantId: TENANT_ID,
        itemId: CONCURRENCY_ITEM_ID,
        locationId: LOCATION_ID,
        kind: 'issue',
        qtyDelta: -1,
        occurredAt: NOW,
        allowNegative: false,
      }),
    )

    await sleep(400)
    resolveHold()

    const results = await Promise.allSettled([txA, txB])
    const fulfilled = results.filter((result) => result.status === 'fulfilled')
    const rejected = results.filter((result) => result.status === 'rejected')

    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    expect(isOversoldError((rejected[0] as PromiseRejectedResult).reason)).toBe(true)

    const [counted] = await db.execute(sql`
      SELECT COUNT(*)::int AS count
      FROM stock_movement
      WHERE tenant_id = ${TENANT_ID}::uuid
        AND item_id = ${CONCURRENCY_ITEM_ID}::uuid
        AND location_id = ${LOCATION_ID}::uuid
    `)
    expect(Number(counted?.count ?? 0)).toBe(2)
  })

  it.each(['fifo', 'weighted_average'] as const)('two calls at once reverse a receipt once, %s', async (method) => {
    const position = { tenantId: TENANT_ID, itemId: crypto.randomUUID(), locationId: crypto.randomUUID() }
    const holderRef = `mistake-${method}`
    await db.execute(sql`
      INSERT INTO stock_location (id, tenant_id, name) VALUES (${position.locationId}::uuid, ${TENANT_ID}::uuid, 'Reversals')
    `)
    await seedItem(db, position.itemId, method)
    const receive = (qtyDelta: number, unitCost: number, reference?: string) => db.transaction((tx) =>
      postMovement(tx, { ...position, kind: 'receipt', qtyDelta, unitCost, holderRef: reference, occurredAt: NOW }))
    await receive(10, 5)
    await receive(2, 50, holderRef)

    const [one, two] = await Promise.all([1, 2].map(() => reverseMovement(db, { tenantId: TENANT_ID, holderRef })))
    expect(one?.map(({ movement }) => movement.id)).toEqual(two?.map(({ movement }) => movement.id))
    const { qty, value } = await getValuation(db, { ...position, asOf: new Date('2100-01-01T00:00:00.000Z') })
    // Two of the oldest ones went out, or two at the average.
    expect([Number(qty), Number(value)]).toEqual([10, method === 'fifo' ? 140 : 125])
  })

  it.each(['fifo', 'weighted_average'] as const)('two deliveries at once cover a sale that waits for its goods once, %s', async (method) => {
    const position = { tenantId: TENANT_ID, itemId: crypto.randomUUID(), locationId: crypto.randomUUID() }
    await db.execute(sql`
      INSERT INTO stock_location (id, tenant_id, name) VALUES (${position.locationId}::uuid, ${TENANT_ID}::uuid, 'Deliveries')
    `)
    await seedItem(db, position.itemId, method)
    const post = (movement: { kind: 'issue' | 'receipt'; qtyDelta: number; unitCost?: number }) =>
      db.transaction((tx) => postMovement(tx, { ...position, ...movement, occurredAt: NOW }))
    await post({ kind: 'issue', qtyDelta: -3 })

    await Promise.all([7, 9].map((unitCost) => post({ kind: 'receipt', qtyDelta: 2, unitCost })))

    const period = { ...position, from: NOW, to: NOW }
    const cogs = Number((await getCogs(db, period)).total)
    const stock = Number((await getValuation(db, { ...position, asOf: NOW })).value)
    // The four goods cost 32. The one that is left is from the delivery that was posted second.
    expect([[23, 9], [25, 7]]).toContainEqual([cogs, stock])
  })
})
