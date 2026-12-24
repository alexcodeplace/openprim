import { and, asc, eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { claimForCharge, createOrder, markPaid, order, refundIntent, type Order, type OrdersSchema, type ProductKind } from '@openprim/commerce-orders'
import { executeRefund, type RefundPort } from '@openprim/commerce-orders/returns'
import type { TransactionalDatabase } from '@openprim/db'
import { system } from '@openprim/util/actor'
import { grantDigitalAccess } from './digital/grant.js'
import { issueDownloadToken } from './digital/token.js'
import { isDownloadNotFoundError, isDownloadRefundedError, isVoucherAlreadyRedeemedError, isVoucherRefundedError, isVoucherWrongVendorError } from './errors.js'
import { fulfillOrder } from './fulfill.js'
import { startPg } from './pg-harness.js'
import { accessGrant, voucher, type FulfillmentDbSchema } from './schema.js'
import { createMemoryFulfillmentPorts, createMemoryStorageAdapter } from './testing.js'
import { ownerKeyOf } from './types.js'
import { issueVoucher } from './voucher/issue.js'
import { redeemVoucher } from './voucher/redeem.js'

const BUYER = { userId: '33333333-3333-4333-8333-333333333333', capabilities: [] }
const VENDOR = 'vendor-a'
const refunded: RefundPort = async (req) => ({
  kind: 'refunded', refundKey: req.refundKey, chargeKey: req.chargeKey, providerRef: 're_1', amount: req.amount, currency: 'EUR',
})
const underWay: RefundPort = async () => ({ kind: 'pending' })

let db: TransactionalDatabase<FulfillmentDbSchema>
let stop: (() => Promise<void>) | undefined
beforeAll(async () => { ({ db, stop } = await startPg()) }, 120_000)
afterAll(async () => { await stop?.() }, 30_000)

type Line = { kind: ProductKind; qty?: number; variantId?: string }
/** A paid order that was delivered, all of it or what `toDeliver` returns. Each unit cost 10.00. */
async function setup(lines: Line[], toDeliver: (paid: Order) => Promise<Order> = async (paid) => paid) {
  const total = lines.reduce((sum, { qty = 1 }) => sum + 1000n * BigInt(qty), 0n)
  const created = await db.transaction((tx) => createOrder(tx, {
    idempotencyKey: crypto.randomUUID(), buyerRef: BUYER, currency: 'EUR', priceMode: 'exclusive',
    subtotal: total, tax: 0n, discount: 0n, total, splits: [{ vendorId: null, amount: total, funder: 'platform' }],
    lines: lines.map(({ kind, qty = 1, variantId = crypto.randomUUID() }) => ({
      variantId, kind, qty, unitPrice: 1000n, lineTotal: 1000n * BigInt(qty), currency: 'EUR', vendorId: VENDOR,
    })),
  }))
  await db.transaction((tx) => claimForCharge(tx, created.id))
  await db.transaction((tx) => markPaid(tx, created.id, `pi_${created.id}`))
  expect(await fulfillOrder(createMemoryFulfillmentPorts({ db }), await toDeliver(created))).toMatchObject({ overall: 'fulfilled' })

  const vouchers = await db.select().from(voucher).where(eq(voucher.orderId, created.id)).orderBy(asc(voucher.unitIndex))
  const [grant] = await db.select().from(accessGrant).where(eq(accessGrant.orderId, created.id))
  const outcome = (work: Promise<unknown>) => work.then(() => 'ok', (error: unknown) => {
    if (isVoucherRefundedError(error) || isDownloadRefundedError(error)) return error.pending ? 'being refunded' : 'refunded'
    throw error
  })
  return {
    id: created.id,
    vouchers,
    refund: (qty: number, amount: bigint, port = refunded, line = 0) =>
      executeRefund(db as unknown as TransactionalDatabase<OrdersSchema>, system, created.id, [{ orderLineId: created.lines[line]!.id, qty, amount }], port),
    providerRefuses: () => db.update(refundIntent).set({ status: 'failed' }).where(and(eq(refundIntent.orderId, created.id), eq(refundIntent.status, 'pending'))),
    redeem: (index: number, options: { allowRefunded?: boolean; vendor?: string } = {}) => outcome(db.transaction((tx) => redeemVoucher(tx, {
      voucherId: vouchers[index]!.id, scanningVendorId: options.vendor ?? VENDOR,
      ...(options.allowRefunded === undefined ? {} : { allowRefunded: options.allowRefunded }),
    }))),
    download: (options?: { allowRefunded?: boolean }, requester = BUYER) =>
      outcome(issueDownloadToken(db, requester, grant!.id, createMemoryStorageAdapter(), options)),
  }
}

describe('a voucher (real Postgres)', () => {
  it('cannot be used after its refund', async () => {
    const { refund, redeem, vouchers } = await setup([{ kind: 'voucher' }])
    await refund(1, 1000n)
    expect(await redeem(0)).toBe('refunded')
    const [row] = await db.select().from(voucher).where(eq(voucher.id, vouchers[0]!.id))
    expect(row).toMatchObject({ state: 'UNREDEEMED', redeemedAt: null })
  })

  it('can be used as often as its line was not refunded', async () => {
    const { refund, redeem } = await setup([{ kind: 'voucher', qty: 3 }, { kind: 'physical' }])
    await refund(1, 1000n)
    expect([await redeem(2), await redeem(0), await redeem(1)]).toEqual(['ok', 'ok', 'refunded'])
  })

  it('can be used when it was delivered after the refund of the others', async () => {
    const { refund, redeem, vouchers } = await setup([{ kind: 'voucher', qty: 4 }, { kind: 'physical' }], async (paid) => {
      await executeRefund(db as unknown as TransactionalDatabase<OrdersSchema>, system, paid.id, [{ orderLineId: paid.lines[0]!.id, qty: 1, amount: 1000n }], refunded)
      return { ...paid, lines: [{ ...paid.lines[0]!, qty: 3 }] }
    })
    expect(vouchers).toHaveLength(3)
    expect([await redeem(0), await redeem(1)]).toEqual(['ok', 'ok'])
    await refund(1, 1000n)
    expect(await redeem(2)).toBe('refunded')
  })

  it('counts the ones that were used before the refund', async () => {
    const { refund, redeem } = await setup([{ kind: 'voucher', qty: 3 }, { kind: 'physical' }])
    expect(await redeem(0)).toBe('ok')
    await refund(2, 2000n)
    expect([await redeem(1), await redeem(2)]).toEqual(['refunded', 'refunded'])
  })

  it('stays usable after a small compensation, and after a refund of another line', async () => {
    const { refund, redeem } = await setup([{ kind: 'voucher', qty: 2 }, { kind: 'physical' }])
    await refund(1, 200n)
    await refund(1, 1000n, refunded, 1)
    expect([await redeem(0), await redeem(1)]).toEqual(['ok', 'ok'])
  })

  it('waits while the refund is under way, and can be used when the provider refuses it', async () => {
    const { refund, providerRefuses, redeem } = await setup([{ kind: 'voucher' }])
    let during: string | undefined
    await refund(1, 1000n, async (request) => {
      during = await redeem(0)
      return underWay(request)
    })
    expect([during, await redeem(0)]).toEqual(['being refunded', 'being refunded'])
    await providerRefuses()
    expect(await redeem(0)).toBe('ok')
  })

  it('can be used after its refund in a shop that allows it', async () => {
    const { refund, redeem } = await setup([{ kind: 'voucher' }])
    await refund(1, 1000n)
    expect([await redeem(0, { allowRefunded: false }), await redeem(0, { allowRefunded: true })]).toEqual(['refunded', 'ok'])
  })

  it('still says first that it was used, or belongs to another vendor', async () => {
    const { refund, redeem } = await setup([{ kind: 'voucher', qty: 2 }])
    expect(await redeem(0)).toBe('ok')
    await refund(2, 2000n)
    await expect(redeem(0)).rejects.toSatisfy(isVoucherAlreadyRedeemedError)
    await expect(redeem(1, { vendor: 'vendor-b' })).rejects.toSatisfy(isVoucherWrongVendorError)
  })

  it('is used once when two are scanned at the same time and one of them was refunded', async () => {
    for (let round = 0; round < 5; round += 1) {
      const { refund, redeem } = await setup([{ kind: 'voucher', qty: 2 }])
      await refund(1, 1000n)
      expect((await Promise.all([redeem(0), redeem(1)])).sort()).toEqual(['ok', 'refunded'])
    }
  })

  it('waits for a refund that has started', async () => {
    const { id, redeem } = await setup([{ kind: 'voucher' }])
    let answer: Promise<string> | undefined
    await db.transaction(async (tx) => {
      await tx.select({ id: order.id }).from(order).where(eq(order.id, id)).for('update')
      answer = redeem(0)
      await new Promise((resolve) => setTimeout(resolve, 300))
      await tx.insert(refundIntent).values({ id: crypto.randomUUID(), orderId: id, seq: 1, amount: 1000n, status: 'pending', refundKey: `refund:${id}` })
    })
    expect(await answer).toBe('being refunded')
  })
})

it('a voucher and a download with IDs of the shop end when the whole order was refunded (real Postgres)', async () => {
  const { id: orderId, refund } = await setup([{ kind: 'physical' }, { kind: 'physical' }])
  const [first, second] = await db.transaction((tx) => issueVoucher(tx, { orderId, lineId: 'gift', qty: 2, vendorId: VENDOR, expiresAt: null }))
  const grant = await db.transaction((tx) => grantDigitalAccess(tx, { orderId, itemId: 'bundle', ownerKey: ownerKeyOf(BUYER), blobKey: 'bundle.zip' }))
  const redeem = (voucherId: string) => db.transaction((tx) => redeemVoucher(tx, { voucherId, scanningVendorId: VENDOR }))
  const download = () => issueDownloadToken(db, BUYER, grant.id, createMemoryStorageAdapter())
  await refund(1, 1000n)
  await redeem(first!.id)
  await download()
  await refund(1, 1000n, refunded, 1)
  await expect(redeem(second!.id)).rejects.toSatisfy(isVoucherRefundedError)
  await expect(download()).rejects.toSatisfy(isDownloadRefundedError)
})

describe('a download (real Postgres)', () => {
  it('cannot be fetched after its refund, and still belongs to its buyer alone', async () => {
    const { refund, download } = await setup([{ kind: 'digital' }])
    expect(await download()).toBe('ok')
    await refund(1, 1000n)
    expect(await download()).toBe('refunded')
    await expect(download({}, { userId: '44444444-4444-4444-8444-444444444444', capabilities: [] })).rejects.toSatisfy(isDownloadNotFoundError)
  })

  it('waits while the refund is under way, and can be fetched when the provider refuses it', async () => {
    const { refund, providerRefuses, download } = await setup([{ kind: 'digital' }])
    await refund(1, 1000n, underWay)
    expect(await download()).toBe('being refunded')
    await providerRefuses()
    expect(await download()).toBe('ok')
  })

  it('can be fetched as long as a part of what it was bought with was not refunded', async () => {
    const variantId = crypto.randomUUID()
    const { refund, download } = await setup([{ kind: 'digital', variantId, qty: 2 }, { kind: 'digital', variantId }, { kind: 'physical' }])
    await refund(1, 1000n)
    expect(await download()).toBe('ok')
    await refund(1, 1000n)
    expect(await download()).toBe('ok')
    await refund(1, 1000n, refunded, 1)
    expect(await download()).toBe('refunded')
  })

  it('can be fetched with another order of the same product', async () => {
    const variantId = crypto.randomUUID()
    const [first, second] = [await setup([{ kind: 'digital', variantId }]), await setup([{ kind: 'digital', variantId }])]
    await first.refund(1, 1000n)
    expect([await first.download(), await second.download()]).toEqual(['refunded', 'ok'])
  })

  it('can be fetched after its refund in a shop that allows it', async () => {
    const { refund, download } = await setup([{ kind: 'digital' }])
    await refund(1, 1000n)
    expect([await download({ allowRefunded: false }), await download({ allowRefunded: true })]).toEqual(['refunded', 'ok'])
  })
})
