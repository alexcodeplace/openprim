// Promo codes and shipping, on PostgreSQL: what the cart page says, what the order costs, and who gets a code that works once.
import { eq } from 'drizzle-orm'
import type pg from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { order, vendorSplit } from '@openprim/commerce-orders'
import { createPromotion, promo, type PromotionDefinition } from '@openprim/commerce-promotions'
import { ledgerEntries } from '@openprim/ledger'
import { isCheckoutValidationError, isOrderNotChargeableError, isPaymentUnclearError } from './errors.js'
import { failCheckout } from './fail.js'
import { pushSchema } from './migrate.js'
import { startPg } from './pg-harness.js'
import { quoteCheckout } from './quote.js'
import { checkoutRequest } from './schema.js'
import { settleCheckout } from './settle.js'
import { startCheckout } from './start.js'
import { buildCheckoutDeps, countGrantsForOrder, seedDigitalVariant } from './test-fixtures.js'
import { createFakePaymentProvider } from './testing/index.js'
import type { CheckoutDeps, CheckoutInput } from './types.js'

const VENDOR = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
type Item = { variantId: string; amount: bigint; priceMode: 'inclusive' | 'exclusive'; qty?: number }

describe('promo codes and shipping in the checkout', () => {
  let db: Awaited<ReturnType<typeof startPg>>['db']
  let pool: pg.Pool
  let stop: (() => Promise<void>) | undefined

  beforeAll(async () => { ({ db, pool, stop } = await startPg()) }, 120_000)
  afterAll(async () => { await stop?.() }, 30_000)

  async function sell(amount: bigint, priceMode: Item['priceMode'] = 'exclusive', vendorId: string | null = null): Promise<Item> {
    const variantId = crypto.randomUUID()
    await seedDigitalVariant(db, { variantId, amount, priceMode, vendorId })
    return { variantId, amount, priceMode }
  }
  async function makeCode(over: Partial<PromotionDefinition> = {}): Promise<string> {
    const code = `C${crypto.randomUUID().slice(0, 8).toUpperCase()}`
    const definition: PromotionDefinition = { code, kind: 'percentage', percent: 10, scope: { kind: 'all' }, eligibility: {}, active: true, ...over }
    await db.transaction((tx) => createPromotion(tx, { vendorId: null }, { operationId: code, definition }))
    return code
  }
  const uses = async (code: string) => (await db.select().from(promo).where(eq(promo.code, code)))[0]!.uses
  const orderOf = async (orderId: string) => (await db.select().from(order).where(eq(order.id, orderId)))[0]!

  /** A shop, and one buyer with one cart. */
  function open(items: Item[], over: Partial<CheckoutDeps> = {}) {
    const provider = createFakePaymentProvider()
    const onSettle = vi.fn(async () => {}), onFail = vi.fn(async () => {})
    const deps: CheckoutDeps = {
      ...buildCheckoutDeps(db, { provider }), onSettle, onFail,
      onePerCart: { readCharge: async () => ({ kind: 'requires_client_action' }), cancelCharge: async () => ({ kind: 'cancelled' }) },
      ...over,
    }
    const buyerRef = { userId: crypto.randomUUID() }
    const lines = items.map(({ variantId, amount, priceMode, qty = 1 }) => (
      { lineId: variantId, variantId, qty, price: { amount, currency: 'USD', priceMode }, vendorId: null }))
    const cart = { id: crypto.randomUUID(), currency: 'USD', lines, subtotal: lines.reduce((sum, { price, qty }) => sum + price.amount * BigInt(qty), 0n) }
    /** A new click on "pay", as from another tab. */
    const click = (change: Partial<CheckoutInput> = {}): CheckoutInput => ({ cart, buyerRef, currency: 'USD', buyerCountry: 'DE', idempotencyKey: crypto.randomUUID(), ...change })
    return {
      deps, provider, onSettle, onFail, buyerRef, click,
      start: (change?: Partial<CheckoutInput>) => startCheckout(deps, click(change)),
      quote: ({ idempotencyKey: _none, ...input }: CheckoutInput = click()) => quoteCheckout(deps, input),
      orders: () => db.select().from(order).where(eq(order.buyerUserId, buyerRef.userId)),
    }
  }

  /** Lets both calls come as far as their promo code before one of them gets it, as two clicks at the same moment can. */
  async function together<T>(codes: string | string[], calls: Array<() => Promise<T>>): Promise<PromiseSettledResult<T>[]> {
    const holder = await pool.connect()
    try {
      await holder.query('BEGIN')
      await holder.query('SELECT 1 FROM promo WHERE code = ANY($1) FOR UPDATE', [[codes].flat()])
      const running = Promise.allSettled(calls.map((call) => call()))
      try {
        await vi.waitFor(async () => {
          const { rows } = await pool.query('SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE cardinality(pg_blocking_pids(pid)) > 0')
          expect(rows[0].waiting).toBe(calls.length)
          // Nobody goes on before the COMMIT below, so on a slow computer this only takes longer.
        }, { timeout: 60_000, interval: 10 })
      } finally {
        await holder.query('COMMIT')
      }
      return await running
    } finally {
      holder.release()
    }
  }

  it.each([
    ['exclusive', { discount: 1000n, tax: 1043n, total: 6530n }, { subtotal: 5997n, shipping: 490n, shippingTaxMinor: 93n, tax: 1043n, discount: 1000n, total: 6530n }],
    ['inclusive', { discount: 1000n, tax: 876n, total: 5487n }, { subtotal: 5040n, shipping: 412n, shippingTaxMinor: 78n, tax: 876n, discount: 841n, total: 5487n }],
  ] as const)('shows on the cart page what the order costs, with prices that are %s', async (priceMode, shown, saved) => {
    const code = await makeCode({ kind: 'fixed', percent: undefined, valueAmount: 1000n, currency: 'USD' })
    const shop = open([{ ...await sell(1999n, priceMode), qty: 3 }], { shipping: (_tx, { delivery }) => delivery.service === 'post' ? 490n : null })
    const input = shop.click({ promoCode: ` ${code.toLowerCase()} `, delivery: { service: 'post' } })
    const quote = await shop.quote(input)
    expect(quote).toEqual({ currency: 'USD', priceMode, subtotal: 5997n, shipping: 490n, promo: { ok: true }, ...shown })
    expect(quote.subtotal - quote.discount + quote.shipping! + (priceMode === 'exclusive' ? quote.tax : 0n)).toBe(quote.total)
    expect([await shop.orders(), await uses(code)]).toEqual([[], 0])

    const { orderId } = await startCheckout(shop.deps, { ...input, total: quote.total })
    expect(await orderOf(orderId)).toMatchObject(saved)
    expect(await uses(code)).toBe(1)
    // The same click again gets the same order, and uses nothing up.
    expect((await startCheckout(shop.deps, input)).orderId).toBe(orderId)
    expect(await uses(code)).toBe(1)
  })

  it('gives `shipping` what it needs, and lets a buyer choose first', async () => {
    const item = await sell(1000n)
    const shipping = vi.fn<NonNullable<CheckoutDeps['shipping']>>(async (_tx, { delivery, subtotal, discount }) => !delivery.service ? null : subtotal - discount >= 5000n ? 0n : 490n)
    const shop = open([{ ...item, qty: 5 }], { shipping })
    expect(await shop.quote()).toMatchObject({ shipping: null, total: 5950n, promo: null })
    await expect(shop.start()).rejects.toMatchObject({ reason: 'DELIVERY_REQUIRED', field: 'delivery', httpStatus: 422 })
    expect(await shop.quote(shop.click({ delivery: { service: 'post' } }))).toMatchObject({ shipping: 0n })
    expect(await shop.quote(shop.click({ delivery: { service: 'post' }, promoCode: await makeCode() }))).toMatchObject({ discount: 500n, shipping: 490n })
    expect(shipping.mock.lastCall![1]).toEqual({
      lines: [{ variantId: item.variantId, qty: 5, price: { amount: 1000n, currency: 'USD', priceMode: 'exclusive' }, vendorId: null, kind: 'digital' }],
      subtotal: 5000n, discount: 500n, currency: 'USD', buyerRef: shop.buyerRef, buyerCountry: 'DE', delivery: { service: 'post' },
    })
    expect(await shop.orders()).toEqual([])
  })

  it('ships nothing for free by mistake', async () => {
    const item = await sell(1000n)
    await expect(open([item]).start({ delivery: { service: 'express' } })).rejects.toMatchObject({ code: 'CHECKOUT_SETUP' })
    for (const cost of [-1n, 490, undefined]) {
      await expect(open([item], { shipping: () => cost as bigint }).start()).rejects.toMatchObject({ code: 'CHECKOUT_SETUP' })
    }
  })

  it('says why a code does not work, and starts nothing', async () => {
    const shop = open([await sell(1000n)])
    const promoCode = await makeCode({ endsAt: new Date(Date.now() - 1000) })
    expect(await shop.quote(shop.click({ promoCode }))).toMatchObject({ discount: 0n, total: 1190n, promo: { ok: false, reason: 'expired' } })
    await expect(shop.start({ promoCode })).rejects.toMatchObject({ reason: 'PROMO_REJECTED', promo: 'expired', field: 'promoCode' })
    await expect(shop.start({ total: 1189n })).rejects.toMatchObject({ reason: 'TOTAL_CHANGED', total: 1190n, httpStatus: 409 })
    expect([await shop.orders(), shop.provider.chargeCallCount]).toEqual([[], 0])
    expect((await shop.start({ promoCode: ' ', total: 1190n })).orderId).toBeTruthy()
  })

  it('takes a code for a first purchase until the buyer has paid for something', async () => {
    const promoCode = await makeCode({ eligibility: { firstPurchaseOnly: true }, perUserCap: 1 })
    const shop = open([await sell(1000n)])
    const { orderId } = await shop.start()
    expect(await shop.quote(shop.click({ promoCode }))).toMatchObject({ promo: { ok: true } })
    await settleCheckout(shop.deps, orderId, `pi_${orderId}`)
    expect(await shop.quote(shop.click({ promoCode }))).toMatchObject({ promo: { ok: false, reason: 'not_first_purchase' } })
  })

  it('gives a code for a first purchase to one of two carts, also when it has no limit for each buyer', async () => {
    const promoCode = await makeCode({ eligibility: { firstPurchaseOnly: true }, perUserCap: 1 })
    await db.update(promo).set({ perUserCap: null }).where(eq(promo.code, promoCode))
    const shop = open([await sell(1000n)])
    const carts = [shop.click({ promoCode }), shop.click({ promoCode, cart: { ...shop.click().cart, id: crypto.randomUUID() } })]
    const tabs = await together(promoCode, carts.map((input) => () => startCheckout(shop.deps, input)))
    expect(tabs.flatMap((tab) => tab.status === 'rejected' ? [tab.reason] : [])).toMatchObject([{ reason: 'PROMO_REJECTED', promo: 'not_first_purchase' }])
    const [kept] = await shop.orders()
    expect([kept!.discount, await uses(promoCode)]).toEqual([100n, 1])

    // The one that stayed open ends without a payment, and the other cart gets the code.
    const other = carts[tabs.findIndex(({ status }) => status === 'rejected')]!
    expect(await shop.quote(other)).toMatchObject({ promo: { ok: false, reason: 'not_first_purchase' } })
    expect(await failCheckout(shop.deps, kept!.id, 'abandoned')).toBe(true)
    expect(await shop.quote(other)).toMatchObject({ discount: 100n, promo: { ok: true } })
  })

  it('gives one of two codes for a first purchase to a buyer with two carts, and the page of a cart knows that', async () => {
    const once = { eligibility: { firstPurchaseOnly: true }, perUserCap: 1 }
    const codes = [await makeCode(once), await makeCode(once)]
    const shop = open([await sell(1000n)])
    const carts = codes.map((promoCode) => shop.click({ promoCode, cart: { ...shop.click().cart, id: crypto.randomUUID() } }))
    const tabs = await together(codes, carts.map((input) => () => startCheckout(shop.deps, input)))
    expect(tabs.flatMap((tab) => tab.status === 'rejected' ? [tab.reason] : [])).toMatchObject([{ reason: 'PROMO_REJECTED', promo: 'not_first_purchase' }])
    const [kept, ...more] = await shop.orders()
    expect([kept!.discount, more, await uses(codes[0]!) + await uses(codes[1]!)]).toEqual([100n, [], 1])

    const lost = tabs.findIndex(({ status }) => status === 'rejected')
    expect(await shop.quote(carts[lost]!)).toMatchObject({ promo: { ok: false, reason: 'not_first_purchase' } })
    // The buyer types the other code in the cart that has the order. A new order ends that one, so the code works.
    const changed = { ...carts[1 - lost]!, promoCode: codes[lost]!, idempotencyKey: crypto.randomUUID() }
    expect(await shop.quote(changed)).toMatchObject({ discount: 100n, promo: { ok: true } })
    const { orderId } = await startCheckout(shop.deps, changed)
    expect([(await orderOf(kept!.id)).status, await uses(codes[lost]!), await uses(codes[1 - lost]!)]).toEqual(['failed', 1, 0])

    // Paid or not, it is the first purchase. When it fails, the other cart gets a code.
    expect(await failCheckout(shop.deps, orderId, 'abandoned')).toBe(true)
    expect(await shop.quote(carts[lost]!)).toMatchObject({ discount: 100n, promo: { ok: true } })
  })

  it('says the new total when it is not the one that the buyer saw', async () => {
    const promoCode = await makeCode()
    // Somebody changes the promotion after the checkout has read it.
    const change = vi.fn(async () => {}).mockImplementationOnce(async () => { await db.update(promo).set({ valueBps: 2000 }).where(eq(promo.code, promoCode)) })
    const shop = open([await sell(1000n)], { shipping: async () => { await change(); return 490n } })
    await expect(shop.start({ promoCode, total: 1654n })).rejects.toMatchObject({ reason: 'TOTAL_CHANGED', total: 1535n })
    expect([await shop.orders(), await uses(promoCode), shop.provider.chargeCallCount]).toEqual([[], 0, 0])

    // The buyer agrees. Nothing was saved, so the same key works.
    const input = shop.click({ promoCode, total: 1654n })
    await expect(startCheckout(shop.deps, input)).rejects.toMatchObject({ reason: 'TOTAL_CHANGED', total: 1535n })
    const { orderId } = await startCheckout(shop.deps, { ...input, total: 1535n })
    expect((await orderOf(orderId)).total).toBe(1535n)
  })

  it('does not take the earlier total when the same request comes again with a new one', async () => {
    let cost = 490n
    const shop = open([await sell(1000n)], { shipping: () => cost })
    const input = shop.click({ total: 1773n })
    const { orderId } = await startCheckout(shop.deps, input)
    cost = 990n
    expect((await shop.quote(input)).total).toBe(2368n)
    await expect(startCheckout(shop.deps, { ...input, total: 2368n })).rejects.toMatchObject({ code: 'CHECKOUT_REQUEST_CONFLICT' })
    expect((await startCheckout(shop.deps, input)).orderId).toBe(orderId)
    const again = shop.click({ total: 2368n })
    const next = await startCheckout(shop.deps, again)
    expect([(await orderOf(orderId)).status, (await orderOf(next.orderId)).total]).toEqual(['failed', 2368n])

    // An order that is paid takes nothing any more, so its buyer gets it whatever the total says.
    await settleCheckout(shop.deps, next.orderId, `pi_${next.orderId}`)
    expect(await startCheckout(shop.deps, { ...again, total: 1n })).toEqual({ orderId: next.orderId })
  })

  it('takes a code of the shop off its own products, and a seller gets all of theirs', async () => {
    const [own, theirs] = [await sell(1000n), await sell(2000n, 'exclusive', VENDOR)]
    const promoCode = await makeCode({ percent: 100 })
    const { orderId } = await open([own, theirs], { shipping: () => 490n }).start({ promoCode })
    const splits = await db.select().from(vendorSplit).where(eq(vendorSplit.orderId, orderId))
    expect(splits.map(({ vendorId, amount, funder }) => [vendorId, amount, funder]).sort()).toEqual([[null, 583n, 'platform'], [VENDOR, 2380n, 'vendor']])
    expect(await open([theirs]).quote({ ...open([theirs]).click(), promoCode })).toMatchObject({ promo: { ok: false, reason: 'out_of_scope' } })
  })

  describe('a code that works once', () => {
    it('goes to one of two buyers who pay at the same moment', async () => {
      const promoCode = await makeCode({ maxUses: 1 })
      const item = await sell(1000n)
      const [ada, bob] = [open([item]), open([item])]
      const results = await together(promoCode, [() => ada.start({ promoCode }), () => bob.start({ promoCode })])
      const refused = results.flatMap((result) => result.status === 'rejected' ? [result.reason] : [])
      expect(refused).toMatchObject([{ reason: 'PROMO_REJECTED', promo: 'quota_exhausted' }])
      expect(await uses(promoCode)).toBe(1)
      const orders = [...await ada.orders(), ...await bob.orders()]
      expect(orders.map(({ discount, total }) => [discount, total])).toEqual([[100n, 1071n]])
    })

    it('stays with the buyer who pays for one cart in two tabs', async () => {
      const promoCode = await makeCode({ maxUses: 1, perUserCap: 1 })
      const shop = open([await sell(1000n)])
      const tabs = await together(promoCode, [() => shop.start({ promoCode }), () => shop.start({ promoCode })])
      // The other tab ends the first order or has to wait for it, and never hears that the code is used up.
      for (const tab of tabs) if (tab.status === 'rejected') expect(isPaymentUnclearError(tab.reason) || isOrderNotChargeableError(tab.reason)).toBe(true)
      expect(tabs.some(({ status }) => status === 'fulfilled')).toBe(true)
      expect((await shop.orders()).filter(({ status }) => status === 'charging')).toMatchObject([{ total: 1071n }])
      expect(await uses(promoCode)).toBe(1)
    })

    it('is used by one tab without `onePerCart`, because both orders can be paid', async () => {
      const promoCode = await makeCode({ maxUses: 1 })
      const shop = open([await sell(1000n)], { onePerCart: undefined })
      const tabs = await together(promoCode, [() => shop.start({ promoCode }), () => shop.start({ promoCode })])
      expect(tabs.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected'])
      expect([(await shop.orders()).length, await uses(promoCode)]).toEqual([1, 1])
    })

    it('goes over to the next order of the same cart, and the cart page knows that', async () => {
      const promoCode = await makeCode({ maxUses: 1 })
      const shop = open([await sell(1000n)])
      const first = await shop.start({ promoCode })
      expect(await shop.quote(shop.click({ promoCode }))).toMatchObject({ discount: 100n, promo: { ok: true } })
      expect([await uses(promoCode), (await orderOf(first.orderId)).status]).toEqual([1, 'charging'])
      const second = await shop.start({ promoCode })
      expect([(await orderOf(first.orderId)).status, (await orderOf(second.orderId)).discount, await uses(promoCode)]).toEqual(['failed', 100n, 1])

      await settleCheckout(shop.deps, second.orderId, `pi_${second.orderId}`)
      expect(await shop.quote(shop.click({ promoCode }))).toMatchObject({ promo: { ok: false, reason: 'quota_exhausted' } })
    })

    it('comes back once when the order fails, and not for an order that is paid', async () => {
      const promoCode = await makeCode({ maxUses: 2 })
      const item = await sell(1000n)
      const [ada, bob] = [open([item]), open([item])]
      const { orderId } = await ada.start({ promoCode })
      const paid = await bob.start({ promoCode })
      await settleCheckout(bob.deps, paid.orderId, `pi_${paid.orderId}`)
      expect(await uses(promoCode)).toBe(2)
      const ended = await Promise.all([failCheckout(ada.deps, orderId, 'refused'), failCheckout(ada.deps, orderId, 'refused'), failCheckout(bob.deps, paid.orderId, 'refused')])
      expect(ended.filter(Boolean)).toHaveLength(1)
      expect([await uses(promoCode), ada.onFail.mock.calls.length]).toEqual([1, 1])
    })
  })

  describe('an order that costs nothing', () => {
    it('is paid and delivered without the payment provider', async () => {
      const shop = open([await sell(1000n)])
      const input = shop.click({ promoCode: await makeCode({ percent: 100 }) })
      const started = await startCheckout(shop.deps, input)
      expect(started).toEqual({ orderId: expect.any(String) })
      expect(await orderOf(started.orderId)).toMatchObject({ status: 'paid', total: 0n, tax: 0n, discount: 1000n, chargeRef: `free:${started.orderId}` })
      expect(await startCheckout(shop.deps, input)).toEqual(started)
      expect([shop.provider.chargeCallCount, shop.onSettle.mock.calls.length, await countGrantsForOrder(db, started.orderId)]).toEqual([0, 1, 1])
      expect((await db.select().from(ledgerEntries)).filter(({ idempotencyKey }) => idempotencyKey.includes(started.orderId))).toEqual([])
    })

    it('is made once by two tabs at the same moment', async () => {
      const promoCode = await makeCode({ percent: 100 })
      const shop = open([await sell(1000n)])
      const tabs = await together(promoCode, [() => shop.start({ promoCode }), () => shop.start({ promoCode })])
      const orders = await shop.orders()
      expect(orders).toHaveLength(1)
      expect(tabs).toEqual([0, 1].map(() => ({ status: 'fulfilled', value: { orderId: orders[0]!.id } })))
      expect([shop.onSettle.mock.calls.length, await uses(promoCode)]).toEqual([1, 1])
    })
  })

  it('refuses inputs that no form sends', async () => {
    const shop = open([await sell(1000n)])
    for (const wrong of [{ promoCode: 5 }, { promoCode: 'a\u0000b' }, { delivery: 'post' }, { delivery: { zip: 10115 } }, { total: 1190 }]) {
      await expect(shop.start(wrong as never)).rejects.toSatisfy((error: unknown) => isCheckoutValidationError(error) && error.reason === 'INVALID_INPUT')
    }
  })

  it('gets its column in a database from before', async () => {
    await pool.query('ALTER TABLE checkout_request DROP COLUMN promo_code')
    await pushSchema(db)
    await pushSchema(db)
    const [request] = await db.select({ code: checkoutRequest.promoCode }).from(checkoutRequest).limit(1)
    expect(request).toEqual({ code: null })
  })
})
