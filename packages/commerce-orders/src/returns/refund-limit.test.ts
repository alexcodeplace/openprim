import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { createPgliteClient } from '@openprim/db/pglite'
import { system } from '@openprim/util/actor'
import { claimForCharge } from '../claim-for-charge.js'
import { createOrder } from '../create-order.js'
import { isRefundExceedsPaidError } from '../errors.js'
import { markPaid } from '../mark-paid.js'
import { pushSchema } from '../migrate.js'
import { order, ordersSchema, refundIntent } from '../schema.js'
import type { NewOrder } from '../types.js'
import { executeRefund } from './execute-refund.js'
import { assertWithinLinePrices } from './refund-limit.js'
import type { RefundPort } from './types.js'

const BUYER_ID = '33333333-3333-4333-8333-333333333333'
const port: RefundPort = async (req) => ({
  kind: 'refunded', refundKey: req.refundKey, chargeKey: req.chargeKey, providerRef: 're_1', amount: req.amount, currency: 'EUR',
})

/** A paid order. Lines are `[price of one piece before tax, pieces]`. */
async function paidOrder(pieces: [bigint, number][], money: { tax?: bigint; shipping?: bigint; discount?: bigint } = {}, vendorId: string | null = null) {
  const db = createPgliteClient({ schema: ordersSchema })
  await pushSchema(db)
  const lines: NewOrder['lines'] = pieces.map(([unitPrice, qty]) => ({
    variantId: crypto.randomUUID(), kind: 'physical', qty, unitPrice, lineTotal: unitPrice * BigInt(qty), currency: 'EUR', vendorId,
  }))
  const { tax = 0n, shipping = 0n, discount = 0n } = money
  const subtotal = lines.reduce((sum, line) => sum + line.lineTotal, 0n)
  const total = subtotal + tax + shipping - discount
  const created = await db.transaction((tx) => createOrder(tx, {
    idempotencyKey: crypto.randomUUID(), buyerRef: { userId: BUYER_ID }, currency: 'EUR', priceMode: 'exclusive',
    subtotal, tax, shipping, discount, total, lines, splits: [{ vendorId, amount: total, funder: vendorId === null ? 'platform' : 'vendor' }],
  }))
  await db.transaction((tx) => claimForCharge(tx, created.id))
  await db.transaction((tx) => markPaid(tx, created.id, 'pi_1'))
  const actor = vendorId === null ? system : { userId: 'seller-1', capabilities: [], vendorId }
  /** Amounts by the position of their line. */
  const refund = (amounts: Record<number, bigint>, through: RefundPort = port) => executeRefund(db, actor, created.id,
    Object.entries(amounts).map(([index, amount]) => ({ orderLineId: created.lines[Number(index)]!.id, qty: 1, amount })), through)
  const status = async () => (await db.select().from(order).where(eq(order.id, created.id)))[0]?.status
  return { db, created, refund, status }
}
const refused = (work: Promise<unknown>) => expect(work).rejects.toSatisfy(isRefundExceedsPaidError)

describe('the limit of a refund per line', () => {
  it('refuses 45.00 for two mugs that cost 30.00, in an order of 120.00', async () => {
    // 15.00 and 90.00 with 19% tax. The order keeps 12.61 and 75.63, and 19.15 of tax for both lines.
    const { db, created, refund, status } = await paidOrder([[1261n, 2], [7563n, 1]], { tax: 1915n })
    await refused(refund({ 0: 4500n }))
    expect(await db.select().from(refundIntent)).toHaveLength(0)
    await expect(refund({ 0: 4500n })).rejects.toMatchObject({
      code: 'REFUND_EXCEEDS_PAID', httpStatus: 422,
      context: { orderId: created.id, orderLineId: created.lines[0]!.id, requested: 4500n, alreadyRefunded: 0n, paid: 4437n },
    })
    await refund({ 0: 1500n })
    await refund({ 0: 1500n })
    await refund({ 1: 9000n })
    expect(await status()).toBe('refunded')
  })

  it('gives a line back with its own tax rate, not with an average one', async () => {
    const { refund } = await paidOrder([[10000n, 1], [10000n, 1], [10000n, 1]], { tax: 2700n })
    // 20% and 7%, and nothing on the third line.
    await refund({ 0: 12000n })
    await refused(refund({ 2: 10710n }))
    await refund({ 1: 10700n })
    await refund({ 2: 10000n })
  })

  it('gives a line back in full when the discount was for another line', async () => {
    const { refund, status } = await paidOrder([[10000n, 1], [10000n, 1]], { discount: 5000n })
    await refund({ 0: 10000n })
    await refund({ 1: 5000n })
    expect(await status()).toBe('refunded')
  })

  it('gives shipping back once, on any line, before or after the goods', async () => {
    const goodsFirst = await paidOrder([[10000n, 1], [10000n, 1], [10000n, 1]], { shipping: 500n })
    await goodsFirst.refund({ 0: 10000n })
    await goodsFirst.refund({ 0: 500n })
    await refused(goodsFirst.refund({ 1: 10500n }))
    await goodsFirst.refund({ 1: 10000n })

    const shippingFirst = await paidOrder([[10000n, 1], [10000n, 1], [10000n, 1]], { shipping: 500n })
    await shippingFirst.refund({ 0: 500n })
    await shippingFirst.refund({ 0: 10000n })
    await refused(shippingFirst.refund({ 1: 10500n }))
  })

  it('lets the rest of an order go back on one line, because then nothing is left to refund', async () => {
    const { refund, status } = await paidOrder([[10000n, 1], [10000n, 1]])
    await refused(refund({ 0: 15000n }))
    await refund({ 0: 4000n })
    await refund({ 0: 16000n })
    expect(await status()).toBe('refunded')
  })

  it('allows a minor unit per piece, because a host may round the tax of each piece', async () => {
    // 5% on 0.10 is half a cent. The order has 1.00 of tax; a host that rounds each piece up gives 0.11 for it.
    const { refund } = await paidOrder([[10n, 100], [10n, 100]], { tax: 100n })
    for (let sent = 0; sent < 100; sent += 20) await refund({ 0: 220n })
    await refused(refund({ 0: 201n }))
  })

  it('counts refunds under way, and not the ones that failed', async () => {
    const { db, refund } = await paidOrder([[10000n, 1], [10000n, 1]])
    await refund({ 0: 6000n }, async () => ({ kind: 'pending' }))
    await refused(refund({ 0: 5000n }))
    await db.update(refundIntent).set({ status: 'failed' })
    await refund({ 0: 5000n })
  })

  it('adds up a line that a request lists twice', async () => {
    const { db, created } = await paidOrder([[10000n, 1], [10000n, 1]])
    const part = { orderLineId: created.lines[0]!.id, qty: 1, amount: 6000n }
    await refused(executeRefund(db, system, created.id, [part, part], port))
  })

  it('still refunds the other lines of an order that gave too much back on one', async () => {
    const { db, created, refund } = await paidOrder([[3000n, 1], [10000n, 1]])
    await db.insert(refundIntent).values({
      orderId: created.id, seq: 1, amount: 4500n, status: 'executed', refundKey: 'refund:before',
      lines: { [created.lines[0]!.id]: { qty: 1, amount: '4500' } },
    })
    await refused(refund({ 0: 1n }))
    await refund({ 1: 8000n })
  })

  it('does not hold a refund from before lines were recorded against a line', async () => {
    const { db, created, refund } = await paidOrder([[10000n, 1], [10000n, 1]])
    await db.insert(refundIntent).values({ orderId: created.id, seq: 1, amount: 3000n, status: 'executed', refundKey: 'refund:before' })
    await refund({ 0: 10000n })
    await refused(refund({ 1: 7001n }))
    await refund({ 1: 7000n })
  })

  it('holds for the vendor of a whole order too, who may refund shipping', async () => {
    const { refund } = await paidOrder([[10000n, 1], [10000n, 1]], { shipping: 500n }, 'vendor-a')
    await refused(refund({ 0: 10502n }))
    await refund({ 0: 10500n })
  })

  it('repeats a refund that was too much and is still under way', async () => {
    const { db, created, refund } = await paidOrder([[3000n, 1], [10000n, 1]])
    await db.insert(refundIntent).values({
      orderId: created.id, seq: 1, amount: 4500n, status: 'pending', refundKey: 'refund:before',
      lines: { [created.lines[0]!.id]: { qty: 1, amount: '4500' } },
    })
    await expect(refund({ 0: 4500n })).resolves.toMatchObject({ kind: 'refunded', amount: 4500n })
  })

  it('never refuses what the buyer paid for a piece or for shipping', () => {
    let seed = 7
    const random = (below: number) => { seed = (seed * 48271) % 2147483647; return seed % below }
    const pick = <T>(values: readonly T[]) => values[random(values.length)]!
    // Rounds half up, like most tax laws, in ten thousandths.
    const share = (value: bigint, rate: bigint) => (value * rate + 5000n) / 10000n
    for (let round = 0; round < 3000; round++) {
      const roundsEachPiece = random(2) === 0
      const lines = Array.from({ length: 1 + random(5) }, (_, index) => {
        const qty = 1 + random(6), unitPrice = BigInt(random(4000)), rate = BigInt(pick([0, 500, 700, 1900, 2700, 10000]))
        return { id: String(index), qty, unitPrice, lineTotal: unitPrice * BigInt(qty), rate, off: BigInt(pick([0, 0, 0, 1000, 5000, 10000])) }
      })
      const shipping = BigInt(random(1000)), shippingTax = share(shipping, BigInt(pick([0, 1900])))
      const pieceNet = (line: (typeof lines)[number]) => line.unitPrice - share(line.unitPrice, line.off)
      const pieceTax = (line: (typeof lines)[number]) => share(pieceNet(line), line.rate)
      const tax = shippingTax + (roundsEachPiece
        ? lines.reduce((sum, line) => sum + pieceTax(line) * BigInt(line.qty), 0n)
        : (lines.reduce((sum, line) => sum + pieceNet(line) * BigInt(line.qty) * line.rate, 0n) + 5000n) / 10000n)
      const refunded = new Map<string, bigint>()
      const parts = lines.flatMap((line) => Array.from({ length: line.qty }, () => ({ id: line.id, amount: pieceNet(line) + pieceTax(line) })))
      parts.push({ id: pick(lines).id, amount: shipping + shippingTax })
      while (parts.length > 0) {
        const [part] = parts.splice(random(parts.length), 1)
        assertWithinLinePrices({
          orderId: 'order', extras: tax + shipping, lines, refunded: (id) => refunded.get(id) ?? 0n, requested: (id) => (id === part!.id ? part!.amount : 0n),
        })
        refunded.set(part!.id, (refunded.get(part!.id) ?? 0n) + part!.amount)
      }
    }
  })
})
