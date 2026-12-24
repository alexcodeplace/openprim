import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { product, variant, variantPrice } from '@openprim/commerce-catalog'
import { order } from '@openprim/commerce-orders'
import type { CheckoutInput } from './types.js'
import { startPg } from './pg-harness.js'
import { startCheckout } from './start.js'
import { pushSchema } from './migrate.js'
import { getCheckoutStatus } from './status.js'
import { baseCheckoutInput, buildCheckoutDeps, buildDigitalCart, OTHER_USER_ID, seedDigitalVariant, setOrderStatus } from './test-fixtures.js'
import { createFakePaymentProvider, type FakeProviderMode } from './testing/index.js'

describe('secaudit-checkout committed request replay', () => {
  let pg: Awaited<ReturnType<typeof startPg>>
  beforeAll(async () => { pg = await startPg() }, 120_000)
  afterAll(async () => { await pg?.stop() }, 30_000)

  async function setup(mode?: FakeProviderMode) {
    const variantId = crypto.randomUUID()
    await seedDigitalVariant(pg.db, { variantId, amount: 1000n })
    const input: CheckoutInput = { ...baseCheckoutInput(), cart: buildDigitalCart(variantId, 1000n) }
    const provider = createFakePaymentProvider(mode)
    const deps = buildCheckoutDeps(pg.db, { provider })
    const [row] = await pg.db.select().from(variant).where(eq(variant.id, variantId))
    if (!row) throw new Error('fixture variant missing')
    return { input, provider, deps, variantId, productId: row.productId }
  }

  it('same committed request survives price and product publication changes', async () => {
    const f = await setup()
    const first = await startCheckout(f.deps, f.input)
    await pg.db.update(variantPrice).set({ amount: 9000n }).where(eq(variantPrice.variantId, f.variantId))
    await pg.db.update(product).set({ status: 'archived' }).where(eq(product.id, f.productId))
    expect(await startCheckout(f.deps, f.input)).toEqual(first)
    expect(f.provider.chargeCallCount).toBe(1)
    const [saved] = await pg.db.select().from(order).where(eq(order.id, first.orderId))
    expect(saved?.total).toBe(1190n)
    await expect(startCheckout(f.deps, { ...f.input, idempotencyKey: crypto.randomUUID() }))
      .rejects.toMatchObject({ code: 'CHECKOUT_VALIDATION', reason: 'STALE_ITEMS' })
    expect(f.provider.chargeCallCount).toBe(1)
  })

  it('variant archival rejects new attempts but cannot invalidate a committed request', async () => {
    const f = await setup()
    const first = await startCheckout(f.deps, f.input)
    await pg.pool.query('UPDATE variant SET status = $1 WHERE id = $2', ['archived', f.variantId])
    expect(await startCheckout(f.deps, f.input)).toEqual(first)
    await expect(startCheckout(f.deps, { ...f.input, idempotencyKey: crypto.randomUUID() }))
      .rejects.toMatchObject({ code: 'CHECKOUT_VALIDATION', reason: 'STALE_ITEMS' })
    expect(f.provider.chargeCallCount).toBe(1)
  })

  it('changed intent and foreign buyer conflict without exposing an order or session', async () => {
    const f = await setup()
    await startCheckout(f.deps, f.input)
    const changes: Partial<CheckoutInput>[] = [
      { buyerRef: { userId: OTHER_USER_ID } },
      { buyerCountry: 'US' },
      { cart: { ...f.input.cart!, lines: [{ ...f.input.cart!.lines[0]!, price: { ...f.input.cart!.lines[0]!.price, priceMode: 'inclusive' } }] } },
      { currency: 'EUR' },
      { cart: { ...f.input.cart!, lines: [{ ...f.input.cart!.lines[0]!, qty: 2 }] } },
      { cart: { ...f.input.cart!, lines: [{ ...f.input.cart!.lines[0]!, price: { ...f.input.cart!.lines[0]!.price, amount: 2000n } }] } },
    ]
    for (const change of changes) {
      const error = await startCheckout(f.deps, { ...f.input, ...change }).catch((value: unknown) => value)
      expect(error).toMatchObject({ code: 'CHECKOUT_REQUEST_CONFLICT', httpStatus: 409 })
      expect(error).not.toHaveProperty('orderId')
      expect(error).not.toHaveProperty('clientSecret')
    }
    expect(f.provider.chargeCallCount).toBe(1)
  })

  it('cosmetic cart fields and forged vendor attribution do not change intent identity', async () => {
    const f = await setup()
    const first = await startCheckout(f.deps, f.input)
    const cart = f.input.cart!
    const replay = { ...f.input, cart: { ...cart, id: 'other-cart', subtotal: 1n,
      lines: cart.lines.map(line => ({ ...line, lineId: 'other-line', vendorId: OTHER_USER_ID })) } }
    expect(await startCheckout(f.deps, replay)).toEqual(first)
    expect(f.provider.chargeCallCount).toBe(1)
  })

  it('copies caller input before async work and cannot charge a later mutation', async () => {
    const f = await setup()
    const original = structuredClone(f.input)
    const pending = startCheckout(f.deps, f.input)
    f.input.cart!.lines[0]!.qty = 9
    f.input.buyerCountry = 'US'
    const first = await pending
    const [saved] = await pg.db.select().from(order).where(eq(order.id, first.orderId))
    expect(saved?.total).toBe(1190n)
    expect(await startCheckout(f.deps, original)).toEqual(first)
    expect(f.provider.chargeCallCount).toBe(1)
  })

  it('concurrent identical requests create one order and submit once', async () => {
    const f = await setup()
    const results = await Promise.all([startCheckout(f.deps, f.input), startCheckout(f.deps, f.input)])
    expect(results[0]!.orderId).toBe(results[1]!.orderId)
    expect(f.provider.chargeCallCount).toBe(1)
    const rows = await pg.db.select().from(order).where(eq(order.idempotencyKey, f.input.idempotencyKey))
    expect(rows).toHaveLength(1)
  })

  it('concurrent different payloads have one winner and one conflict', async () => {
    const f = await setup()
    const changed = { ...f.input, cart: { ...f.input.cart!, lines: [{ ...f.input.cart!.lines[0]!, qty: 2 }] } }
    const results = await Promise.allSettled([startCheckout(f.deps, f.input), startCheckout(f.deps, changed)])
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.find(result => result.status === 'rejected')
    expect(rejected?.status === 'rejected' ? rejected.reason : null).toMatchObject({ code: 'CHECKOUT_REQUEST_CONFLICT' })
    expect(f.provider.chargeCallCount).toBe(1)
  })

  it.each(['paid', 'fulfilled', 'completed', 'partially_refunded', 'refunded', 'unfulfillable'])
  ('paid-descendant %s replay is read-only after archive', async status => {
    const f = await setup()
    const first = await startCheckout(f.deps, f.input)
    await setOrderStatus(pg.db, first.orderId, status, 'pi_committed')
    await pg.db.update(product).set({ status: 'archived' }).where(eq(product.id, f.productId))
    expect(await startCheckout(f.deps, f.input)).toEqual({ orderId: first.orderId })
    expect(f.provider.chargeCallCount).toBe(1)
  })

  it('uncertain provider outcome keeps the request and does not submit again', async () => {
    const f = await setup({ kind: 'throw', error: new Error('connection interrupted') })
    await expect(startCheckout(f.deps, f.input)).rejects.toMatchObject({ code: 'PAYMENT_FAILED' })
    await pg.db.update(product).set({ status: 'archived' }).where(eq(product.id, f.productId))
    const result = await startCheckout(f.deps, f.input)
    expect(result.orderId).toEqual(expect.any(String))
    expect(result.clientSecret).toBeUndefined()
    expect(f.provider.chargeCallCount).toBe(1)
  })

  it('legacy owner is directed to the original order, never repriced or recharged', async () => {
    const f = await setup()
    const first = await startCheckout(f.deps, f.input)
    await pg.pool.query('DELETE FROM checkout_request WHERE idempotency_key = $1', [f.input.idempotencyKey])
    await pg.db.update(product).set({ status: 'archived' }).where(eq(product.id, f.productId))
    await expect(startCheckout(f.deps, f.input)).rejects.toMatchObject({ code: 'CHECKOUT_REPLAY_UNAVAILABLE', orderId: first.orderId })
    await expect(startCheckout(f.deps, { ...f.input, buyerRef: { userId: OTHER_USER_ID } }))
      .rejects.toMatchObject({ code: 'CHECKOUT_REQUEST_CONFLICT' })
    expect(await getCheckoutStatus(f.deps, f.input.buyerRef, first.orderId)).toMatchObject({ status: 'charging', clientSecret: first.clientSecret })
    expect((await pg.pool.query('SELECT * FROM checkout_request WHERE idempotency_key = $1', [f.input.idempotencyKey])).rowCount).toBe(0)
    expect(f.provider.chargeCallCount).toBe(1)
  })

  it('migrations are repeatable and preserve request, order and payment-session identity', async () => {
    const f = await setup()
    const first = await startCheckout(f.deps, f.input)
    await pushSchema(pg.db)
    await pushSchema(pg.db)
    expect(await startCheckout(f.deps, f.input)).toEqual(first)
    const rows = await pg.pool.query('SELECT request_hash, order_id FROM checkout_request WHERE idempotency_key = $1', [f.input.idempotencyKey])
    expect(rows.rowCount).toBe(1)
    expect(rows.rows[0].request_hash).toMatch(/^[0-9a-f]{64}$/)
    expect(rows.rows[0].order_id).toBe(first.orderId)
    await expect(pg.pool.query('UPDATE checkout_request SET request_hash = $1 WHERE idempotency_key = $2', ['bad', f.input.idempotencyKey])).rejects.toMatchObject({ code: '23514' })
    expect(f.provider.chargeCallCount).toBe(1)
  })

  it('new attempts cannot reinterpret the quoted price mode and rejected claims roll back', async () => {
    const f = await setup()
    const [line] = f.input.cart.lines
    const cart = { ...f.input.cart, lines: [{ ...line!, price: { ...line!.price, priceMode: 'inclusive' as const } }] }
    await expect(startCheckout(f.deps, { ...f.input, cart })).rejects.toMatchObject({ code: 'CHECKOUT_VALIDATION', reason: 'STALE_ITEMS' })
    expect((await pg.pool.query('SELECT * FROM checkout_request WHERE idempotency_key = $1', [f.input.idempotencyKey])).rowCount).toBe(0)
    expect((await pg.pool.query('SELECT * FROM "order" WHERE idempotency_key = $1', [f.input.idempotencyKey])).rowCount).toBe(0)
    expect(f.provider.chargeCallCount).toBe(0)
    // The same key can be used after a rolled-back pre-payment validation failure.
    await startCheckout(f.deps, f.input)
    expect(f.provider.chargeCallCount).toBe(1)
  })

  it('invalid bounded request rejects before writes and provider work', async () => {
    const f = await setup()
    for (const key of ['', 'key with spaces', 'x'.repeat(201)]) {
      await expect(startCheckout(f.deps, { ...f.input, idempotencyKey: key }))
        .rejects.toMatchObject({ code: 'CHECKOUT_VALIDATION' })
    }
    const invalidQty = { ...f.input, cart: { ...f.input.cart!, lines: [{ ...f.input.cart!.lines[0]!, qty: 2147483648 }] } }
    await expect(startCheckout(f.deps, invalidQty)).rejects.toMatchObject({ code: 'CHECKOUT_VALIDATION' })
    expect(f.provider.chargeCallCount).toBe(0)
  })
})
