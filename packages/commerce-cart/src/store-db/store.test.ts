import { eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'
import type { TransactionalDatabase } from '@openprim/db'
import { createPgliteClient } from '@openprim/db/pglite'
import { applyToCart } from '../apply.js'
import { MixedCurrencyError } from '../errors.js'
import type { CartStore } from '../store.js'
import type { CartAction } from '../types.js'
import { cart as cartTable, type CartSchema, cartSchema, dbCart, pushSchema } from './index.js'

const [MUG, SHIRT] = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'] as const
const add = (variantId: string, qty = 1, amount = 1999n, currency = 'USD'): CartAction =>
  ({ type: 'addLine', variantId, qty, price: { amount, currency, priceMode: 'inclusive' }, vendorId: 'vendor-1' })

describe('dbCart', () => {
  let db: TransactionalDatabase<CartSchema>
  let carts: CartStore
  beforeEach(async () => {
    db = createPgliteClient({ schema: cartSchema })
    await pushSchema(db)
    carts = dbCart(db)
  })
  /** A guest who put this into their cart. */
  async function guest(...actions: CartAction[]) {
    const cartId = crypto.randomUUID()
    for (const action of actions) await applyToCart(carts, { cartId }, action)
    return cartId
  }
  const inCart = async (userId: string) => (await carts.load({ userId }))?.lines.map(({ variantId, qty }) => [variantId, qty]).sort()

  it('has no cart for a new user or guest', async () => {
    expect([await carts.load({ userId: 'ada' }), await carts.load({ cartId: crypto.randomUUID() })]).toEqual([null, null])
  })

  it('finds the cart of a user by the user', async () => {
    const saved = await applyToCart(carts, { userId: 'ada' }, add(MUG, 2))
    expect(saved).toMatchObject({ currency: 'USD', subtotal: 3998n, lines: [{ variantId: MUG, qty: 2, price: { amount: 1999n }, vendorId: 'vendor-1' }] })
    expect(await carts.load({ userId: 'ada' })).toEqual(saved)
    expect(await carts.load({ userId: 'bob' })).toBeNull()
    expect((await applyToCart(carts, { userId: 'ada' }, { type: 'setQty', variantId: MUG, qty: 3 })).id).toBe(saved.id)
    expect(await inCart('ada')).toEqual([[MUG, 3]])
  })

  it('does not open the cart of a user for the ID in a cookie', async () => {
    const { id: cartId } = await applyToCart(carts, { userId: 'ada' }, add(MUG))
    expect(await carts.load({ cartId })).toBeNull()
    await expect(applyToCart(carts, { cartId }, { type: 'clear' })).rejects.toMatchObject({ code: 'CART_VALIDATION', field: 'cartId' })
    expect(await inCart('ada')).toEqual([[MUG, 1]])
  })

  it('saves into the cart it was asked for, whatever ID comes back', async () => {
    const bob = await applyToCart(carts, { userId: 'bob' }, add(SHIRT))
    const { id } = await applyToCart(carts, { userId: 'ada' }, add(MUG))
    const lines = [{ ...bob.lines[0]!, lineId: crypto.randomUUID(), qty: 5 }]
    for (const other of [bob.id, crypto.randomUUID()]) {
      expect((await carts.update({ userId: 'ada' }, () => ({ ...bob, id: other, lines }))).id).toBe(id)
      expect([(await carts.load({ userId: 'ada' }))?.id, await inCart('ada'), await inCart('bob')]).toEqual([id, [[SHIRT, 5]], [[SHIRT, 1]]])
    }
  })

  it('takes a broken cookie for a guest without a cart', async () => {
    const own = await applyToCart(carts, { userId: 'ada' }, add(MUG))
    for (const cartId of ['', 'cart-1']) {
      expect(await carts.load({ cartId })).toBeNull()
      expect(await carts.merge(cartId, 'ada')).toEqual(own)
      await expect(applyToCart(carts, { cartId }, add(MUG))).rejects.toMatchObject({ code: 'CART_VALIDATION', field: 'cartId' })
    }
  })

  it('changes the cart together with something else, or not at all', async () => {
    await expect(db.transaction(async (tx) => {
      await applyToCart(dbCart(tx), { userId: 'ada' }, add(MUG))
      throw new Error('the rest failed')
    })).rejects.toThrow('the rest failed')
    expect(await carts.load({ userId: 'ada' })).toBeNull()
  })

  describe('merge', () => {
    it('takes over what the user did not have, for a new user and for one with a cart', async () => {
      const guests = [await guest(add(MUG)), await guest(add(SHIRT))]
      const first = await carts.merge(guests[0]!, 'ada')
      expect((await carts.merge(guests[1]!, 'ada')).id).toBe(first.id)
      expect(await inCart('ada')).toEqual([[MUG, 1], [SHIRT, 1]])
      for (const cartId of guests) expect(await carts.load({ cartId })).toBeNull()
    })

    it('adds up the same product, at the price that the user had', async () => {
      await applyToCart(carts, { userId: 'ada' }, add(MUG, 1, 1200n))
      expect(await carts.merge(await guest(add(MUG, 2, 1000n)), 'ada')).toMatchObject({ subtotal: 3600n, lines: [{ qty: 3, price: { amount: 1200n } }] })
    })

    it('changes nothing when the cart is the one of the user already', async () => {
      const own = await applyToCart(carts, { userId: 'ada' }, add(MUG, 2))
      expect(await carts.merge(own.id, 'ada')).toEqual(own)
      expect(await carts.load({ userId: 'ada' })).toEqual(own)
    })

    it('leaves the cart of another user with them', async () => {
      const ada = await applyToCart(carts, { userId: 'ada' }, add(MUG))
      const bob = await applyToCart(carts, { userId: 'bob' }, add(SHIRT))
      for (const id of [ada.id, ada.id.toUpperCase()]) expect(await carts.merge(id, 'bob')).toEqual(bob)
      expect((await carts.merge(ada.id, 'cleo')).lines).toEqual([])
      expect(await carts.load({ userId: 'ada' })).toEqual(ada)
    })

    it('takes over a second cart that the user has from an earlier version', async () => {
      const older = await applyToCart(carts, { userId: 'ada' }, add(MUG))
      const second = await guest(add(SHIRT))
      await db.update(cartTable).set({ userId: 'ada', createdAt: new Date(Date.now() + 1000) }).where(eq(cartTable.id, second))
      expect((await carts.load({ userId: 'ada' }))?.id).toBe(older.id)
      expect((await carts.merge(second, 'ada')).id).toBe(older.id)
      expect(await inCart('ada')).toEqual([[MUG, 1], [SHIRT, 1]])
    })

    it('refuses two currencies, and both carts stay', async () => {
      await applyToCart(carts, { userId: 'ada' }, add(MUG))
      const cartId = await guest(add(SHIRT, 1, 1000n, 'EUR'))
      await expect(carts.merge(cartId, 'ada')).rejects.toBeInstanceOf(MixedCurrencyError)
      expect([await inCart('ada'), (await carts.load({ cartId }))?.lines.length]).toEqual([[[MUG, 1]], 1])
    })
  })
})
