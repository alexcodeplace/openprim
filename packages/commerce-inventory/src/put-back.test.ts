import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { PostgresTransaction, TransactionalDatabase } from '@openprim/db'
import type pg from 'pg'
import { commitStock } from './commit-stock.js'
import { consume } from './consume.js'
import { isInventoryItemNotFoundError, isInventoryValidationError, isReturnExceedsSoldError, ReturnExceedsSoldError } from './errors.js'
import { getAvailability } from './get-availability.js'
import { pushSchema } from './migrate.js'
import { startPg } from './pg-harness.js'
import { putBack, type PutBackInput } from './put-back.js'
import { release } from './release.js'
import { reserve } from './reserve.js'
import type { InventorySchema } from './schema.js'
import { setInventory } from './set-inventory.js'

type Tx = PostgresTransaction<InventorySchema>
const NOW = new Date()

let db: TransactionalDatabase<InventorySchema>
let pool: pg.Pool
let stop: (() => Promise<void>) | undefined
beforeAll(async () => {
  ;({ db, pool, stop } = await startPg())
}, 120_000)
afterAll(async () => { await stop?.() }, 30_000)

async function item(quantityTotal: number | null = 10): Promise<string> {
  const skuId = crypto.randomUUID()
  await db.transaction((tx) => setInventory(tx, { skuId, quantityTotal }))
  return skuId
}
const hold = (skuId: string, qty: number) => db.transaction((tx) => reserve(tx, { skuId, qty, holderRef: crypto.randomUUID(), now: NOW }))
/** A hold that was paid. */
async function sell(skuId: string, qty: number): Promise<string> {
  const { reservationId } = await hold(skuId, qty)
  await db.transaction((tx) => consume(tx, reservationId))
  return reservationId
}
const back = (input: PutBackInput) => db.transaction((tx) => putBack(tx, input))
const sold = async (skuId: string) => (await pool.query('SELECT quantity_sold FROM inventory_item WHERE sku_id = $1', [skuId])).rows[0].quantity_sold as number
const returns = async (skuId: string) => (await pool.query('SELECT count(*)::int AS n FROM stock_return WHERE sku_id = $1', [skuId])).rows[0].n as number

describe('putBack (real Postgres)', () => {
  it('puts an item back on sale once per key', async () => {
    const skuId = await item(3)
    const reservationId = await sell(skuId, 3)
    expect(await getAvailability(db, skuId)).toBe(0)

    const input = { key: 'return-1:line-1', skuId, qty: 1, reservationId }
    expect(await back(input)).toBe(true)
    expect(await back(input)).toBe(false)
    expect(await getAvailability(db, skuId)).toBe(1)
    expect(await sold(skuId)).toBe(2)
    expect(await returns(skuId)).toBe(1)
  })

  it('refuses more than was sold from a hold, across all returns', async () => {
    const skuId = await item()
    const reservationId = await sell(skuId, 2)
    await sell(skuId, 5)
    await back({ key: 'hold-a', skuId, qty: 1, reservationId })
    await expect(back({ key: 'hold-b', skuId, qty: 2, reservationId })).rejects.toMatchObject({
      code: 'RETURN_EXCEEDS_SOLD', skuId, requested: 2, sold: 2, returned: 1,
    })
    expect(await sold(skuId)).toBe(6)
    await back({ key: 'hold-b', skuId, qty: 1, reservationId })
    await expect(back({ key: 'hold-c', skuId, qty: 1, reservationId })).rejects.toSatisfy(isReturnExceedsSoldError)
  })

  it('refuses goods that were never sold: a hold that is open, was released or does not exist', async () => {
    const skuId = await item()
    await sell(skuId, 5)
    const open = (await hold(skuId, 1)).reservationId
    const released = (await hold(skuId, 1)).reservationId
    await db.transaction((tx) => release(tx, released))
    for (const reservationId of [open, released]) {
      await expect(back({ key: 'never', skuId, qty: 1, reservationId })).rejects.toMatchObject({ code: 'STOCK_RESERVATION_INVALID_STATE' })
    }
    await expect(back({ key: 'never', skuId, qty: 1, reservationId: crypto.randomUUID() })).rejects.toMatchObject({ code: 'STOCK_RESERVATION_NOT_FOUND' })
    const other = await item()
    await sell(other, 1)
    await expect(back({ key: 'never', skuId: other, qty: 1, reservationId: await sell(skuId, 1) })).rejects.toMatchObject({ code: 'STOCK_RESERVATION_CONFLICT' })
    expect(await sold(skuId)).toBe(6)
    expect(await returns(skuId)).toBe(0)
  })

  it('counts per order line for stock that was sold without a hold', async () => {
    const skuId = await item()
    await db.transaction((tx) => commitStock(tx, skuId, 7))
    const soldOn = { ref: crypto.randomUUID(), qty: 2 }
    await back({ key: 'line-a', skuId, qty: 2, soldOn })
    await expect(back({ key: 'line-b', skuId, qty: 1, soldOn })).rejects.toMatchObject({ code: 'RETURN_EXCEEDS_SOLD', sold: 2, returned: 2 })
    // Another line of the same product has its own limit.
    await back({ key: 'line-c', skuId, qty: 1, soldOn: { ref: crypto.randomUUID(), qty: 1 } })
    expect(await sold(skuId)).toBe(4)
    // How many were sold on a line does not change later.
    await expect(back({ key: 'line-d', skuId, qty: 1, soldOn: { ...soldOn, qty: 9 } })).rejects.toMatchObject({ code: 'STOCK_RESERVATION_CONFLICT', field: 'soldOn' })
  })

  it('never puts back more than was sold of the product, whatever the line says', async () => {
    const skuId = await item()
    await db.transaction((tx) => commitStock(tx, skuId, 1))
    await expect(back({ key: 'all-a', skuId, qty: 2, soldOn: { ref: 'line', qty: 2 } })).rejects.toMatchObject({ code: 'RETURN_EXCEEDS_SOLD', sold: 1, returned: 0 })
    await expect(back({ key: 'all-b', skuId, qty: 2 })).rejects.toSatisfy(isReturnExceedsSoldError)
    expect(await back({ key: 'all-c', skuId, qty: 1 })).toBe(true)
    await expect(back({ key: 'all-d', skuId, qty: 1 })).rejects.toSatisfy(isReturnExceedsSoldError)
    expect(await sold(skuId)).toBe(0)
  })

  it('refuses the same key for another return', async () => {
    const [skuId, other] = [await item(), await item()]
    const reservationId = await sell(skuId, 3)
    await sell(other, 3)
    await back({ key: 'same', skuId, qty: 1, reservationId })
    for (const input of [{ skuId, qty: 2, reservationId }, { skuId, qty: 1 }, { skuId, qty: 1, soldOn: { ref: 'line', qty: 1 } }, { skuId: other, qty: 1 }]) {
      await expect(back({ key: 'same', ...input })).rejects.toMatchObject({ code: 'STOCK_RESERVATION_CONFLICT', field: 'key' })
    }
    expect([await sold(skuId), await sold(other)]).toEqual([2, 3])
  })

  it('works for a product without a stock limit', async () => {
    const skuId = await item(null)
    const reservationId = await sell(skuId, 2)
    expect(await back({ key: 'unlimited', skuId, qty: 2, reservationId })).toBe(true)
    expect(await sold(skuId)).toBe(0)
    expect(await getAvailability(db, skuId)).toBeNull()
  })

  it('checks its input', async () => {
    const skuId = await item()
    await sell(skuId, 1)
    const good: PutBackInput = { key: 'input', skuId, qty: 1 }
    for (const over of [{ key: '' }, { key: ' a' }, { key: 'x'.repeat(201) }, { qty: 0 }, { qty: 1.5 }, { skuId: 'x' }, { reservationId: 'x' }, { soldOn: { ref: '', qty: 1 } },
      { soldOn: { ref: 'line', qty: 0 } }, { reservationId: crypto.randomUUID(), soldOn: { ref: 'line', qty: 1 } }]) {
      await expect(back({ ...good, ...over }), JSON.stringify(over)).rejects.toSatisfy(isInventoryValidationError)
    }
    await expect(back({ ...good, skuId: crypto.randomUUID() })).rejects.toSatisfy(isInventoryItemNotFoundError)
    expect(await sold(skuId)).toBe(1)
  })

  it('creates its table on a database from before', async () => {
    const skuId = await item()
    await sell(skuId, 1)
    await pool.query('DROP TABLE stock_return')
    await pushSchema(db)
    await pushSchema(db)
    expect(await back({ key: 'after-update', skuId, qty: 1 })).toBe(true)
  })

  it.each([
    ['read committed', 'RETURN_EXCEEDS_SOLD'],
    ['repeatable read', 'STOCK_RESERVATION_RETRY'],
    ['serializable', 'STOCK_RESERVATION_RETRY'],
  ] as const)('puts the last sold item back once when two people click at %s', async (isolationLevel, refused) => {
    const skuId = await item()
    const reservationId = await sell(skuId, 1)
    await sell(skuId, 4)
    const late = db.transaction(async (tx: Tx) => {
      await tx.execute(sql`SELECT count(*) FROM stock_return`)
      await db.transaction((other) => putBack(other, { key: `first ${isolationLevel}`, skuId, qty: 1, reservationId }), { isolationLevel })
      return putBack(tx, { key: `second ${isolationLevel}`, skuId, qty: 1, reservationId })
    }, { isolationLevel })
    await expect(late).rejects.toMatchObject({ code: refused })
    expect(await sold(skuId)).toBe(4)
  })

  it('has an error with a guard', () => {
    const error = new ReturnExceedsSoldError({ skuId: 'sku', requested: 2, sold: 1, returned: 0 })
    expect(isReturnExceedsSoldError(error)).toBe(true)
    expect(isReturnExceedsSoldError({ name: 'ReturnExceedsSoldError', code: 'OTHER' })).toBe(false)
  })
})
