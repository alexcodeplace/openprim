import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startPg } from '../pg-harness.js'
import { createLedgerTable, paidOrder, type Db } from './stripe-refunds.test-support.js'

let pg: Awaited<ReturnType<typeof startPg>>
let db: Db
beforeAll(async () => {
  pg = await startPg()
  db = pg.db as unknown as Db
  await createLedgerTable(db)
}, 120_000)
afterAll(async () => { await pg?.stop() })

describe('the shop and the webhook at the same moment', () => {
  it('book a new refund once', async () => {
    for (let round = 0; round < 15; round++) {
      const order = await paidOrder(db)
      const webhook = async () => {
        while (order.refunds.length === 0) await new Promise((resolve) => setImmediate(resolve))
        await order.callers.webhook()
      }
      await Promise.all([order.callers.shopThroughRefundCharge(), webhook(), webhook()])
      expect(await order.refundEntries()).toEqual([order.oldKeys.webhook()])
      expect(await order.balance()).toBe(4000n)
    }
  })

  // The shop only knows the old key then, and the webhook only comes with the new one.
  it('book a refund once that an earlier version finished', async () => {
    for (let round = 0; round < 15; round++) {
      const order = await paidOrder(db)
      await order.earlierVersion.refunds()
      await Promise.all([order.callers.shop(), order.callers.webhook(), order.callers.shop('some'), order.callers.webhook('some')])
      expect(await order.refundEntries()).toHaveLength(1)
      expect(await order.balance()).toBe(4000n)
    }
  })

  it.each(['shop', 'webhook'] as const)('add nothing to a refund that the %s of an earlier version booked', async (by) => {
    for (let round = 0; round < 5; round++) {
      const order = await paidOrder(db)
      await order.earlierVersion.losesTheAnswer()
      await order.earlierVersion.books(by)
      await Promise.all([order.callers.shopThroughRefundCharge(), order.callers.webhook(), order.callers.webhook('some'), order.callers.timer()])
      expect(await order.refundEntries()).toEqual([order.oldKeys[by]()])
      expect(order.refunds).toHaveLength(1)
    }
  })
})
