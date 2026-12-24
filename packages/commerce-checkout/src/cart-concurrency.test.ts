import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { applyToCart, type CartAction } from '@openprim/commerce-cart'
import { cart, cartLine, dbCart, pushSchema, type CartSchema } from '@openprim/commerce-cart/store-db'
import type { TransactionalDatabase } from '@openprim/db'
import { startPg } from './pg-harness.js'
import { startCheckout } from './start.js'
import { buildCheckoutDeps, seedDigitalVariant } from './test-fixtures.js'

let shop: Awaited<ReturnType<typeof startPg>>['db']
let db: TransactionalDatabase<CartSchema>
let stop: (() => Promise<void>) | undefined
beforeAll(async () => {
  const pg = await startPg()
  stop = pg.stop
  shop = pg.db
  db = pg.db as unknown as TransactionalDatabase<CartSchema>
  await pushSchema(db)
}, 120_000)
afterAll(async () => { await stop?.() }, 30_000)

const variants = Array.from({ length: 6 }, () => crypto.randomUUID())
const add = (variantId: string, qty = 1): CartAction =>
  ({ type: 'addLine', variantId, qty, price: { amount: 1000n, currency: 'USD', priceMode: 'inclusive' } })
const contents = (lines: Array<{ variantId: string; qty: number }> = []) => Object.fromEntries(lines.map(({ variantId, qty }) => [variantId, qty]))

// The tests of the cart itself run on one connection, where nothing happens at the same time.
describe('a cart that is changed twice at the same time (real Postgres)', () => {
  it('keeps every product that was added', async () => {
    const store = dbCart(db), cartId = crypto.randomUUID()
    await Promise.all(variants.map((variantId) => applyToCart(store, { cartId }, add(variantId))))
    expect(contents((await store.load({ cartId }))?.lines)).toEqual(Object.fromEntries(variants.map((id) => [id, 1])))
  })

  it('counts every piece of the same product', async () => {
    const store = dbCart(db), cartId = crypto.randomUUID()
    await applyToCart(store, { cartId }, add(variants[0]!))
    await Promise.all(variants.map(() => applyToCart(store, { cartId }, add(variants[0]!, 2))))
    expect(contents((await store.load({ cartId }))?.lines)).toEqual({ [variants[0]!]: 13 })
  })

  it('makes one cart for a new buyer who adds two products at once', async () => {
    const store = dbCart(db), userId = crypto.randomUUID()
    const saved = await Promise.all(variants.map((variantId) => applyToCart(store, { userId }, add(variantId))))
    expect(new Set(saved.map(({ id }) => id)).size).toBe(1)
    expect(contents((await store.load({ userId }))?.lines)).toEqual(Object.fromEntries(variants.map((id) => [id, 1])))
  })

  it('makes one cart for a new buyer who signs in on two devices', async () => {
    for (let round = 0; round < 5; round += 1) {
      const store = dbCart(db), userId = crypto.randomUUID()
      const [first, second] = await Promise.all([store.merge(crypto.randomUUID(), userId), store.merge(crypto.randomUUID(), userId)])
      expect(first.id).toBe(second.id)
      expect(await db.select().from(cart).where(eq(cart.userId, userId))).toHaveLength(1)
    }
  })

  it('has everything from both guest carts when a buyer signs in twice', async () => {
    for (let round = 0; round < 5; round += 1) {
      const store = dbCart(db), userId = crypto.randomUUID(), guests = [crypto.randomUUID(), crypto.randomUUID()]
      for (const [index, guest] of guests.entries()) await applyToCart(store, { cartId: guest }, add(variants[index]!))
      await Promise.all(guests.map((guest) => store.merge(guest, userId)))
      const rows = await db.select().from(cart).where(eq(cart.userId, userId))
      expect(rows).toHaveLength(1)
      expect(contents((await store.load({ userId }))?.lines)).toEqual({ [variants[0]!]: 1, [variants[1]!]: 1 })
    }
  })

  it('takes over a guest cart once when the same sign-in arrives twice', async () => {
    const store = dbCart(db), userId = crypto.randomUUID(), guest = crypto.randomUUID()
    await applyToCart(store, { cartId: guest }, add(variants[0]!, 2))
    const [first, second] = await Promise.all([store.merge(guest, userId), store.merge(guest, userId)])
    expect(first.id).toBe(second.id)
    expect(contents((await store.load({ userId }))?.lines)).toEqual({ [variants[0]!]: 2 })
  })

  it('keeps a product that is added while the buyer signs in', async () => {
    const store = dbCart(db), userId = crypto.randomUUID(), guest = crypto.randomUUID()
    await store.merge(guest, userId)
    await applyToCart(store, { cartId: guest }, add(variants[0]!))
    await Promise.all([store.merge(guest, userId), applyToCart(store, { userId }, add(variants[1]!)), applyToCart(store, { userId }, add(variants[2]!))])
    expect(contents((await store.load({ userId }))?.lines)).toEqual({ [variants[0]!]: 1, [variants[1]!]: 1, [variants[2]!]: 1 })
  })
})

describe('a cart that somebody pays for', () => {
  it('is the same request when it is loaded again, also after its rows were written again', async () => {
    const store = dbCart(db), userId = crypto.randomUUID(), bought = Array.from({ length: 3 }, () => crypto.randomUUID())
    for (const variantId of bought) {
      await seedDigitalVariant(shop, { variantId, amount: 1000n, priceMode: 'inclusive' })
      await applyToCart(store, { userId }, add(variantId))
    }
    const deps = buildCheckoutDeps(shop), idempotencyKey = crypto.randomUUID()
    const pay = async () => startCheckout(deps, {
      cart: (await store.load({ userId }))!, buyerRef: { userId }, currency: 'USD', buyerCountry: 'DE', idempotencyKey,
    })
    const { orderId } = await pay()
    for (const variantId of bought) {
      // Postgres puts a changed row behind the others.
      await db.update(cartLine).set({ qty: 1 }).where(eq(cartLine.variantId, variantId))
      expect((await pay()).orderId).toBe(orderId)
    }
  })
})
