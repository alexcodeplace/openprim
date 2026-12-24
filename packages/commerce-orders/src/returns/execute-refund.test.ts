import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { createPgliteClient } from '@openprim/db/pglite'
import { system } from '@openprim/util/actor'
import { claimForCharge } from '../claim-for-charge.js'
import { createOrder } from '../create-order.js'
import {
  OrderIdempotencyConflictError,
  isOrderNotChargeableError,
  isOrderNotFoundError,
  isOrderValidationError,
  isRefundExceedsPaidError,
} from '../errors.js'
import { markPaid } from '../mark-paid.js'
import { markUnfulfillable } from '../mark-unfulfillable.js'
import { pushSchema } from '../migrate.js'
import { order, orderLine, ordersSchema, refundIntent } from '../schema.js'
import type { NewOrder } from '../types.js'
import { executeRefund } from './execute-refund.js'
import { lineRefundStates } from './refunded-lines.js'
import type { RefundPort } from './types.js'

const VARIANT_A = '11111111-1111-4111-8111-111111111111'
const VARIANT_B = '22222222-2222-4222-8222-222222222222'
const BUYER_ID = '33333333-3333-4333-8333-333333333333'
const VENDOR_A = 'vendor-a'
const VENDOR_B = 'vendor-b'
const CHARGE_REF = 'ch_test_refund'
const ADMIN = system

async function freshDb() {
  const db = createPgliteClient({ schema: ordersSchema })
  await pushSchema(db)
  return db
}

function orderTotal100(over: Partial<NewOrder> = {}): NewOrder {
  return {
    idempotencyKey: crypto.randomUUID(),
    buyerRef: { userId: BUYER_ID },
    currency: 'USD',
    priceMode: 'exclusive',
    subtotal: 100n,
    tax: 0n,
    discount: 0n,
    total: 100n,
    lines: [
      {
        variantId: VARIANT_A,
        kind: 'physical',
        qty: 1,
        unitPrice: 100n,
        lineTotal: 100n,
        currency: 'USD',
        vendorId: null,
      },
    ],
    splits: [{ vendorId: null, amount: 100n, funder: 'platform' }],
    ...over,
  }
}

function multiVendorOrder(): NewOrder {
  return {
    idempotencyKey: crypto.randomUUID(),
    buyerRef: { userId: BUYER_ID },
    currency: 'USD',
    priceMode: 'exclusive',
    subtotal: 100n,
    tax: 0n,
    discount: 0n,
    total: 100n,
    lines: [
      {
        variantId: VARIANT_A,
        kind: 'physical',
        qty: 1,
        unitPrice: 50n,
        lineTotal: 50n,
        currency: 'USD',
        vendorId: VENDOR_A,
      },
      {
        variantId: VARIANT_B,
        kind: 'physical',
        qty: 1,
        unitPrice: 50n,
        lineTotal: 50n,
        currency: 'USD',
        vendorId: VENDOR_B,
      },
    ],
    splits: [
      { vendorId: VENDOR_A, amount: 50n, funder: 'vendor' },
      { vendorId: VENDOR_B, amount: 50n, funder: 'vendor' },
    ],
  }
}

async function paidOrder(db: Awaited<ReturnType<typeof freshDb>>, input = orderTotal100()) {
  const created = await db.transaction((tx) => createOrder(tx, input))
  await db.transaction((tx) => claimForCharge(tx, created.id))
  await db.transaction((tx) => markPaid(tx, created.id, CHARGE_REF))
  return created
}

function refundedPort(providerRef = 're_test_ok'): RefundPort {
  return async (req) => ({
    kind: 'refunded',
    refundKey: req.refundKey,
    chargeKey: req.chargeKey,
    providerRef,
    amount: req.amount,
    currency: 'USD',
  })
}

function refundLine(orderLineId: string, amount: bigint) {
  return { orderLineId, qty: 1, amount }
}

async function countIntents(db: Awaited<ReturnType<typeof freshDb>>, orderId: string) {
  const rows = await db.select().from(refundIntent).where(eq(refundIntent.orderId, orderId))
  return rows.length
}

describe('executeRefund', () => {
  it('happy path: full refund executes intent and sets order refunded', async () => {
    const db = await freshDb()
    const created = await paidOrder(db)
    const lineId = created.lines[0]!.id

    const res = await executeRefund(
      db, ADMIN,
      created.id,
      [refundLine(lineId, 100n)],
      refundedPort(),
    )

    expect(res.kind).toBe('refunded')

    const intents = await db.select().from(refundIntent).where(eq(refundIntent.orderId, created.id))
    expect(intents).toHaveLength(1)
    expect(intents[0]?.status).toBe('executed')
    expect(intents[0]?.refundKey).toBe(`refund:${intents[0]?.id}`)

    const [row] = await db.select().from(order).where(eq(order.id, created.id))
    expect(row?.status).toBe('refunded')
  })

  it('partial refund sets order partially_refunded', async () => {
    const db = await freshDb()
    const created = await paidOrder(db)
    const lineId = created.lines[0]!.id

    await executeRefund(db, ADMIN, created.id, [refundLine(lineId, 40n)], refundedPort())

    const [row] = await db.select().from(order).where(eq(order.id, created.id))
    expect(row?.status).toBe('partially_refunded')
  })

  it('over-refund: second 60 on a 100 order throws RefundExceedsPaidError', async () => {
    const db = await freshDb()
    const created = await paidOrder(db)
    const lineId = created.lines[0]!.id

    await executeRefund(db, ADMIN, created.id, [refundLine(lineId, 60n)], refundedPort())

    await expect(
      executeRefund(db, ADMIN, created.id, [refundLine(lineId, 60n)], refundedPort()),
    ).rejects.toSatisfy((e) => isRefundExceedsPaidError(e) && e.context.orderId === created.id)
  })

  it('refund allowed on unfulfillable order', async () => {
    const db = await freshDb()
    const created = await paidOrder(db)
    await db.transaction((tx) => markUnfulfillable(tx, created.id, 'no-stock'))
    const lineId = created.lines[0]!.id

    await executeRefund(db, ADMIN, created.id, [refundLine(lineId, 100n)], refundedPort())

    const [row] = await db.select().from(order).where(eq(order.id, created.id))
    expect(row?.status).toBe('refunded')
  })

  it('RefundPort pending leaves intent pending and counts in cap', async () => {
    const db = await freshDb()
    const created = await paidOrder(db)
    const lineId = created.lines[0]!.id
    const pendingPort: RefundPort = async () => ({ kind: 'pending' })

    await executeRefund(db, ADMIN, created.id, [refundLine(lineId, 60n)], pendingPort)

    const intents = await db.select().from(refundIntent).where(eq(refundIntent.orderId, created.id))
    expect(intents[0]?.status).toBe('pending')

    await expect(
      executeRefund(db, ADMIN, created.id, [refundLine(lineId, 50n)], refundedPort()),
    ).rejects.toSatisfy(isRefundExceedsPaidError)
  })

  it('RefundPort throw leaves the intent pending, and a retry continues that refund', async () => {
    const db = await freshDb()
    const created = await paidOrder(db)
    const lineId = created.lines[0]!.id
    const throwingPort: RefundPort = async () => {
      throw new Error('network timeout')
    }

    await expect(
      executeRefund(db, ADMIN, created.id, [refundLine(lineId, 60n)], throwingPort),
    ).rejects.toThrow('network timeout')

    const intents = await db.select().from(refundIntent).where(eq(refundIntent.orderId, created.id))
    expect(intents).toHaveLength(1)
    expect(intents[0]?.status).toBe('pending')
    expect(intents[0]?.refundKey).toBe(`refund:${intents[0]?.id}`)

    const retried = await executeRefund(db, ADMIN, created.id, [refundLine(lineId, 60n)], refundedPort())
    expect(retried).toMatchObject({ kind: 'refunded', refundKey: intents[0]?.refundKey, amount: 60n })
    expect(await countIntents(db, created.id)).toBe(1)
  })

  it('a retried partial refund reaches the provider under one key', async () => {
    const db = await freshDb()
    const created = await paidOrder(db)
    const lineId = created.lines[0]!.id
    const keys: string[] = []
    const paidThenLost: RefundPort = async (req) => {
      keys.push(req.refundKey)
      if (keys.length === 1) throw new Error('response lost')
      return refundedPort()(req)
    }
    await expect(executeRefund(db, ADMIN, created.id, [refundLine(lineId, 40n)], paidThenLost)).rejects.toThrow('response lost')
    await executeRefund(db, ADMIN, created.id, [refundLine(lineId, 40n)], paidThenLost)
    expect(new Set(keys).size).toBe(1)
    const intents = await db.select().from(refundIntent).where(eq(refundIntent.orderId, created.id))
    expect(intents.map((intent) => [intent.amount, intent.status])).toEqual([[40n, 'executed']])
  })

  it('an operation id returns the first result without calling the provider again', async () => {
    const db = await freshDb()
    const created = await paidOrder(db)
    const lineId = created.lines[0]!.id
    let calls = 0
    const port: RefundPort = async (req) => { calls++; return refundedPort('re_' + calls)(req) }
    const once = (amount: bigint, operationId: string) =>
      executeRefund(db, ADMIN, created.id, [refundLine(lineId, amount)], port, { operationId })

    const first = await once(40n, 'op-1')
    expect(await once(40n, 'op-1')).toEqual(first)
    expect(calls).toBe(1)
    await expect(once(41n, 'op-1')).rejects.toBeInstanceOf(OrderIdempotencyConflictError)
    // The same amount again is a new refund when the caller says so.
    await once(40n, 'op-2')
    expect(calls).toBe(2)
    // Also after the order has been refunded in full.
    const last = await once(20n, 'op-3')
    expect(await once(20n, 'op-3')).toEqual(last)
    expect(calls).toBe(3)
    await expect(once(1n, ' ')).rejects.toSatisfy(isOrderValidationError)
  })

  it('two calls at once with one operation id create one refund', async () => {
    const db = await freshDb()
    const created = await paidOrder(db)
    const lines = [refundLine(created.lines[0]!.id, 40n)]
    const results = await Promise.all([1, 2].map(() => executeRefund(db, ADMIN, created.id, lines, refundedPort(), { operationId: 'op' })))
    expect(new Set(results.map((result) => result.kind === 'refunded' && result.refundKey)).size).toBe(1)
    expect(await countIntents(db, created.id)).toBe(1)
  })

  it('rejects refund on unpaid order', async () => {
    const db = await freshDb()
    const created = await db.transaction((tx) => createOrder(tx, orderTotal100()))
    const lineId = created.lines[0]!.id

    await expect(
      executeRefund(db, ADMIN, created.id, [refundLine(lineId, 10n)], refundedPort()),
    ).rejects.toSatisfy(isOrderNotChargeableError)
  })

  it('buyer cannot self-refund (404 before intent)', async () => {
    const db = await freshDb()
    const created = await paidOrder(db)
    const lineId = created.lines[0]!.id

    await expect(
      executeRefund(
        db, { userId: BUYER_ID, capabilities: [] },
        created.id,
        [refundLine(lineId, 10n)],
        refundedPort(),
      ),
    ).rejects.toSatisfy(isOrderNotFoundError)

    expect(await countIntents(db, created.id)).toBe(0)
  })

  it('unrelated actor gets 404 before intent', async () => {
    const db = await freshDb()
    const created = await paidOrder(db)
    const lineId = created.lines[0]!.id

    await expect(
      executeRefund(
        db, { userId: '99999999-9999-4999-8999-999999999999', capabilities: [] },
        created.id,
        [refundLine(lineId, 10n)],
        refundedPort(),
      ),
    ).rejects.toSatisfy(isOrderNotFoundError)

    expect(await countIntents(db, created.id)).toBe(0)
  })

  it('vendor cannot refund foreign line on multi-vendor order', async () => {
    const db = await freshDb()
    const created = await paidOrder(db, multiVendorOrder())
    const foreignLine = created.lines.find((l) => l.vendorId === VENDOR_B)!.id

    await expect(
      executeRefund(
        db, { userId: 'seller-1', capabilities: [], vendorId: VENDOR_A },
        created.id,
        [refundLine(foreignLine, 50n)],
        refundedPort(),
      ),
    ).rejects.toSatisfy(isOrderNotFoundError)

    expect(await countIntents(db, created.id)).toBe(0)
  })

  it('vendor can refund only own line', async () => {
    const db = await freshDb()
    const created = await paidOrder(db, multiVendorOrder())
    const ownLine = created.lines.find((l) => l.vendorId === VENDOR_A)!.id

    await executeRefund(
      db, { userId: 'seller-1', capabilities: [], vendorId: VENDOR_A },
      created.id,
      [refundLine(ownLine, 50n)],
      refundedPort(),
    )

    expect(await countIntents(db, created.id)).toBe(1)
  })

  it('vendor cannot refund more than was paid for its own line', async () => {
    const db = await freshDb()
    const created = await paidOrder(db, multiVendorOrder())
    const line = (vendorId: string) => created.lines.find((l) => l.vendorId === vendorId)!.id
    const asVendor = (vendorId: string, amounts: bigint[]) =>
      executeRefund(db, { userId: 'seller-1', capabilities: [], vendorId }, created.id, amounts.map((amount) => refundLine(line(vendorId), amount)), refundedPort())

    await expect(asVendor(VENDOR_A, [100n])).rejects.toSatisfy(isRefundExceedsPaidError)
    await expect(asVendor(VENDOR_A, [50n, 1n])).rejects.toSatisfy(isRefundExceedsPaidError)
    expect(await countIntents(db, created.id)).toBe(0)

    await asVendor(VENDOR_A, [30n])
    await expect(asVendor(VENDOR_A, [21n])).rejects.toSatisfy(isRefundExceedsPaidError)
    await asVendor(VENDOR_A, [20n])
    // Another vendor's refund does not use up this one's share.
    await asVendor(VENDOR_B, [50n])
    const [row] = await db.select().from(order).where(eq(order.id, created.id))
    expect(row?.status).toBe('refunded')
  })

  it('tells how far the refund of each line has come', async () => {
    const db = await freshDb()
    const created = await paidOrder(db, {
      ...multiVendorOrder(), tax: 20n, shipping: 10n, total: 130n,
      splits: [{ vendorId: VENDOR_A, amount: 65n, funder: 'vendor' }, { vendorId: VENDOR_B, amount: 65n, funder: 'vendor' }],
    })
    const [first, second] = created.lines.map((line) => line.id)
    const pending: RefundPort = async () => ({ kind: 'pending' })
    const refund = (lineId: string, amount: bigint) => executeRefund(db, ADMIN, created.id, [refundLine(lineId, amount)], pending)

    const states = async () => {
      const found = await lineRefundStates(db, created.id)
      return [found.get(first!), found.get(second!)]
    }
    const end = (status: 'executed' | 'failed') => db.update(refundIntent).set({ status }).where(eq(refundIntent.status, 'pending'))

    expect(await states()).toEqual(['none', 'none'])
    await refund(first!, 30n)
    expect(await states()).toEqual(['partial', 'none'])
    await refund(first!, 29n)
    expect(await states()).toEqual(['pending', 'none'])
    await end('failed')
    expect(await states()).toEqual(['none', 'none'])
    // The buyer paid 60 for this line. One minor unit less is still all of it, because hosts round tax in their own way.
    await refund(first!, 59n)
    await end('executed')
    expect(await states()).toEqual(['full', 'none'])
    await refund(second!, 71n)
    expect(await states()).toEqual(['full', 'pending'])
    await end('executed')
    expect(await states()).toEqual(['full', 'full'])
  })

  it('does not take a line for refunded while units of it were not', async () => {
    const db = await freshDb()
    const created = await paidOrder(db)
    const line = created.lines[0]!
    await db.update(orderLine).set({ qty: 5 }).where(eq(orderLine.id, line.id))
    const pending: RefundPort = async () => ({ kind: 'pending' })
    const state = async () => (await lineRefundStates(db, created.id)).get(line.id)
    await executeRefund(db, ADMIN, created.id, [{ orderLineId: line.id, qty: 4, amount: 95n }], pending)
    expect(await state()).toBe('partial')
    await db.update(orderLine).set({ qty: 4 }).where(eq(orderLine.id, line.id))
    expect(await state()).toBe('pending')
    // The order may carry a discount that was for another line.
    const [row] = await db.select().from(orderLine).where(eq(orderLine.id, line.id))
    await db.insert(orderLine).values({ ...row!, id: crypto.randomUUID(), variantId: VARIANT_B })
    await db.update(order).set({ discount: 50n }).where(eq(order.id, created.id))
    expect(await state()).toBe('partial')
    // Refunds from before lines were recorded may have been for any line.
    await db.update(refundIntent).set({ lines: null })
    expect(await state()).toBe('partial')
  })

  it('a repeated refund returns the key the provider gave the first time', async () => {
    const db = await freshDb()
    const created = await paidOrder(db)
    const port: RefundPort = async (req) => ({
      kind: 'refunded', refundKey: `refund:${req.chargeKey}:re_1`, chargeKey: req.chargeKey, providerRef: 're_1', amount: req.amount, currency: 'USD',
    })
    const refund = () => executeRefund(db, ADMIN, created.id, [refundLine(created.lines[0]!.id, 40n)], port, { operationId: 'op' })
    expect(await refund()).toEqual(await refund())
  })

  it('many small lines of a vendor cannot round up to more than their share', async () => {
    const db = await freshDb()
    const base = multiVendorOrder()
    const line = (vendorId: string, lineTotal: bigint) => ({ ...base.lines[0]!, vendorId, qty: 1, unitPrice: lineTotal, lineTotal })
    const created = await paidOrder(db, {
      ...base, subtotal: 20n, tax: 0n, discount: 10n, total: 10n,
      lines: [...Array.from({ length: 10 }, () => line(VENDOR_A, 1n)), line(VENDOR_B, 10n)],
      splits: [{ vendorId: VENDOR_A, amount: 5n, funder: 'vendor' }, { vendorId: VENDOR_B, amount: 5n, funder: 'vendor' }],
    })
    const own = created.lines.filter((l) => l.vendorId === VENDOR_A).map((l) => refundLine(l.id, 1n))
    const refund = (count: number) => executeRefund(db, { userId: 'seller-1', capabilities: [], vendorId: VENDOR_A }, created.id, own.slice(0, count), refundedPort())
    await expect(refund(6)).rejects.toSatisfy(isRefundExceedsPaidError)
    await expect(refund(5)).resolves.toMatchObject({ kind: 'refunded' })
  })

  it('a vendor share follows the order discount, and leaves shipping out', async () => {
    const db = await freshDb()
    const base = multiVendorOrder()
    const created = await paidOrder(db, {
      ...base, discount: 20n, shipping: 10n, total: 90n,
      splits: [{ vendorId: VENDOR_A, amount: 45n, funder: 'vendor' }, { vendorId: VENDOR_B, amount: 45n, funder: 'vendor' }],
    })
    const own = created.lines.find((l) => l.vendorId === VENDOR_A)!.id
    const refund = (amount: bigint) => executeRefund(db, { userId: 'seller-1', capabilities: [], vendorId: VENDOR_A }, created.id, [refundLine(own, amount)], refundedPort())
    await expect(refund(41n)).rejects.toSatisfy(isRefundExceedsPaidError)
    await expect(refund(40n)).resolves.toMatchObject({ kind: 'refunded', amount: 40n })
  })

  it('counts an earlier refund without line amounts against every vendor line', async () => {
    const db = await freshDb()
    const created = await paidOrder(db, multiVendorOrder())
    const own = created.lines.find((l) => l.vendorId === VENDOR_A)!.id
    await db.insert(refundIntent).values({ orderId: created.id, seq: 1, amount: 30n, status: 'executed', refundKey: 'refund:old' })
    const refund = (amount: bigint) => executeRefund(db, { userId: 'seller-1', capabilities: [], vendorId: VENDOR_A }, created.id, [refundLine(own, amount)], refundedPort())
    await expect(refund(21n)).rejects.toSatisfy(isRefundExceedsPaidError)
    await expect(refund(20n)).resolves.toMatchObject({ kind: 'refunded' })
  })

  it('admin can refund', async () => {
    const db = await freshDb()
    const created = await paidOrder(db)
    const lineId = created.lines[0]!.id

    await executeRefund(db, ADMIN, created.id, [refundLine(lineId, 10n)], refundedPort())
    expect(await countIntents(db, created.id)).toBe(1)
  })

  it('empty lines → OrderValidationError with zero intents', async () => {
    const db = await freshDb()
    const created = await paidOrder(db)

    await expect(executeRefund(db, ADMIN, created.id, [], refundedPort())).rejects.toSatisfy(
      (e) => isOrderValidationError(e) && (e as { field: string }).field === 'lines',
    )

    expect(await countIntents(db, created.id)).toBe(0)
  })

  it('phantom orderLineId → 404 for admin and vendor with zero intents', async () => {
    const db = await freshDb()
    const created = await paidOrder(db, multiVendorOrder())
    const phantom = '44444444-4444-4444-8444-444444444444'

    await expect(
      executeRefund(db, ADMIN, created.id, [refundLine(phantom, 10n)], refundedPort()),
    ).rejects.toSatisfy(isOrderNotFoundError)
    expect(await countIntents(db, created.id)).toBe(0)

    await expect(
      executeRefund(
        db, { userId: 'seller-1', capabilities: [], vendorId: VENDOR_A },
        created.id,
        [refundLine(phantom, 10n)],
        refundedPort(),
      ),
    ).rejects.toSatisfy(isOrderNotFoundError)
    expect(await countIntents(db, created.id)).toBe(0)
  })

  it('vendor cannot refund platform line', async () => {
    const db = await freshDb()
    const created = await paidOrder(db)
    const lineId = created.lines[0]!.id

    await expect(
      executeRefund(
        db, { userId: 'seller-1', capabilities: [], vendorId: VENDOR_A },
        created.id,
        [refundLine(lineId, 10n)],
        refundedPort(),
      ),
    ).rejects.toSatisfy(isOrderNotFoundError)

    expect(await countIntents(db, created.id)).toBe(0)
  })

  it('secaudit-orders-refund-amount-positive', async () => {
    // P0 (Gate-4): a non-positive line amount poisons the M8 over-refund cap.
    // The cap SUMs refund_intent.amount, so a claimed -60 intent lets a later
    // +60 over-refund past `paid` (proven: 150 refunded on a 100 order).
    //
    // Oracle note: assert the ERROR TYPE, not just rejection/zero-rows. With the
    // DB CHECK (amount > 0) present, removing the PRE-tx1 code guard makes the
    // negative INSERT throw a Postgres constraint error and roll back to zero
    // rows — so a loose rejects.toThrow() or a countIntents===0 check ALONE still
    // passes with the guard gone. Requiring OrderValidationError('amount') (a
    // pre-tx1 code throw, never a pg error) is what reddens on guard removal.

    // (a) single negative-amount line → OrderValidationError('amount'), zero rows.
    const dbA = await freshDb()
    const createdA = await paidOrder(dbA)
    const lineA = createdA.lines[0]!.id

    await expect(
      executeRefund(dbA, ADMIN, createdA.id, [refundLine(lineA, -1n)], refundedPort()),
    ).rejects.toSatisfy(
      (e) => isOrderValidationError(e) && (e as { field: string }).field === 'amount',
    )
    expect(await countIntents(dbA, createdA.id)).toBe(0)

    // Σ-positive but per-line malformed: [100n, -40n] sums to 60n (passes the Σ
    // safe-int assert) yet carries a negative line — the per-line guard must
    // still reject it before tx1, leaving zero rows.
    await expect(
      executeRefund(
        dbA, ADMIN,
        createdA.id,
        [refundLine(lineA, 100n), refundLine(lineA, -40n)],
        refundedPort(),
      ),
    ).rejects.toSatisfy(
      (e) => isOrderValidationError(e) && (e as { field: string }).field === 'amount',
    )
    expect(await countIntents(dbA, createdA.id)).toBe(0)

    // (b) poison sequence: a rejected -60 must NOT have consumed cap. Then a legit
    // 90 succeeds, and a follow-up 60 correctly trips RefundExceedsPaidError
    // (90+60 > 100) — the cap holds, Σ executed ≤ total.
    const dbB = await freshDb()
    const createdB = await paidOrder(dbB)
    const lineB = createdB.lines[0]!.id

    await expect(
      executeRefund(dbB, ADMIN, createdB.id, [refundLine(lineB, -60n)], refundedPort()),
    ).rejects.toSatisfy(
      (e) => isOrderValidationError(e) && (e as { field: string }).field === 'amount',
    )
    expect(await countIntents(dbB, createdB.id)).toBe(0)

    await executeRefund(dbB, ADMIN, createdB.id, [refundLine(lineB, 90n)], refundedPort())

    await expect(
      executeRefund(dbB, ADMIN, createdB.id, [refundLine(lineB, 60n)], refundedPort()),
    ).rejects.toSatisfy(isRefundExceedsPaidError)

    const executed = await dbB
      .select()
      .from(refundIntent)
      .where(eq(refundIntent.orderId, createdB.id))
    const sumExecuted = executed
      .filter((i) => i.status === 'executed')
      .reduce((acc, i) => acc + i.amount, 0n)
    expect(sumExecuted).toBeLessThanOrEqual(100n)
  })

  it('seq after gapped failed intent uses MAX(seq)+1', async () => {
    const db = await freshDb()
    const created = await paidOrder(db)
    const lineId = created.lines[0]!.id
    const now = new Date()

    await db.insert(refundIntent).values({
      id: '55555555-5555-4555-8555-555555555555',
      orderId: created.id,
      seq: 1,
      amount: 10n,
      status: 'failed',
      refundKey: 'refund:55555555-5555-4555-8555-555555555555',
      createdAt: now,
      updatedAt: now,
    })

    await executeRefund(db, ADMIN, created.id, [refundLine(lineId, 10n)], refundedPort())

    const intents = await db
      .select()
      .from(refundIntent)
      .where(eq(refundIntent.orderId, created.id))
      .orderBy(refundIntent.seq)

    const active = intents.filter((i) => i.status !== 'failed')
    expect(active[0]?.seq).toBe(2)
  })

  it('saves no refund of an amount that the provider can never send', async () => {
    const db = await freshDb()
    const created = await paidOrder(db)
    const refund = (amount: bigint) => executeRefund(db, ADMIN, created.id, [{ orderLineId: created.lines[0]!.id, qty: 1, amount }], refundedPort(), {
      operationId: `refund-${amount}`,
      lookup: {
        reconcileRefund: async () => ({ kind: 'pending_or_unknown' }),
        checkAmount: (asked, currency) => { if (asked % 10n !== 0n) throw new Error(`never ${asked} ${currency}`) },
      },
    })
    await expect(refund(55n)).rejects.toThrow('never 55 USD')
    expect(await db.select().from(refundIntent)).toEqual([])
    expect((await refund(50n)).kind).toBe('refunded')
  })
})
