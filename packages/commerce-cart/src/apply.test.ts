import { describe, expect, it } from 'vitest'
import { applyToCart } from './apply.js'
import { MixedCurrencyError } from './errors.js'
import type { CartOwner } from './store.js'
import { createMemoryCartStore } from './testing.js'

const add = (variantId: string, qty = 1, amount = 1000n, currency = 'USD') =>
  ({ type: 'addLine' as const, variantId, qty, price: { amount, currency, priceMode: 'inclusive' as const } })

describe('applyToCart', () => {
  it.each<[string, CartOwner]>([['user', { userId: 'ada' }], ['guest', { cartId: 'from-a-cookie' }]])('makes the cart of a %s with the first change, and finds it again', async (_name, owner) => {
    const carts = createMemoryCartStore()
    expect(await carts.load(owner)).toBeNull()
    const cart = await applyToCart(carts, owner, add('mug', 2, 1500n))
    expect(cart).toMatchObject({ subtotal: 3000n, lines: [{ variantId: 'mug', qty: 2 }] })
    expect(await carts.load(owner)).toEqual(cart)
    expect(await applyToCart(carts, owner, { type: 'setQty', variantId: 'mug', qty: 5 })).toMatchObject({ id: cart.id, subtotal: 7500n })
    expect((await applyToCart(carts, owner, { type: 'removeLine', variantId: 'mug' })).lines).toEqual([])
  })

  it('keeps two changes at the same time', async () => {
    const carts = createMemoryCartStore()
    await Promise.all([applyToCart(carts, { userId: 'ada' }, add('mug')), applyToCart(carts, { userId: 'ada' }, add('shirt'))])
    expect((await carts.load({ userId: 'ada' }))?.lines).toHaveLength(2)
  })
})

describe('merge', () => {
  it('adds the guest\'s products to those of the user, who keeps their prices', async () => {
    const carts = createMemoryCartStore()
    await applyToCart(carts, { cartId: 'guest' }, add('mug', 2))
    await applyToCart(carts, { cartId: 'guest' }, add('shirt'))
    await applyToCart(carts, { userId: 'ada' }, add('mug', 1, 1200n))
    const merged = await carts.merge('guest', 'ada')
    expect(merged).toMatchObject({ subtotal: 4600n, lines: [{ variantId: 'mug', qty: 3, price: { amount: 1200n } }, { variantId: 'shirt', qty: 1 }] })
    expect([await carts.load({ cartId: 'guest' }), await carts.load({ userId: 'ada' })]).toEqual([null, merged])
  })

  it('takes over a guest cart once when the same sign-in arrives twice', async () => {
    const carts = createMemoryCartStore()
    await applyToCart(carts, { cartId: 'guest' }, add('mug', 2))
    await Promise.all([carts.merge('guest', 'ada'), carts.merge('guest', 'ada')])
    expect(await carts.load({ userId: 'ada' })).toMatchObject({ lines: [{ variantId: 'mug', qty: 2 }] })
  })

  it('leaves both carts as they are when their currencies differ', async () => {
    const carts = createMemoryCartStore()
    await applyToCart(carts, { cartId: 'guest' }, add('mug', 1, 1000n, 'EUR'))
    await applyToCart(carts, { userId: 'ada' }, add('mug'))
    await expect(carts.merge('guest', 'ada')).rejects.toBeInstanceOf(MixedCurrencyError)
    expect([(await carts.load({ cartId: 'guest' }))?.currency, (await carts.load({ userId: 'ada' }))?.currency]).toEqual(['EUR', 'USD'])
  })
})
