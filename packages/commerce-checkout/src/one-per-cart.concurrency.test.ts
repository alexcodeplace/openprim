// Two tabs, two devices and late money, on PostgreSQL and against a provider that keeps its payments.
import { and, eq } from 'drizzle-orm'
import type pg from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { ChargeRequest, ChargeResult, PaymentProvider } from '@openprim/billing'
import { order } from '@openprim/commerce-orders'
import type { TransactionalDatabase } from '@openprim/db'
import { buildChargeKey, parseOrderId } from './charge-key.js'
import { isOrderNotChargeableError, isPaymentUnclearError } from './errors.js'
import { startPg } from './pg-harness.js'
import { checkoutCart, type CheckoutDbSchema } from './schema.js'
import { startCheckout } from './start.js'
import { baseCheckoutInput, buildCheckoutDeps, OTHER_USER_ID, seedDigitalVariant, VARIANT_DIGITAL } from './test-fixtures.js'
import type { CheckoutDeps, CheckoutInput, OpenPayment } from './types.js'
import { createSettlementDispatch } from './webhook/index.js'

type Payment = { chargeKey: string; status: 'requires_client_action' | 'pending' | 'settled' | 'cancelled'; asked: OpenPayment[] }

describe('one order per cart', () => {
  let db: TransactionalDatabase<CheckoutDbSchema>
  let pool: pg.Pool
  let stop: (() => Promise<void>) | undefined
  let shops = 0

  beforeAll(async () => {
    const started = await startPg()
    ;({ db, pool, stop } = started)
    await seedDigitalVariant(db, { variantId: VARIANT_DIGITAL, amount: 1000n })
  }, 120_000)
  afterAll(async () => { await stop?.() }, 30_000)

  function open(over: Partial<CheckoutDeps> = {}) {
    const shop = (shops += 1)
    const payments = new Map<string, Payment>()
    const server = {
      /** Runs while the provider works on a call. */
      during: async (_call: 'charge' | 'read' | 'cancel', _payment: Payment): Promise<void> => {},
      down: false,
    }
    const get = ({ providerRef, ...rest }: OpenPayment) => {
      if (server.down) throw new TypeError('fetch failed')
      const payment = payments.get(providerRef)
      if (payment?.chargeKey !== rest.chargeKey) throw new Error(`no payment ${providerRef}`)
      payment.asked.push({ providerRef, ...rest })
      return payment
    }
    const provider = {
      provider: 'stripe', emitsInvoiceOnCharge: false,
      async charge({ chargeKey, amount, currency }: ChargeRequest): Promise<ChargeResult> {
        const providerRef = `pi_${shop}_${payments.size + 1}`
        const payment: Payment = { chargeKey, status: 'requires_client_action', asked: [] }
        payments.set(providerRef, payment)
        await server.during('charge', payment)
        if (payment.status === 'settled') return { kind: 'settled', chargeKey, providerRef, amount, currency }
        return { kind: 'requires_client_action', chargeKey, providerRef, clientSecret: `${providerRef}_secret` }
      },
    } as unknown as PaymentProvider
    const onFail = vi.fn(async () => {})
    const deps: CheckoutDeps = {
      ...buildCheckoutDeps(db), provider, onFail,
      onePerCart: {
        async readCharge(ref) {
          const payment = get(ref)
          await server.during('read', payment)
          return { kind: payment.status }
        },
        async cancelCharge(ref) {
          const payment = get(ref)
          await server.during('cancel', payment)
          if (payment.status === 'requires_client_action') payment.status = 'cancelled'
          return { kind: payment.status }
        },
      },
      ...over,
    }
    const cartId = `cart-${crypto.randomUUID()}`
    /** A new click on "pay" for the same cart, as from another tab. */
    const click = (change: Partial<CheckoutInput> = {}): CheckoutInput => {
      const input = baseCheckoutInput()
      return { ...input, cart: { ...input.cart, id: cartId }, ...change }
    }
    return {
      server, payments, deps, onFail, click, start: (input = click()) => startCheckout(deps, input),
      ofOrder: (orderId: string) => [...payments.values()].filter(({ chargeKey }) => parseOrderId(chargeKey) === orderId),
      payable: () => [...payments.values()].filter(({ status }) => status === 'requires_client_action'),
      cart: async () => (await db.select().from(checkoutCart).where(and(eq(checkoutCart.cartId, cartId))))[0],
    }
  }
  const statusOf = async (orderId: string) => (await db.select().from(order).where(eq(order.id, orderId)))[0]?.status
  /** As if the buyer had paid this order two minutes ago. */
  const paidEarlier = async (orderId: string) => {
    await pool.query(`UPDATE "order" SET paid_at = paid_at - interval '2 minutes' WHERE id = $1`, [orderId])
    await pool.query(`UPDATE checkout_cart SET created_at = created_at - interval '2 minutes' WHERE order_id = $1`, [orderId])
  }
  /** The ID that a line gets when it is added at this time. */
  const lineAdded = (time: number) => {
    const hex = time.toString(16).padStart(12, '0')
    return `${hex.slice(0, 8)}-${hex.slice(8)}-7000-8000-000000000000`
  }
  const orders = async () => Number((await pool.query('SELECT count(*) FROM "order"')).rows[0].count)

  it('cancels the open payment of the first order before the second one starts', async () => {
    const { start, ofOrder, payable, onFail } = open()
    const first = await start()
    const second = await start()
    expect(second.orderId).not.toBe(first.orderId)
    expect(second.clientSecret).toBeTruthy()
    expect([await statusOf(first.orderId), await statusOf(second.orderId)]).toEqual(['failed', 'charging'])
    expect(ofOrder(first.orderId)).toMatchObject([{ status: 'cancelled' }])
    expect(ofOrder(first.orderId)[0]!.asked[0]).toEqual({ chargeKey: buildChargeKey(first.orderId), providerRef: expect.any(String), amount: 1190n, currency: 'USD' })
    expect(payable()).toHaveLength(1)
    expect(onFail).toHaveBeenCalledTimes(1)
  })

  it.each(['settled', 'pending'] as const)('gives the first order when its payment is %s', async (status) => {
    const { start, ofOrder, payments } = open()
    const first = await start()
    ofOrder(first.orderId)[0]!.status = status
    const before = await orders()
    expect(await start()).toEqual({ orderId: first.orderId })
    expect([await orders(), payments.size, await statusOf(first.orderId)]).toEqual([before, 1, 'charging'])
  })

  it('gives the first order when the buyer pays while it is being cancelled', async () => {
    const { start, server } = open()
    const first = await start()
    server.during = async (call, payment) => { if (call === 'cancel') payment.status = 'settled' }
    expect(await start()).toEqual({ orderId: first.orderId })
  })

  it('starts nothing while the provider does not answer, and the same request works afterwards', async () => {
    const { start, server, click, payable } = open()
    const first = await start()
    const again = click()
    server.down = true
    const before = await orders()
    const error: unknown = await start(again).catch((reason: unknown) => reason)
    expect(isPaymentUnclearError(error)).toBe(true)
    expect(error).toMatchObject({ orderId: first.orderId, publicError: { code: 'PAYMENT_UNCLEAR', status: 503 } })
    expect([await orders(), await statusOf(first.orderId)]).toEqual([before, 'charging'])
    server.down = false
    expect((await start(again)).clientSecret).toBeTruthy()
    expect(payable()).toHaveLength(1)
  })

  it('gives a repeated request its own order without asking', async () => {
    const { start, click, payments } = open()
    const input = click()
    const first = await start(input)
    expect(await start(input)).toEqual(first)
    expect([...payments.values()]).toMatchObject([{ asked: [] }])
  })

  it.each([['for a new cart', false], ['for a cart with an open order', true]])('lets one of several tabs at the same moment through, %s', async (_name, withOpenOrder) => {
    const { start, payable, cart, server } = open()
    server.during = () => new Promise((resolve) => setTimeout(resolve, 20))
    if (withOpenOrder) await start()
    const tabs = await Promise.allSettled([start(), start(), start(), start()])
    const through = tabs.flatMap((tab) => tab.status === 'fulfilled' ? [tab.value] : [])
    expect(through.length).toBeGreaterThan(0)
    for (const tab of tabs) if (tab.status === 'rejected') expect(isPaymentUnclearError(tab.reason) || isOrderNotChargeableError(tab.reason)).toBe(true)
    const [last] = payable()
    expect(payable()).toHaveLength(1)
    expect(parseOrderId(last!.chargeKey)).toBe((await cart())!.orderId)
    // The one that can be paid was handed to a buyer, and it is paid once.
    const paying = through.find(({ orderId }) => orderId === parseOrderId(last!.chargeKey))
    expect(paying?.clientSecret).toBeTruthy()
    last!.status = 'settled'
    expect(await start()).toEqual({ orderId: paying!.orderId })
  })

  it('takes over from a call that was cut off, and that call hands out no payment later', async () => {
    const { start, server, payable, ofOrder } = open()
    let answer = () => {}
    let asked = () => {}
    const charging = new Promise<void>((resolve) => { asked = resolve })
    server.during = async (call) => { if (call === 'charge') { asked(); await new Promise<void>((resolve) => { answer = resolve }) } }
    const slow = start().catch((reason: unknown) => reason)
    await charging
    // Too early to say that it was cut off.
    await expect(start()).rejects.toSatisfy(isPaymentUnclearError)
    server.during = async () => {}
    await pool.query(`UPDATE checkout_cart SET created_at = created_at - interval '2 minutes'`)
    const second = await start()
    answer()
    expect(await slow).toSatisfy(isOrderNotChargeableError)
    expect(payable()).toEqual(ofOrder(second.orderId))
    expect([...second.clientSecret!].length).toBeGreaterThan(0)
  })

  it('gives the order whose money came at once, also when its call was cut off before it was paid', async () => {
    const { start, server, payments } = open({ onSettle: async () => { throw new Error('cut off') } })
    server.during = async (call, payment) => { if (call === 'charge') payment.status = 'settled' }
    await expect(start()).rejects.toThrow('cut off')
    await pool.query(`UPDATE checkout_cart SET created_at = created_at - interval '2 minutes'`)
    expect(await start()).toEqual({ orderId: parseOrderId([...payments.values()][0]!.chargeKey) })
    expect(payments.size).toBe(1)
  })

  describe('a payment that comes at once, as with a saved card', () => {
    function openAtOnce() {
      const shop = open()
      shop.server.during = async (call, payment) => { if (call === 'charge') payment.status = 'settled' }
      const withLine = (change: Partial<CheckoutInput['cart']['lines'][number]>) => {
        const input = shop.click()
        return { ...input, cart: { ...input.cart, lines: [{ ...input.cart.lines[0]!, ...change }] } }
      }
      return { ...shop, withLine }
    }

    it.each([
      ['an ID of any kind', 'line-1'], ['the ID of a line that was there before the payment', lineAdded(1_700_000_000_000)],
      ['an ID from a server whose clock is ahead', lineAdded(Date.now() + 60 * 60_000)],
    ])(
      'is taken once when the other tab loaded the cart before and asks after it, with %s', async (_name, lineId) => {
        const { start, withLine, payments } = openAtOnce()
        const [one, two] = [withLine({ lineId }), withLine({ lineId })]
        const first = await start(one)
        expect(await statusOf(first.orderId)).toBe('paid')
        expect(await start(two)).toEqual({ orderId: first.orderId })
        // Also when that tab asks again, and later than a minute after the payment.
        await paidEarlier(first.orderId)
        expect(await start(two)).toEqual({ orderId: first.orderId })
        expect(payments.size).toBe(1)
      })

    it('is taken once also when the server that saved it has a clock that is behind', async () => {
      const { start, payments } = openAtOnce()
      const first = await start()
      await pool.query(`UPDATE "order" SET paid_at = paid_at - interval '2 minutes' WHERE id = $1`, [first.orderId])
      expect(await start()).toEqual({ orderId: first.orderId })
      expect(payments.size).toBe(1)
    })

    it('does not stop a later purchase with the same cart, nor one of other goods', async () => {
      const { start, withLine, payments } = openAtOnce()
      const first = await start()
      const other = await start(withLine({ qty: 2 }))
      await paidEarlier(other.orderId)
      const later = await start(withLine({ qty: 2 }))
      expect(new Set([first, other, later].map(({ orderId }) => orderId)).size).toBe(3)
      expect(payments.size).toBe(3)
    })

    it('gives the paid order to a request that had to wait for it, however late it comes again, and also with an empty cart', async () => {
      const { start, click, server, payments } = open()
      let answer = () => {}
      let asked = () => {}
      const charging = new Promise<void>((resolve) => { asked = resolve })
      server.during = async (call, payment) => {
        if (call !== 'charge') return
        asked()
        await new Promise<void>((resolve) => { answer = resolve })
        payment.status = 'settled'
      }
      const running = start()
      await charging
      const [one, two, three] = [click(), click(), click()]
      // The buyer changes the cart while they wait, and the page sends it with the same key.
      const changed = { ...three, cart: { ...three.cart, lines: [{ ...three.cart.lines[0]!, qty: 2 }] } }
      for (const input of [one, two, three, changed]) await expect(start(input)).rejects.toSatisfy(isPaymentUnclearError)
      const emptied = { ...two, cart: { ...two.cart, lines: [], subtotal: 0n } }
      await expect(start(emptied)).rejects.toMatchObject({ reason: 'EMPTY_CART' })
      answer()
      const { orderId } = await running
      await paidEarlier(orderId)

      expect(await start(one)).toEqual({ orderId })
      expect(await start(changed)).toEqual({ orderId })
      expect(await start(emptied)).toEqual({ orderId })
      await expect(start({ ...emptied, buyerRef: { userId: OTHER_USER_ID } })).rejects.toMatchObject({ reason: 'EMPTY_CART' })
      expect(payments.size).toBe(1)
      server.during = async () => {}
      expect((await start()).orderId).not.toBe(orderId)
    })

    it('is not started twice when the clock of this server is ahead of the database', async () => {
      const { start, server, payments } = open()
      let answer = () => {}
      let asked = () => {}
      const charging = new Promise<void>((resolve) => { asked = resolve })
      server.during = async () => { asked(); await new Promise<void>((resolve) => { answer = resolve }) }
      const running = start()
      await charging
      const ahead = Date.now() + 5 * 60_000
      const clock = vi.spyOn(Date, 'now').mockReturnValue(ahead)
      try {
        await expect(start()).rejects.toSatisfy(isPaymentUnclearError)
      } finally {
        clock.mockRestore()
      }
      answer()
      expect((await running).clientSecret).toBeTruthy()
      expect(payments.size).toBe(1)
    })
  })

  it('leaves the carts of other buyers alone, and an order that is paid does not hold up the next one', async () => {
    const { start, click, deps, ofOrder } = open()
    const first = await start()
    await start(click({ buyerRef: { userId: OTHER_USER_ID } }))
    expect(await statusOf(first.orderId)).toBe('charging')
    await createSettlementDispatch(deps)({ eventId: 'evt_1', kind: 'settlement', chargeKey: buildChargeKey(first.orderId), providerRef: 'pi_paid', amount: 1190n, currency: 'USD' })
    await paidEarlier(first.orderId)
    const next = await start()
    expect(next.orderId).not.toBe(first.orderId)
    expect(await statusOf(first.orderId)).toBe('paid')
    expect(ofOrder(first.orderId)[0]!.asked).toEqual([])
  })

  it('changes nothing for a shop that does not use it', async () => {
    const { deps, click, payable } = open()
    const { onePerCart: _off, ...plain } = deps
    await startCheckout(plain, click())
    await startCheckout(plain, click())
    expect(payable()).toHaveLength(2)
  })

  describe('money that comes for the cancelled payment all the same', () => {
    const late = (orderId: string) => ({ eventId: 'evt_late', kind: 'settlement' as const, chargeKey: buildChargeKey(orderId), providerRef: 'pi_late', amount: 1000n, currency: 'USD' })

    it('goes to onLatePayment, and the order stays failed', async () => {
      const onLatePayment = vi.fn(async () => {})
      const { start, deps } = open({ onLatePayment })
      const first = await start()
      await start()
      await createSettlementDispatch(deps)(late(first.orderId))
      expect(onLatePayment.mock.calls).toEqual([[{ order: expect.objectContaining({ id: first.orderId, status: 'failed' }), providerRef: 'pi_late', amount: 1000n, currency: 'USD' }]])
      expect(await statusOf(first.orderId)).toBe('failed')
    })

    it('comes again when onLatePayment fails', async () => {
      const { start, deps } = open({ onLatePayment: async () => { throw new Error('refund failed') } })
      const first = await start()
      await start()
      await expect(createSettlementDispatch(deps)(late(first.orderId))).rejects.toThrow('refund failed')
    })

    it('goes to onProblem without onLatePayment, and comes again when that fails', async () => {
      const onProblem = vi.fn(async () => {}).mockRejectedValueOnce(new Error('no mail'))
      const { start, deps } = open({ onProblem })
      const first = await start()
      await start()
      const event = late(first.orderId)
      await expect(createSettlementDispatch(deps)(event)).rejects.toThrow('no mail')
      await createSettlementDispatch(deps)(event)
      expect(onProblem).toHaveBeenLastCalledWith({
        kind: 'late_payment', chargeKey: event.chargeKey, providerRef: 'pi_late', amount: 1000n, currency: 'USD', message: expect.stringContaining(first.orderId),
      })
      expect(await statusOf(first.orderId)).toBe('failed')
    })

    it('is written to the log without both, and is no error', async () => {
      const said = vi.spyOn(console, 'error').mockImplementation(() => {})
      const { start, deps } = open()
      const first = await start()
      await start()
      await createSettlementDispatch(deps)(late(first.orderId))
      expect(said.mock.calls.flat().join()).toMatch(new RegExp(`pi_late.*${first.orderId}.*Send it back`))
      said.mockRestore()
    })
  })

  it.each([['ch_1', 'ch_2'], ['ORDER1', 'CAPTURE1']])('refuses %s and then %s for one order, because it can be one payment', async (one, two) => {
    const onProblem = vi.fn(async () => {})
    const { start, deps } = open({ onProblem })
    const { orderId } = await start()
    const dispatch = createSettlementDispatch(deps)
    const event = { eventId: 'evt_1', kind: 'settlement' as const, chargeKey: buildChargeKey(orderId), providerRef: one, amount: 1190n, currency: 'USD' }
    await dispatch(event)
    await expect(dispatch({ ...event, providerRef: two })).rejects.toMatchObject({ code: 'ORDER_CHARGE_CONFLICT' })
    expect(onProblem).not.toHaveBeenCalled()
  })

  it('does not call a payment late that paid an order which was cancelled since', async () => {
    const onProblem = vi.fn(async () => {})
    const onLatePayment = vi.fn(async () => {})
    const { start, deps } = open({ onProblem, onLatePayment })
    const { orderId } = await start()
    const event = { eventId: 'evt_1', kind: 'settlement' as const, chargeKey: buildChargeKey(orderId), providerRef: 'pi_paid', amount: 1190n, currency: 'USD' }
    await createSettlementDispatch(deps)(event)
    await db.update(order).set({ status: 'cancelled' }).where(eq(order.id, orderId))
    await createSettlementDispatch(deps)(event)
    expect([onProblem.mock.calls, onLatePayment.mock.calls, await statusOf(orderId)]).toEqual([[], [], 'cancelled'])
  })

  it('reports a second payment for an order that is paid, and the order stays as it is', async () => {
    const onProblem = vi.fn(async () => {})
    const { start, deps } = open({ onProblem })
    const { orderId } = await start()
    const paid = { eventId: 'evt_1', kind: 'settlement' as const, chargeKey: buildChargeKey(orderId), providerRef: 'pi_first', amount: 1190n, currency: 'USD' }
    const dispatch = createSettlementDispatch(deps)
    await dispatch(paid)
    await dispatch(paid)
    expect(onProblem).not.toHaveBeenCalled()
    await dispatch({ ...paid, eventId: 'evt_2', providerRef: 'pi_second' })
    expect(onProblem.mock.calls).toEqual([[{
      kind: 'second_payment', chargeKey: paid.chargeKey, providerRef: 'pi_second', paidBy: 'pi_first', amount: 1190n, currency: 'USD', message: expect.stringContaining(orderId),
    }]])
    // It can be the same payment under its other ID, so nobody is told to send it back.
    await expect(dispatch({ ...paid, eventId: 'evt_3', providerRef: 'ch_first' })).rejects.toMatchObject({ code: 'ORDER_CHARGE_CONFLICT' })
    expect(onProblem).toHaveBeenCalledTimes(1)
    expect(await statusOf(orderId)).toBe('paid')
  })
})
