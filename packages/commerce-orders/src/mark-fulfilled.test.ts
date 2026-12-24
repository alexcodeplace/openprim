import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { createPgliteClient } from '@openprim/db/pglite'
import { system } from '@openprim/util/actor'
import { claimForCharge } from './claim-for-charge.js'
import { createOrder } from './create-order.js'
import { isOrderNotChargeableError } from './errors.js'
import { markFulfilled } from './mark-fulfilled.js'
import { markPaid } from './mark-paid.js'
import { pushSchema } from './migrate.js'
import { executeRefund } from './returns/execute-refund.js'
import type { RefundPort } from './returns/types.js'
import { order, ordersSchema } from './schema.js'
import type { OrderStatus } from './types.js'

const port: RefundPort = async (req) => ({
  kind: 'refunded', refundKey: req.refundKey, chargeKey: req.chargeKey, providerRef: 're_1', amount: req.amount, currency: 'USD',
})

async function setup() {
  const db = createPgliteClient({ schema: ordersSchema })
  await pushSchema(db)
  const created = await db.transaction((tx) => createOrder(tx, {
    idempotencyKey: crypto.randomUUID(), buyerRef: { guestEmail: 'buyer@example.com' }, currency: 'USD', priceMode: 'exclusive',
    subtotal: 1000n, tax: 0n, discount: 0n, total: 1000n, splits: [{ vendorId: null, amount: 1000n, funder: 'platform' }],
    lines: [{ variantId: crypto.randomUUID(), kind: 'physical', qty: 1, unitPrice: 1000n, lineTotal: 1000n, currency: 'USD' }],
  }))
  const status = async () => (await db.select().from(order).where(eq(order.id, created.id)))[0]?.status
  const pay = async () => {
    await db.transaction((tx) => claimForCharge(tx, created.id))
    await db.transaction((tx) => markPaid(tx, created.id, 'pi_1'))
  }
  const fulfil = () => db.transaction((tx) => markFulfilled(tx, created.id))
  const refund = (amount: bigint) => executeRefund(db, system, created.id, [{ orderLineId: created.lines[0]!.id, qty: 1, amount }], port)
  return { db, id: created.id, status, pay, fulfil, refund }
}

describe('markFulfilled', () => {
  it('moves a paid order to fulfilled once', async () => {
    const { status, pay, fulfil } = await setup()
    await pay()
    expect(await fulfil()).toBe(true)
    expect(await status()).toBe('fulfilled')
    expect(await fulfil()).toBe(false)
    expect(await status()).toBe('fulfilled')
  })

  it('keeps the status of an order with a refund, so that the refund stays visible', async () => {
    const { status, pay, fulfil, refund } = await setup()
    await pay()
    await refund(400n)
    expect(await fulfil()).toBe(false)
    expect(await status()).toBe('partially_refunded')
    await refund(600n)
    expect(await fulfil()).toBe(false)
    expect(await status()).toBe('refunded')
  })

  it('leaves a fulfilled order open to refunds and to a repeated webhook', async () => {
    const { db, id, status, pay, fulfil, refund } = await setup()
    await pay()
    await fulfil()
    expect(await db.transaction((tx) => markPaid(tx, id, 'pi_1'))).toBe(false)
    expect(await status()).toBe('fulfilled')
    await refund(400n)
    expect(await status()).toBe('partially_refunded')
  })

  it('refuses an order that is not paid, and one that does not exist', async () => {
    const { db, id, status, fulfil } = await setup()
    for (const from of ['pending', 'charging', 'failed', 'cancelled', 'unfulfillable'] as OrderStatus[]) {
      await db.update(order).set({ status: from }).where(eq(order.id, id))
      await expect(fulfil()).rejects.toSatisfy(isOrderNotChargeableError)
      expect(await status()).toBe(from)
    }
    await expect(db.transaction((tx) => markFulfilled(tx, crypto.randomUUID()))).rejects.toSatisfy(isOrderNotChargeableError)
  })
})
