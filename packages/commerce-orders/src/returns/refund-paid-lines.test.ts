import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { createPgliteClient } from '@openprim/db/pglite'
import { system } from '@openprim/util/actor'
import { claimForCharge } from '../claim-for-charge.js'
import { createOrder } from '../create-order.js'
import { isRefundExceedsPaidError } from '../errors.js'
import { markPaid } from '../mark-paid.js'
import { pushSchema } from '../migrate.js'
import { order, orderLine, ordersSchema } from '../schema.js'
import type { OrderActor } from '../types.js'
import { executeRefund } from './execute-refund.js'
import { lineRefundStates, refundedUnits } from './refunded-lines.js'
import type { RefundPort } from './types.js'

const port: RefundPort = async (req) => ({
  kind: 'refunded', refundKey: req.refundKey, chargeKey: req.chargeKey, providerRef: 're_1', amount: req.amount, currency: 'EUR',
})
const refused = (work: Promise<unknown>) => expect(work).rejects.toSatisfy(isRefundExceedsPaidError)

type Line = { net: bigint; tax: bigint; off?: bigint; qty?: number; vendorId?: string }
/** A paid order whose lines know what the buyer paid for them. */
async function paidOrder(input: Line[], shipping = 0n, shippingTaxMinor = 0n) {
  const db = createPgliteClient({ schema: ordersSchema })
  await pushSchema(db)
  const lines = input.map(({ net, tax, off = 0n, qty = 1, vendorId }) => ({
    variantId: crypto.randomUUID(), kind: 'physical' as const, qty, unitPrice: net / BigInt(qty), lineTotal: net, currency: 'EUR',
    vendorId: vendorId ?? null, paidMinor: net - off + tax, taxMinor: tax,
  }))
  const sum = (values: bigint[]) => values.reduce((a, b) => a + b, 0n)
  const [subtotal, discount] = [sum(input.map((line) => line.net)), sum(input.map((line) => line.off ?? 0n))]
  const tax = sum(input.map((line) => line.tax)) + shippingTaxMinor
  const total = subtotal + shipping + tax - discount
  const created = await db.transaction((tx) => createOrder(tx, {
    idempotencyKey: crypto.randomUUID(), buyerRef: { guestEmail: 'buyer@example.com' }, currency: 'EUR', priceMode: 'exclusive',
    subtotal, shipping, shippingTaxMinor, tax, discount, total, lines, splits: [{ vendorId: null, amount: total, funder: 'platform' }],
  }))
  await db.transaction((tx) => claimForCharge(tx, created.id))
  await db.transaction((tx) => markPaid(tx, created.id, 'pi_1'))
  const ids = lines.map((line) => created.lines.find((saved) => saved.variantId === line.variantId)!.id)
  const refund = (index: number, amount: bigint, qty = 1, actor: OrderActor = system) =>
    executeRefund(db, actor, created.id, [{ orderLineId: ids[index]!, qty, amount }], port)
  const status = async () => (await db.select().from(order).where(eq(order.id, created.id)))[0]?.status
  const states = async () => {
    const all = await lineRefundStates(db, created.id)
    return ids.map((id) => all.get(id))
  }
  const units = async (index = 0) => (await refundedUnits(db, created.id)).get(ids[index]!)
  /** As an order whose lines do not know what was paid. */
  const forgetPaid = () => db.update(orderLine).set({ paidMinor: null, taxMinor: null })
  return { refund, status, states, units, forgetPaid }
}
const mugs: Line = { net: 2521n, tax: 479n }
const laptop: Line = { net: 84034n, tax: 15966n }

describe('the limit of a refund when lines know what was paid', () => {
  it('refuses 45.00 for mugs of 30.00 next to a laptop with 159.66 of tax', async () => {
    const { refund, status } = await paidOrder([mugs, laptop])
    await refused(refund(0, 4500n))
    await expect(refund(0, 3001n)).rejects.toMatchObject({ context: { requested: 3001n, alreadyRefunded: 0n, paid: 3000n } })
    await refund(0, 1500n)
    await refused(refund(0, 1501n))
    await refund(0, 1500n)
    await refund(1, 100000n)
    expect(await status()).toBe('refunded')
  })

  it('gives a line with a coupon back for what it cost, and the other one in full', async () => {
    const { refund, status } = await paidOrder([{ net: 10000n, tax: 0n, off: 5000n }, { net: 10000n, tax: 0n }])
    await refused(refund(0, 5001n))
    await refund(1, 10000n)
    await refund(0, 5000n)
    expect(await status()).toBe('refunded')
  })

  it('gives shipping and its tax back once, on any line', async () => {
    const { refund } = await paidOrder([mugs, laptop, mugs], 420n, 80n)
    await refund(0, 3500n)
    await refused(refund(1, 100001n))
    await refund(1, 100000n)
    await refund(2, 1000n)
  })

  it('lets the rest of an order go back on one line', async () => {
    const { refund, status } = await paidOrder([mugs, laptop])
    await refund(1, 100000n)
    await refund(1, 3000n)
    expect(await status()).toBe('refunded')
  })

  it('gives a vendor the exact limit of their lines, without shipping', async () => {
    const seller = (vendorId: string): OrderActor => ({ userId: 'seller-1', capabilities: [], vendorId })
    const { refund } = await paidOrder([{ net: 10000n, tax: 700n, vendorId: 'vendor-a' }, { net: 10000n, tax: 1900n, off: 5000n, vendorId: 'vendor-b' }], 500n)
    // By value the vendor would have got half of everything: 88.00.
    await refused(refund(0, 10701n, 1, seller('vendor-a')))
    await refund(0, 10700n, 1, seller('vendor-a'))
    await refused(refund(1, 6901n, 1, seller('vendor-b')))
  })

  it('knows that a line with a coupon was refunded in full', async () => {
    const { refund, states } = await paidOrder([{ net: 10000n, tax: 0n, off: 5000n, qty: 2 }, { net: 10000n, tax: 0n }])
    await refund(0, 2500n)
    expect(await states()).toEqual(['partial', 'none'])
    await refund(0, 2500n)
    expect(await states()).toEqual(['full', 'none'])
  })
})

describe('the refunded units of a line', () => {
  it('are the ones that were paid back, and not those of a small compensation', async () => {
    const { refund, units } = await paidOrder([{ net: 9000n, tax: 0n, qty: 3 }, laptop])
    await refund(0, 500n)
    expect(await units()).toEqual({ qty: 3, refunded: 0, underWay: 0 })
    await refund(0, 3000n)
    expect(await units()).toEqual({ qty: 3, refunded: 1, underWay: 0 })
    await refund(0, 5500n, 2)
    expect(await units()).toEqual({ qty: 3, refunded: 3, underWay: 0 })
    expect(await units(1)).toEqual({ qty: 1, refunded: 0, underWay: 0 })
  })

  it('go by the price after a coupon, also when the only line does not know it', async () => {
    const { refund, units, forgetPaid } = await paidOrder([{ net: 9000n, tax: 0n, off: 4500n, qty: 3 }])
    await refund(0, 1500n)
    expect(await units()).toMatchObject({ refunded: 1 })
    await forgetPaid()
    expect(await units()).toMatchObject({ refunded: 1 })
  })
})
