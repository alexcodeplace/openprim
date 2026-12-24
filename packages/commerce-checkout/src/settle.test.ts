import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import * as fulfillmentModule from '@openprim/commerce-fulfillment'
import { claimForCharge, createOrder, isOrderChargeConflictError, order, refundIntent } from '@openprim/commerce-orders'
import type { TransactionalDatabase } from '@openprim/db'
import { buildChargeKey } from './charge-key.js'
import { isFulfillmentIncompleteError, isOrderNotChargeableError } from './errors.js'
import { failCheckout } from './fail.js'
import { startPg } from './pg-harness.js'
import type { CheckoutDbSchema } from './schema.js'
import { settleCheckout } from './settle.js'
import type { CheckoutDeps } from './types.js'
import {
  buildCheckoutDeps,
  BUYER_ID,
  countGrantsForOrder,
  seedDigitalVariant,
  setOrderStatus,
  VARIANT_DIGITAL,
} from './test-fixtures.js'
import { fakeFulfillmentPorts } from './testing/index.js'
import { createSettlementDispatch } from './webhook/index.js'

describe('settleCheckout (real Postgres)', () => {
  let db: TransactionalDatabase<CheckoutDbSchema>
  let stop: (() => Promise<void>) | undefined

  beforeAll(async () => {
    const pg = await startPg()
    db = pg.db
    stop = pg.stop
    await seedDigitalVariant(db, { variantId: VARIANT_DIGITAL, amount: 1000n })
  }, 120_000)

  afterAll(async () => {
    await stop?.()
  }, 30_000)

  async function createChargingOrder() {
    const created = await db.transaction(async (tx) => {
      const orderRow = await createOrder(tx, {
        idempotencyKey: crypto.randomUUID(),
        buyerRef: { userId: BUYER_ID },
        currency: 'USD',
        priceMode: 'exclusive',
        subtotal: 1000n,
        tax: 0n,
        discount: 0n,
        total: 1000n,
        lines: [
          {
            variantId: VARIANT_DIGITAL,
            kind: 'digital',
            qty: 1,
            unitPrice: 1000n,
            lineTotal: 1000n,
            currency: 'USD',
          },
        ],
        splits: [{ vendorId: null, amount: 1000n, funder: 'platform' }],
      })
      return claimForCharge(tx, orderRow.id)
    })
    return created
  }

  it('ends an order whose payment never started, once, and money that comes after that goes back', async () => {
    const waiting = await createChargingOrder()
    await setOrderStatus(db, waiting.id, 'pending')
    const onFail = vi.fn(async () => undefined), onLatePayment = vi.fn(async () => undefined)
    const deps = { ...buildCheckoutDeps(db), onFail, onLatePayment }
    const ended = await Promise.all([failCheckout(deps, waiting.id, 'abandoned'), failCheckout(deps, waiting.id, 'abandoned')])
    expect(ended.sort()).toEqual([false, true])
    expect(onFail).toHaveBeenCalledOnce()

    await createSettlementDispatch(deps)({
      eventId: 'evt_late', kind: 'settlement', chargeKey: buildChargeKey(waiting.id), providerRef: `pi_late_${waiting.id}`, amount: 1000n, currency: 'USD',
    })
    expect(onLatePayment).toHaveBeenCalledExactlyOnceWith({
      order: expect.objectContaining({ id: waiting.id, status: 'failed' }), providerRef: `pi_late_${waiting.id}`, amount: 1000n, currency: 'USD',
    })
    expect((await db.select().from(order).where(eq(order.id, waiting.id)))[0]?.status).toBe('failed')
  })

  it('refuses a finance-managed settlement before paid status, hooks or fulfillment', async () => {
    const charging = await createChargingOrder()
    await db.update(order).set({ financeManaged: true }).where(eq(order.id, charging.id))
    const deps = buildCheckoutDeps(db)
    const onSettle = vi.fn(async () => undefined)
    deps.onSettle = onSettle
    await expect(settleCheckout(deps, charging.id, 'verified-but-managed', 1000n)).rejects.toSatisfy(isOrderNotChargeableError)
    await expect(settleCheckout(deps, charging.id, '')).rejects.toSatisfy(isOrderNotChargeableError)
    expect((await db.select().from(order).where(eq(order.id, charging.id)))[0]?.status).toBe('charging')
    expect(onSettle).not.toHaveBeenCalled()
    expect(await countGrantsForOrder(db, charging.id)).toBe(0)
    await setOrderStatus(db, charging.id, 'paid', 'managed-charge')
    await expect(settleCheckout(deps, charging.id, '')).rejects.toSatisfy(isOrderNotChargeableError)
    expect(await countGrantsForOrder(db, charging.id)).toBe(0)
  })

  it('settle-marks-paid-and-fulfills — order paid with digital grant', async () => {
    const charging = await createChargingOrder()
    const deps = buildCheckoutDeps(db)

    await settleCheckout(deps, charging.id, 'pi_settle_1')

    const [row] = await db.select().from(order).where(eq(order.id, charging.id))
    expect(row?.status).toBe('paid')
    expect(await countGrantsForOrder(db, charging.id)).toBe(1)
  })

  it('settle-idempotent-replay — same providerRef replays fulfill once', async () => {
    const charging = await createChargingOrder()
    const deps = buildCheckoutDeps(db)
    const providerRef = 'pi_idem_1'

    await settleCheckout(deps, charging.id, providerRef)
    await settleCheckout(deps, charging.id, providerRef)

    expect(await countGrantsForOrder(db, charging.id)).toBe(1)
  })

  it('settle-heal-after-paid-crash — replay after partial failure heals fulfillment', async () => {
    const charging = await createChargingOrder()
    const fulfillment = fakeFulfillmentPorts({
      db: db as unknown as TransactionalDatabase<import('@openprim/commerce-fulfillment').FulfillmentDbSchema>,
    })
    let failOnce = true
    const fulfillSpy = vi.spyOn(fulfillmentModule, 'fulfillOrder').mockImplementation(async (...args) => {
      if (failOnce) {
        failOnce = false
        throw new Error('crash before fulfill completes')
      }
      return fulfillmentModule.fulfillOrder(...args)
    })

    const deps = buildCheckoutDeps(db, { fulfillment })
    const providerRef = 'pi_heal_1'

    await expect(settleCheckout(deps, charging.id, providerRef)).rejects.toThrow('crash')
    fulfillSpy.mockRestore()
    await settleCheckout(deps, charging.id, providerRef)

    expect(await countGrantsForOrder(db, charging.id)).toBe(1)
  })

  it('settle-fulfillment-incomplete-throws — unfulfillable outcome throws then heals on replay', async () => {
    const charging = await createChargingOrder()
    const fulfillment = fakeFulfillmentPorts({
      db: db as unknown as TransactionalDatabase<import('@openprim/commerce-fulfillment').FulfillmentDbSchema>,
      resolveBlobKey: async () => '',
    })
    const deps = buildCheckoutDeps(db, { fulfillment })
    const providerRef = 'pi_incomplete_1'

    await expect(settleCheckout(deps, charging.id, providerRef)).rejects.toSatisfy(
      isFulfillmentIncompleteError,
    )

    const [paidRow] = await db.select().from(order).where(eq(order.id, charging.id))
    expect(paidRow?.status).toBe('paid')
    expect(await countGrantsForOrder(db, charging.id)).toBe(0)

    fulfillment.setResolveBlobKey(async (line) => `blob:${line.id}`)
    await settleCheckout(deps, charging.id, providerRef)
    expect(await countGrantsForOrder(db, charging.id)).toBe(1)
  })

  it('settle-replay — the host books an order once, however often the settlement arrives', async () => {
    const charging = await createChargingOrder()
    const deps = buildCheckoutDeps(db)
    const onSettle = vi.fn(async () => undefined)
    deps.onSettle = onSettle

    await settleCheckout(deps, charging.id, 'pi_once')
    await settleCheckout(deps, charging.id, 'pi_once')
    expect(onSettle).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['is done with an order that was refunded', 'refunded', null, true],
    ['reports a line whose full refund is pending', 'paid', 1000n, false],
    ['reports a line that was refunded in part', 'partially_refunded', 100n, false],
  ] as const)('settle-after-refund — a late settlement delivers nothing and %s', async (_name, status, amount, done) => {
    const charging = await createChargingOrder()
    const fulfillment = fakeFulfillmentPorts({
      db: db as unknown as TransactionalDatabase<import('@openprim/commerce-fulfillment').FulfillmentDbSchema>,
      resolveBlobKey: async () => '',
    })
    const deps = buildCheckoutDeps(db, { fulfillment })
    await expect(settleCheckout(deps, charging.id, 'pi_late')).rejects.toSatisfy(isFulfillmentIncompleteError)
    await setOrderStatus(db, charging.id, status, 'pi_late')
    if (amount !== null) {
      await db.insert(refundIntent).values({
        orderId: charging.id, seq: 1, amount, status: status === 'paid' ? 'pending' : 'executed', refundKey: `refund:${charging.id}`,
        lines: { [charging.lines[0]!.id]: { qty: 1, amount: amount.toString() } },
      })
    }

    fulfillment.setResolveBlobKey(async (line) => `blob:${line.id}`)
    const late = settleCheckout(deps, charging.id, 'pi_late')
    if (done) expect((await late).status).toBe(status)
    else await expect(late).rejects.toSatisfy(isFulfillmentIncompleteError)
    expect(await countGrantsForOrder(db, charging.id)).toBe(0)
    if (status === 'paid') {
      // The provider refused the refund, so the goods are owed after all.
      await db.update(refundIntent).set({ status: 'failed' })
      await settleCheckout(deps, charging.id, 'pi_late')
      expect(await countGrantsForOrder(db, charging.id)).toBe(1)
    }
    if (status === 'partially_refunded') {
      // Somebody decided that the buyer still gets it. After that the settlement is complete.
      await fulfillmentModule.fulfillOrder(deps.fulfillment, { ...charging, status })
      expect((await settleCheckout(deps, charging.id, 'pi_late')).status).toBe(status)
      expect(await countGrantsForOrder(db, charging.id)).toBe(1)
    }
  })

  it('fulfillOrder refuses an order that was refunded after it was read', async () => {
    const charging = await createChargingOrder()
    const deps = buildCheckoutDeps(db)
    const paid = { ...charging, status: 'paid' as const }
    await setOrderStatus(db, charging.id, 'refunded', 'pi_race')

    const result = await fulfillmentModule.fulfillOrder(deps.fulfillment, paid)
    expect(result.overall).toBe('unfulfillable')
    expect(await countGrantsForOrder(db, charging.id)).toBe(0)
  })

  it('settle-conflicting-charge — different providerRef throws conflict', async () => {
    const charging = await createChargingOrder()
    const deps = buildCheckoutDeps(db)

    await settleCheckout(deps, charging.id, 'pi_first')
    await expect(settleCheckout(deps, charging.id, 'pi_second')).rejects.toSatisfy(
      isOrderChargeConflictError,
    )
  })

  it('settle-empty-providerref-on-paid — skips CAS conflict and re-drives fulfill', async () => {
    const charging = await createChargingOrder()
    const deps = buildCheckoutDeps(db)
    const providerRef = 'pi_real_ref'

    await settleCheckout(deps, charging.id, providerRef)
    await settleCheckout(deps, charging.id, '')

    const [row] = await db.select().from(order).where(eq(order.id, charging.id))
    expect(row?.status).toBe('paid')
    expect(row?.chargeRef).toBe(providerRef)
    expect(await countGrantsForOrder(db, charging.id)).toBe(1)
  })

  it('settle-empty-providerref-on-charging — leaves order charging until real ref', async () => {
    const charging = await createChargingOrder()
    const deps = buildCheckoutDeps(db)

    const unchanged = await settleCheckout(deps, charging.id, '')
    expect(unchanged.status).toBe('charging')

    await settleCheckout(deps, charging.id, 'pi_real_late')
    const [row] = await db.select().from(order).where(eq(order.id, charging.id))
    expect(row?.status).toBe('paid')
    expect(row?.chargeRef).toBe('pi_real_late')
  })

  it('dispatch-maps-settlement — settlement event settles order', async () => {
    const charging = await createChargingOrder()
    const deps = buildCheckoutDeps(db)
    const dispatch = createSettlementDispatch(deps)

    await dispatch({
      eventId: 'evt_1',
      kind: 'settlement',
      chargeKey: buildChargeKey(charging.id),
      providerRef: 'pi_dispatch',
      amount: 1000n,
      currency: 'USD',
    })

    const [row] = await db.select().from(order).where(eq(order.id, charging.id))
    expect(row?.status).toBe('paid')
  })

  it.each([
    ['another currency', { currency: 'EUR' }],
    ['a smaller amount', { amount: 999n }],
  ])('dispatch-compares-payment — %s leaves the order unpaid, the right payment settles it', async (_name, other) => {
    const charging = await createChargingOrder()
    const dispatch = createSettlementDispatch(buildCheckoutDeps(db))
    const fits = {
      eventId: 'evt_fits', kind: 'settlement' as const, chargeKey: buildChargeKey(charging.id),
      providerRef: `pi_fits_${charging.id}`, amount: 1000n, currency: 'usd',
    }

    await expect(dispatch({ ...fits, currency: 'USD', ...other, providerRef: `pi_other_${charging.id}` })).rejects.toSatisfy(isOrderNotChargeableError)
    const [unpaid] = await db.select().from(order).where(eq(order.id, charging.id))
    expect(unpaid?.status).toBe('charging')

    await dispatch(fits)
    const [paid] = await db.select().from(order).where(eq(order.id, charging.id))
    expect(paid?.status).toBe('paid')
  })

  it('dispatch-after-refund — the same settlement again leaves a refunded order refunded', async () => {
    const charging = await createChargingOrder()
    const deps = buildCheckoutDeps(db)
    const onSettle = vi.fn(async () => undefined)
    deps.onSettle = onSettle
    const dispatch = createSettlementDispatch(deps)
    const event = {
      eventId: 'evt_first', kind: 'settlement' as const, chargeKey: buildChargeKey(charging.id),
      providerRef: `pi_refunded_${charging.id}`, amount: 1000n, currency: 'USD',
    }

    await dispatch(event)
    await setOrderStatus(db, charging.id, 'refunded', event.providerRef)
    await dispatch({ ...event, eventId: 'evt_again' })

    const [row] = await db.select().from(order).where(eq(order.id, charging.id))
    expect(row?.status).toBe('refunded')
    expect(onSettle).toHaveBeenCalledTimes(1)
    expect(await countGrantsForOrder(db, charging.id)).toBe(1)
  })

  it('dispatch-maps-settlement — refund event is a no-op', async () => {
    const charging = await createChargingOrder()
    const deps = buildCheckoutDeps(db)
    const dispatch = createSettlementDispatch(deps)

    await dispatch({
      eventId: 'evt_refund',
      kind: 'refund',
      refundKey: 'ref_1',
      chargeKey: buildChargeKey(charging.id),
      providerChargeId: 'pi_charge',
      providerRef: 'pi_refund',
      amount: 100n,
      currency: 'USD',
    })

    const [row] = await db.select().from(order).where(eq(order.id, charging.id))
    expect(row?.status).toBe('charging')
  })

  describe('a payment that failed', () => {
    const failed = (orderId: string, onItsWay = true) => ({
      eventId: `evt_${crypto.randomUUID()}`, kind: 'payment_failed' as const, chargeKey: buildChargeKey(orderId),
      providerRef: `pi_${orderId}`, onItsWay, reason: 'insufficient_funds', raw: null,
    })
    const read = async (orderId: string) => (await db.select().from(order).where(eq(order.id, orderId)))[0]
    async function open(onFail: NonNullable<CheckoutDeps['onFail']> = async () => {}) {
      const { id } = await createChargingOrder()
      const deps = { ...buildCheckoutDeps(db), onFail: vi.fn(onFail) }
      return { id, onFail: deps.onFail, dispatch: createSettlementDispatch(deps) }
    }

    it('ends the order once when it was on its way, and lets the host give back what it held', async () => {
      const { id, onFail, dispatch } = await open()
      await Promise.all([dispatch(failed(id)), dispatch(failed(id))])
      await dispatch(failed(id))
      expect(await read(id)).toMatchObject({ status: 'failed', failureReason: 'insufficient_funds' })
      expect(onFail).toHaveBeenCalledTimes(1)
      expect(onFail.mock.calls[0]![1]).toMatchObject({ id, status: 'failed', lines: [{ variantId: VARIANT_DIGITAL, qty: 1 }] })
    })

    it('leaves the order open when the host could not give it back, so that the next delivery does both', async () => {
      let tries = 0
      const { id, dispatch } = await open(async () => { if (++tries === 1) throw new Error('stock is locked') })
      await expect(dispatch(failed(id))).rejects.toThrow('stock is locked')
      expect((await read(id))?.status).toBe('charging')
      await dispatch(failed(id))
      expect((await read(id))?.status).toBe('failed')
    })

    it('changes nothing while the buyer can try again, and the next try pays the order', async () => {
      const { id, onFail, dispatch } = await open()
      await dispatch(failed(id, false))
      expect((await read(id))?.status).toBe('charging')
      await dispatch({ eventId: 'evt_paid', kind: 'settlement', chargeKey: buildChargeKey(id), providerRef: `pi_${id}`, amount: 1000n, currency: 'USD' })
      expect((await read(id))?.status).toBe('paid')
      expect(onFail).not.toHaveBeenCalled()
    })

    it.each(['paid', 'refunded', 'cancelled'])('changes nothing about an order that is %s', async (status) => {
      const { id, onFail, dispatch } = await open()
      await setOrderStatus(db, id, status)
      await dispatch(failed(id))
      expect((await read(id))?.status).toBe(status)
      expect(onFail).not.toHaveBeenCalled()
    })

    it('leaves an order of a purchase to recordPurchaseOutcome', async () => {
      const { id, onFail, dispatch } = await open()
      await db.update(order).set({ financeManaged: true }).where(eq(order.id, id))
      await dispatch(failed(id))
      expect((await read(id))?.status).toBe('charging')
      expect(onFail).not.toHaveBeenCalled()
    })

    it.each(['subscription-1', 'charge:not-an-order', buildChargeKey(crypto.randomUUID())])('is left alone when its charge key %s belongs to no order', async (chargeKey) => {
      const { id, onFail, dispatch } = await open()
      await expect(dispatch({ ...failed(id), chargeKey })).resolves.toBeUndefined()
      expect(onFail).not.toHaveBeenCalled()
    })
  })
})
