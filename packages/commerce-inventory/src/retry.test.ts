import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { PostgresTransaction, TransactionalDatabase } from '@openprim/db'
import type pg from 'pg'
import { isStockReservationError, StockReservationError } from './commitment-errors.js'
import { isOversoldError, OversoldError } from './errors.js'
import { getAvailability } from './get-availability.js'
import { startPg } from './pg-harness.js'
import { reserve } from './reserve.js'
import { isRetryableStockError, orRetry } from './retry.js'
import type { InventorySchema } from './schema.js'
import { setInventory } from './set-inventory.js'

type Tx = PostgresTransaction<InventorySchema>
const NOW = new Date()

describe('isRetryableStockError', () => {
  const postgres = (code: string) => Object.assign(new Error('from the driver'), { code })

  it('knows the error of this package, and the two codes of Postgres however deep they are', () => {
    expect(isRetryableStockError(new StockReservationError('STOCK_RESERVATION_RETRY'))).toBe(true)
    for (const code of ['40001', '40P01']) {
      expect(isRetryableStockError(postgres(code))).toBe(true)
      expect(isRetryableStockError(new Error('Failed query', { cause: new Error('again', { cause: postgres(code) }) }))).toBe(true)
    }
  })

  it('leaves every other error alone', () => {
    const loop = new Error('its own cause') as Error & { cause?: unknown }
    loop.cause = loop
    for (const error of [new OversoldError('sku', 1), new StockReservationError('STOCK_RESERVATION_CONFLICT'), postgres('23505'),
      new Error('40001'), loop, null, undefined, '40001', 40001]) expect(isRetryableStockError(error)).toBe(false)
  })

  it('keeps the code where a retry loop of the app may look for it, and no SQL', async () => {
    const wrapped = new Error('Failed query: SELECT secret', { cause: postgres('40001') })
    const error: unknown = await orRetry(() => Promise.reject(wrapped)).catch((reason: unknown) => reason)
    expect(isStockReservationError(error)).toBe(true)
    expect(error).toMatchObject({ code: 'STOCK_RESERVATION_RETRY', httpStatus: 409, cause: { code: '40001' } })
    expect(JSON.stringify([error, (error as Error).message, (error as Error).cause])).not.toContain('SELECT')
    await expect(orRetry(() => Promise.reject(postgres('23505')))).rejects.toMatchObject({ code: '23505' })
  })
})

describe('trying again (real Postgres)', () => {
  let db: TransactionalDatabase<InventorySchema>
  let pool: pg.Pool
  let stop: (() => Promise<void>) | undefined

  beforeAll(async () => {
    ;({ db, pool, stop } = await startPg())
  }, 120_000)
  afterAll(async () => { await stop?.() }, 30_000)

  /** The loop from the README. */
  async function withRetry<T>(isolationLevel: 'read committed' | 'repeatable read' | 'serializable', work: (tx: Tx) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await db.transaction(work, { isolationLevel })
      } catch (error) {
        if (!isRetryableStockError(error) || attempt === 50) throw error
      }
    }
  }

  it.each(['read committed', 'repeatable read', 'serializable'] as const)('30 buyers for 5 items at %s: 5 get one, 25 hear OVERSOLD', async (level) => {
    const variantId = crypto.randomUUID()
    await db.transaction((tx) => setInventory(tx, { variantId, quantityTotal: 5 }))
    const answers = await Promise.allSettled(Array.from({ length: 30 }, (_, buyer) =>
      withRetry(level, (tx) => reserve(tx, { variantId, qty: 1, holderRef: `buyer-${buyer}`, now: NOW }))))

    expect(answers.filter((answer) => answer.status === 'fulfilled')).toHaveLength(5)
    expect(answers.filter((answer) => answer.status === 'rejected' && isOversoldError(answer.reason))).toHaveLength(25)
    expect(await getAvailability(db, variantId)).toBe(0)
  })

  it('knows a conflict that Postgres reports outside this package, when the transaction commits', async () => {
    const [mugs, cups] = [crypto.randomUUID(), crypto.randomUUID()]
    for (const variantId of [mugs, cups]) await db.transaction((tx) => setInventory(tx, { variantId, quantityTotal: 5 }))
    let here = 0
    let open = () => {}
    const together = new Promise<void>((resolve) => { open = resolve })
    /** Takes one item because the other one is there: serializable does not allow both at once. */
    const swap = (reads: string, takes: string) => db.transaction(async (tx) => {
      await getAvailability(tx, reads)
      await reserve(tx, { variantId: takes, qty: 1, holderRef: 'swap', now: NOW })
      if (++here === 2) open()
      await together
    }, { isolationLevel: 'serializable' })

    const answers = await Promise.allSettled([swap(mugs, cups), swap(cups, mugs)])
    const failed = answers.flatMap((answer) => answer.status === 'rejected' ? [answer.reason as unknown] : [])
    expect(failed).toHaveLength(1)
    expect(isStockReservationError(failed[0])).toBe(false)
    expect(isRetryableStockError(failed[0])).toBe(true)
  })

  it('knows a deadlock between two carts that hold the same items in another order', async () => {
    const [mugs, cups] = [crypto.randomUUID(), crypto.randomUUID()]
    for (const variantId of [mugs, cups]) await db.transaction((tx) => setInventory(tx, { variantId, quantityTotal: 5 }))
    let here = 0
    let open = () => {}
    const together = new Promise<void>((resolve) => { open = resolve })
    const cart = (holderRef: string, first: string, second: string) => db.transaction(async (tx) => {
      await reserve(tx, { variantId: first, qty: 1, holderRef, now: NOW })
      if (++here === 2) open()
      await together
      await reserve(tx, { variantId: second, qty: 1, holderRef, now: NOW })
    })

    const answers = await Promise.allSettled([cart('one', mugs, cups), cart('two', cups, mugs)])
    const failed = answers.flatMap((answer) => answer.status === 'rejected' ? [answer.reason as unknown] : [])
    expect(failed).toHaveLength(1)
    expect(failed[0]).toMatchObject({ code: 'STOCK_RESERVATION_RETRY' })
    const { rows } = await pool.query('SELECT count(*)::int AS holds FROM stock_reservation WHERE sku_id = ANY($1)', [[mugs, cups]])
    expect(rows[0].holds).toBe(2)
  })
})
