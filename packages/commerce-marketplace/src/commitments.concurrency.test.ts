import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { PostgresTransaction } from '@openprim/db'
import { getAvailability, inventoryItem, inventorySchema, type InventorySchema, pushSchema, reserve, setInventory } from '@openprim/commerce-inventory'
import { startNativeProofDatabase } from '../../../tools/native-financial-proof-db.mjs'
import { commitStockReservation, reconcileStockReservation, type StockCommitmentFacts, type StockCommitmentReader } from './commitments.js'

type Tx = PostgresTransaction<InventorySchema>
let pg: Awaited<ReturnType<typeof startNativeProofDatabase<InventorySchema>>>
beforeAll(async () => { pg = await startNativeProofDatabase(inventorySchema, async (db) => { await pushSchema(db) }) }, 120_000)
afterAll(async () => { await pg?.stop() }, 30_000)

describe.each([['read committed', 'done'], ['repeatable read', 'STOCK_RESERVATION_RETRY'], ['serializable', 'STOCK_RESERVATION_RETRY']] as const)('a payment at %s', (isolationLevel, overtakenBy) => {
  const at = <T>(work: (tx: Tx) => Promise<T>) => pg.db.transaction(work, { isolationLevel })
  const outcome = (work: Promise<unknown>) => work.then(() => 'done', (error: { code?: string }) => error.code ?? String(error))
  /** `late` has looked at the stock already when another buyer takes some of it. */
  const overtaken = (variantId: string, buyer: string, late: (tx: Tx) => Promise<unknown>) => at(async (tx) => {
    await tx.execute(sql`SELECT count(*) FROM inventory_item`)
    await at((other) => reserve(other, { variantId, qty: 1, holderRef: buyer, now: new Date() }))
    return late(tx)
  })

  it('reports another buyer of the same item as a retry, not as broken data', async () => {
    const variantId = crypto.randomUUID()
    await pg.db.transaction((tx) => setInventory(tx, { variantId, quantityTotal: 3 }))
    const held = await at((tx) => reserve(tx, { variantId, qty: 1, holderRef: 'paying', now: new Date() }))
    const target = { reservationId: held.reservationId, holderRef: 'paying' }
    const source = (state: StockCommitmentFacts['state']): StockCommitmentReader<InventorySchema> => ({ readCommitment: async () => ({ ...target, variantId, qty: 1, state }) })
    const commit = (tx: Tx) => commitStockReservation<InventorySchema>(tx, source('committed'), target)
    const pay = (tx: Tx) => reconcileStockReservation<InventorySchema>(tx, source('paid'), target)

    expect(await outcome(overtaken(variantId, 'other-1', commit))).toBe(overtakenBy)
    await at(commit)
    expect(await outcome(overtaken(variantId, 'other-2', pay))).toBe(overtakenBy)
    await at(pay)
    const [item] = await pg.db.select().from(inventoryItem).where(sql`${inventoryItem.variantId} = ${variantId}::uuid`)
    expect([item?.quantitySold, await getAvailability(pg.db, variantId)]).toEqual([1, 0])
  })
})
