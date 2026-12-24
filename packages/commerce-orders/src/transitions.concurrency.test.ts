import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { claimForCharge } from './claim-for-charge.js'
import { createOrder } from './create-order.js'
import { isOrderNotChargeableError } from './errors.js'
import { failOrder } from './fail-order.js'
import { markPaid } from './mark-paid.js'
import { startPg } from './pg-harness.js'
import { order } from './schema.js'
import type { PostgresTransaction, TransactionalDatabase } from '@openprim/db'
import type { OrdersSchema } from './schema.js'
import type { NewOrder } from './types.js'

const VARIANT_A = '11111111-1111-4111-8111-111111111111'
const BUYER_ID = '33333333-3333-4333-8333-333333333333'

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function baseOrder(): NewOrder {
  return {
    idempotencyKey: crypto.randomUUID(),
    buyerRef: { userId: BUYER_ID },
    currency: 'USD',
    priceMode: 'exclusive',
    subtotal: 1000n,
    tax: 100n,
    discount: 0n,
    total: 1100n,
    lines: [
      {
        variantId: VARIANT_A,
        kind: 'physical',
        qty: 2,
        unitPrice: 500n,
        lineTotal: 1000n,
        currency: 'USD',
        vendorId: null,
      },
    ],
    splits: [{ vendorId: null, amount: 1100n, funder: 'platform' }],
  }
}

describe('two callers that change one order at once (real Postgres)', () => {
  let db: TransactionalDatabase<OrdersSchema>
  let pool: Awaited<ReturnType<typeof startPg>>['pool']
  let stop: (() => Promise<void>) | undefined

  beforeAll(async () => {
    const pg = await startPg()
    db = pg.db
    pool = pg.pool
    stop = pg.stop
  }, 120_000)

  afterAll(async () => {
    await stop?.()
  }, 30_000)

  it('deterministic interleave: one winner, loser → OrderNotChargeableError, status charging', async () => {
    const created = await db.transaction((tx) => createOrder(tx, baseOrder()))
    const orderId = created.id

    let resolveHold!: () => void
    const hold = new Promise<void>((resolve) => {
      resolveHold = resolve
    })

    const settle = <T>(promise: Promise<T>) => promise.then(
      (value) => ({ status: 'fulfilled' as const, value }),
      (reason: unknown) => ({ status: 'rejected' as const, reason }),
    )
    const txA = settle(db.transaction(async (txA) => {
      await claimForCharge(txA, orderId)
      await hold
    }))

    const txB = settle(db.transaction(async (txB) => {
      await claimForCharge(txB, orderId)
    }))

    await sleep(400)
    resolveHold()

    const results = await Promise.all([txA, txB])
    const fulfilled = results.filter((r) => r.status === 'fulfilled')
    const rejected = results.filter((r) => r.status === 'rejected')

    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    expect(isOrderNotChargeableError((rejected[0] as PromiseRejectedResult).reason)).toBe(true)

    const [row] = await db.select().from(order).where(eq(order.id, orderId))
    expect(row?.status).toBe('charging')
  })

  type Step = (tx: PostgresTransaction<OrdersSchema>, id: string) => Promise<unknown>
  const steps: Record<'claim' | 'fail' | 'pay', Step> = {
    claim: async (tx, id) => (await claimForCharge(tx, id)).status,
    fail: (tx, id) => failOrder(tx, id, 'abandoned'),
    pay: (tx, id) => markPaid(tx, id, 'pi_1'),
  }
  const refused = (error: unknown) => { if (isOrderNotChargeableError(error)) return 'refused'; throw error }

  it.each([
    // An order that somebody started to pay can still end. Its payment is told that the order is over when it comes.
    ['claim', 'fail', ['charging', true], 'failed'],
    ['fail', 'claim', [true, 'refused'], 'failed'],
    ['fail', 'pay', [true, 'refused'], 'failed'],
    ['pay', 'fail', [true, false], 'paid'],
    ['claim', 'pay', ['charging', true], 'paid'],
    ['pay', 'claim', [true, 'refused'], 'paid'],
    ['fail', 'fail', [true, false], 'failed'],
    ['pay', 'pay', [true, false], 'paid'],
  ] as const)('%s, and %s waits for it: %j', async (first, second, answers, status) => {
    const { id } = await db.transaction((tx) => createOrder(tx, baseOrder()))
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    let done!: () => void
    const inside = new Promise<void>((resolve) => { done = resolve })
    const one = db.transaction(async (tx) => {
      const answer = await steps[first](tx, id)
      done()
      await held
      return answer
    })
    await inside
    const two = db.transaction((tx) => steps[second](tx, id)).catch(refused)
    await vi.waitFor(async () => {
      expect((await pool.query("SELECT pid FROM pg_stat_activity WHERE wait_event_type = 'Lock'")).rows).toHaveLength(1)
    }, { timeout: 30_000 })
    release()

    expect([await one, await two]).toEqual(answers)
    expect(await db.select().from(order).where(eq(order.id, id))).toMatchObject([{ status, chargeRef: status === 'paid' ? 'pi_1' : null }])
  })
})
