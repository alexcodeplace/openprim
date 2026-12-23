import { describe, expect, it } from 'vitest'
import { applyToCart } from './apply.js'
import { createMemoryCartStore } from './testing.js'
import type { PriceSnapshot } from './types.js'

const usdPrice = (amount: bigint): PriceSnapshot => ({
  amount,
  currency: 'USD',
  priceMode: 'inclusive',
})

describe('applyToCart', () => {
  it('roundtrips addLine through the store', async () => {
    const store = createMemoryCartStore()
    const cartId = 'cart-roundtrip'

    const saved = await applyToCart(store, cartId, {
      type: 'addLine',
      variantId: 'variant-a',
      qty: 2,
      price: usdPrice(1500n),
    })

    const loaded = await store.load(cartId)
    expect(loaded).toEqual(saved)
    expect(loaded?.lines).toHaveLength(1)
    expect(loaded?.subtotal).toBe(3000n)
  })

  it('keeps two changes at the same time, and still works with a store that has no update', async () => {
    const add = (variantId: string) => ({ type: 'addLine' as const, variantId, qty: 1, price: usdPrice(1000n) })
    const store = createMemoryCartStore()
    await Promise.all([applyToCart(store, 'cart', add('variant-a')), applyToCart(store, 'cart', add('variant-b'))])
    expect((await store.load('cart'))?.lines).toHaveLength(2)

    const { load, save, merge } = createMemoryCartStore()
    const older = { load, save, merge }
    await applyToCart(older, 'cart', add('variant-a'))
    expect((await applyToCart(older, 'cart', add('variant-b'))).lines).toHaveLength(2)
    expect((await older.load('cart'))?.lines).toHaveLength(2)
  })

  it('creates a missing cart on first apply', async () => {
    const store = createMemoryCartStore()
    const cartId = 'cart-new'

    expect(await store.load(cartId)).toBeNull()

    const cart = await applyToCart(store, cartId, {
      type: 'addLine',
      variantId: 'variant-a',
      qty: 1,
      price: usdPrice(1000n),
    })

    expect(cart.id).toBe(cartId)
    expect(cart.lines).toHaveLength(1)
    expect(await store.load(cartId)).toEqual(cart)
  })
})
