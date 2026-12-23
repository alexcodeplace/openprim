import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { PostgresTransaction, TransactionalDatabase } from '@openprim/db'
import type pg from 'pg'
import { commitStock } from './commit-stock.js'
import { commitStockReservation, reconcileStockReservation, type StockCommitmentFacts, type StockCommitmentReader } from './commitments.js'
import { consume } from './consume.js'
import { setOwnedInventory } from './ownership.js'
import { startPg } from './pg-harness.js'
import { release } from './release.js'
import { reserve } from './reserve.js'
import type { InventorySchema } from './schema.js'
import { setInventory } from './set-inventory.js'
import { sweepStaleReservations } from './sweep.js'

type Tx = PostgresTransaction<InventorySchema>

const NOW = new Date()
const LATER = new Date(NOW.getTime() + 60 * 60_000)
const RETRY = 'STOCK_RESERVATION_RETRY'

let db: TransactionalDatabase<InventorySchema>
let pool: pg.Pool
let stop: (() => Promise<void>) | undefined

beforeAll(async () => {
  ;({ db, pool, stop } = await startPg())
}, 120_000)
afterAll(async () => { await stop?.() }, 30_000)

/** Two transactions at once are two connections, and every one of these tests has two. */
describe.each([
  { level: 'read committed', refused: 'OVERSOLD', stale: 'done' },
  { level: 'repeatable read', refused: RETRY, stale: RETRY },
  { level: 'serializable', refused: RETRY, stale: RETRY },
] as const)('stock at $level', ({ level, refused, stale }) => {
  const at = <T>(work: (tx: Tx) => Promise<T>) => db.transaction(work, { isolationLevel: level })
  /** What the app gets: 'done', or the code of the error that comes out of the transaction. */
  const outcome = (work: Promise<unknown>) => work.then(() => 'done', (error: { code?: string }) => error.code ?? String(error))

  async function item(quantityTotal: number | null): Promise<string> {
    const skuId = crypto.randomUUID()
    await db.transaction((tx) => setInventory(tx, { skuId, quantityTotal }))
    return skuId
  }
  const hold = (tx: Tx, skuId: string, holderRef: string, qty = 1) => reserve(tx, { skuId, qty, holderRef, now: NOW })

  async function stock(skuId: string) {
    const { rows } = await pool.query<{ total: number; sold: number; held: number }>(`
      SELECT quantity_total AS total, quantity_sold AS sold, (SELECT COALESCE(SUM(qty), 0)::int FROM stock_reservation
        WHERE sku_id = $1 AND consumed_at IS NULL AND released_at IS NULL) AS held
      FROM inventory_item WHERE sku_id = $1`, [skuId])
    return rows[0]
  }

  async function untilOneWaits(): Promise<void> {
    for (let tries = 0; tries < 400; tries++) {
      const { rows } = await pool.query('SELECT 1 FROM pg_stat_activity WHERE cardinality(pg_blocking_pids(pid)) > 0')
      if (rows.length > 0) return
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    throw new Error('nobody waits for anybody')
  }

  /** `late` has looked at the database already when `first` starts and commits, and goes on after that. */
  function overtaken<T>(first: (tx: Tx) => Promise<unknown>, late: (tx: Tx) => Promise<T>): Promise<T> {
    return at(async (tx) => {
      await tx.execute(sql`SELECT count(*) FROM inventory_item`)
      await at(first)
      return late(tx)
    })
  }

  it('sells the last item once when the second buyer waits for the first', async () => {
    const skuId = await item(1)
    let second: Promise<string> | undefined
    await at(async (tx) => {
      await hold(tx, skuId, 'first')
      second = outcome(at((other) => hold(other, skuId, 'second')))
      await untilOneWaits()
    })

    expect(await second).toBe(refused)
    expect(await stock(skuId)).toEqual({ total: 1, sold: 0, held: 1 })
    expect(await outcome(at((tx) => hold(tx, skuId, 'second')))).toBe('OVERSOLD')
  })

  it('sells the last item once when the first buyer is done before the second reserves', async () => {
    const skuId = await item(1)
    expect(await outcome(overtaken((tx) => hold(tx, skuId, 'first'), (tx) => hold(tx, skuId, 'second')))).toBe(refused)
    expect(await stock(skuId)).toEqual({ total: 1, sold: 0, held: 1 })
  })

  it('sells the last item once when the other transaction runs at the default level', async () => {
    const skuId = await item(1)
    const late = at(async (tx) => {
      await tx.execute(sql`SELECT count(*) FROM inventory_item`)
      await db.transaction((other) => hold(other, skuId, 'webhook'))
      return hold(tx, skuId, 'cart')
    })
    expect(await outcome(late)).toBe(refused)
    expect(await stock(skuId)).toEqual({ total: 1, sold: 0, held: 1 })
  })

  it('does not sell an item directly that a cart has just taken', async () => {
    const skuId = await item(1)
    expect(await outcome(overtaken((tx) => hold(tx, skuId, 'cart'), (tx) => commitStock(tx, skuId, 1)))).toBe(refused)
    expect(await stock(skuId)).toEqual({ total: 1, sold: 0, held: 1 })
  })

  it('does not hold an item that has just been sold directly', async () => {
    const skuId = await item(1)
    expect(await outcome(overtaken((tx) => commitStock(tx, skuId, 1), (tx) => hold(tx, skuId, 'cart')))).toBe(refused)
    expect(await stock(skuId)).toEqual({ total: 1, sold: 1, held: 0 })
  })

  it('does not lower the total below what a cart has just taken', async () => {
    const skuId = await item(5)
    expect(await outcome(overtaken((tx) => hold(tx, skuId, 'cart', 5), (tx) => setInventory(tx, { skuId, quantityTotal: 4 }))))
      .toBe(level === 'read committed' ? 'INVENTORY_VALIDATION' : RETRY)
    expect(await stock(skuId)).toEqual({ total: 5, sold: 0, held: 5 })
  })

  it('says to retry when two sellers create the same stock row', async () => {
    const skuId = crypto.randomUUID()
    const create = (tx: Tx) => setOwnedInventory(tx, { skuId, vendorId: 'vendor-1', quantityTotal: 3 })
    expect(await outcome(overtaken(create, create))).toBe(stale)
    expect(await stock(skuId)).toEqual({ total: 3, sold: 0, held: 0 })
  })

  it('counts a hold once when two payments consume it', async () => {
    const skuId = await item(2)
    const { reservationId } = await at((tx) => hold(tx, skuId, 'cart'))
    expect(await outcome(overtaken((tx) => consume(tx, reservationId), (tx) => consume(tx, reservationId)))).toBe(stale)
    expect(await stock(skuId)).toEqual({ total: 2, sold: 1, held: 0 })
  })

  it('keeps an item sold when a release comes too late', async () => {
    const skuId = await item(1)
    const { reservationId } = await at((tx) => hold(tx, skuId, 'cart'))
    expect(await outcome(overtaken((tx) => consume(tx, reservationId), (tx) => release(tx, reservationId)))).toBe(stale)
    expect(await stock(skuId)).toEqual({ total: 1, sold: 1, held: 0 })
  })

  it('does not consume a hold that has just been released', async () => {
    const skuId = await item(1)
    const { reservationId } = await at((tx) => hold(tx, skuId, 'cart'))
    expect(await outcome(overtaken((tx) => release(tx, reservationId), (tx) => consume(tx, reservationId)))).toBe(stale)
    expect(await stock(skuId)).toEqual({ total: 1, sold: 0, held: 0 })
  })

  it('does not sweep a hold that has just been paid', async () => {
    const skuId = await item(1)
    const { reservationId } = await at((tx) => hold(tx, skuId, 'cart'))
    expect(await outcome(overtaken((tx) => consume(tx, reservationId), (tx) => sweepStaleReservations(tx, LATER)))).toBe(stale)
    expect(await stock(skuId)).toEqual({ total: 1, sold: 1, held: 0 })
  })

  it('does not give a cart a hold that has just been swept', async () => {
    const skuId = await item(1)
    const old = await at((tx) => hold(tx, skuId, 'cart'))
    const again = overtaken((tx) => sweepStaleReservations(tx, LATER), (tx) => hold(tx, skuId, 'cart'))
    expect(await outcome(again)).toBe(stale)
    const { reservationId } = await at((tx) => hold(tx, skuId, 'cart'))
    expect(reservationId).not.toBe(old.reservationId)
    expect(await stock(skuId)).toEqual({ total: 1, sold: 0, held: 1 })
  })

  it('waits for a sweep that is still running before it gives a cart its old hold', async () => {
    const skuId = await item(1)
    await at((tx) => hold(tx, skuId, 'cart'))
    let again: Promise<string> | undefined
    await at(async (tx) => {
      await sweepStaleReservations(tx, LATER)
      again = outcome(at((other) => hold(other, skuId, 'cart')))
      await untilOneWaits()
    })
    expect(await again).toBe(stale)
    expect((await stock(skuId))?.held).toBe(level === 'read committed' ? 1 : 0)
  })

  it('never sells too much when stock comes back during the transaction, at worst it says OVERSOLD', async () => {
    const skuId = await item(1)
    const { reservationId } = await at((tx) => hold(tx, skuId, 'first'))
    expect(await outcome(overtaken((tx) => release(tx, reservationId), (tx) => hold(tx, skuId, 'second'))))
      .toBe(level === 'read committed' ? 'done' : 'OVERSOLD')
    expect(await outcome(at((tx) => hold(tx, skuId, 'second')))).toBe('done')
    expect(await stock(skuId)).toEqual({ total: 1, sold: 0, held: 1 })
  })

  it('reports another buyer of the same item to a payment as a retry, not as broken data', async () => {
    const skuId = await item(3)
    const target = { ...await at((tx) => hold(tx, skuId, 'paying')), holderRef: 'paying' }
    const source = (state: StockCommitmentFacts['state']): StockCommitmentReader<InventorySchema> =>
      ({ readCommitment: async () => ({ ...target, skuId, qty: 1, state }) })
    const commit = (tx: Tx) => commitStockReservation<InventorySchema>(tx, source('committed'), target)
    const pay = (tx: Tx) => reconcileStockReservation<InventorySchema>(tx, source('paid'), target)

    expect(await outcome(overtaken((tx) => hold(tx, skuId, 'other-1'), commit))).toBe(stale)
    await at(commit)
    expect(await outcome(overtaken((tx) => hold(tx, skuId, 'other-2'), pay))).toBe(stale)
    await at(pay)
    expect(await stock(skuId)).toEqual({ total: 3, sold: 1, held: 2 })
  })
})
