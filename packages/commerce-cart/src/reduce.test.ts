import { describe, expect, it, vi } from 'vitest'
import { CartValidationError, MixedCurrencyError } from './errors.js'
import { cartReduce, groupByVendor } from './reduce.js'
import type { Cart, PriceSnapshot } from './types.js'

const usdPrice = (amount: bigint): PriceSnapshot => ({
  amount,
  currency: 'USD',
  priceMode: 'inclusive',
})

const eurPrice = (amount: bigint): PriceSnapshot => ({
  amount,
  currency: 'EUR',
  priceMode: 'inclusive',
})

function emptyCart(id = 'cart-1'): Cart {
  return { id, currency: '', lines: [], subtotal: 0n }
}

describe('cartReduce', () => {
  it('addLine creates a line and bigint subtotal', () => {
    const next = cartReduce(emptyCart(), {
      type: 'addLine',
      variantId: 'variant-a',
      qty: 2,
      price: usdPrice(1500n),
    })

    expect(next.lines).toHaveLength(1)
    expect(next.lines[0]?.qty).toBe(2)
    expect(next.lines[0]?.price.amount).toBe(1500n)
    expect(next.currency).toBe('USD')
    expect(next.subtotal).toBe(3000n)
    expect(typeof next.subtotal).toBe('bigint')
  })

  it('addLine on an existing variant increments qty and refreshes the snapshot', () => {
    const first = cartReduce(emptyCart(), {
      type: 'addLine',
      variantId: 'variant-a',
      qty: 1,
      price: usdPrice(1000n),
    })
    const lineId = first.lines[0]!.lineId

    const second = cartReduce(first, {
      type: 'addLine',
      variantId: 'variant-a',
      qty: 2,
      price: usdPrice(1200n),
    })

    expect(second.lines).toHaveLength(1)
    expect(second.lines[0]?.lineId).toBe(lineId)
    expect(second.lines[0]?.qty).toBe(3)
    expect(second.lines[0]?.price.amount).toBe(1200n)
    expect(second.subtotal).toBe(3600n)
  })

  it('addLine gives each line an ID that sorts after the ones before, also when the clock goes back', () => {
    const clock = vi.spyOn(Date, 'now')
    try {
      let cart = emptyCart()
      for (const [variantId, now] of [['a', 2_000_000], ['b', 2_000_000], ['c', 1_000_000], ['d', 3_000_000]] as const) {
        clock.mockReturnValue(now)
        cart = cartReduce(cart, { type: 'addLine', variantId, qty: 1, price: usdPrice(1000n) })
      }
      const ids = cart.lines.map(({ lineId }) => lineId)
      expect([...ids].sort()).toEqual(ids)
      for (const id of ids) expect(id).toMatch(/^[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/)
    } finally {
      clock.mockRestore()
    }
  })

  it.each(['order-line-abc7def', 'zzzzzzzz-zzzz-7zzz', 'line-7'])('addLine makes a UUID next to a line that an app named %s', (lineId) => {
    const one = cartReduce(emptyCart(), { type: 'addLine', variantId: 'a', qty: 1, price: usdPrice(1000n) })
    const own = { ...one, lines: [{ ...one.lines[0]!, lineId }] }
    const { lines } = cartReduce(own, { type: 'addLine', variantId: 'b', qty: 1, price: usdPrice(1000n) })
    expect(lines[0]?.lineId).toBe(lineId)
    expect(lines[1]?.lineId).toMatch(/^[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/)
  })

  it('addLine subtotal stays exact above 2^53 (bigint money, never float — C1)', () => {
    // Odd integer > 2^53: doubles CANNOT represent it, so a Number()-arithmetic
    // path silently lands on a neighbouring even value. Asserting the EXACT bigint
    // (not just typeof) catches a float-corrupted subtotal that coerces back to bigint.
    const huge = cartReduce(emptyCart(), {
      type: 'addLine',
      variantId: 'variant-huge',
      qty: 1,
      price: usdPrice(9_007_199_254_740_993n), // 2^53 + 1
    })
    expect(huge.subtotal).toBe(9_007_199_254_740_993n)
    expect(typeof huge.subtotal).toBe('bigint')

    // Also exercise the `× BigInt(qty)` multiply path with an odd >2^53 product.
    const multiplied = cartReduce(emptyCart(), {
      type: 'addLine',
      variantId: 'variant-mult',
      qty: 3,
      price: usdPrice(3_000_000_000_000_001n),
    })
    expect(multiplied.subtotal).toBe(9_000_000_000_000_003n)
  })

  it('setQty updates subtotal', () => {
    const cart = cartReduce(emptyCart(), {
      type: 'addLine',
      variantId: 'variant-a',
      qty: 1,
      price: usdPrice(1000n),
    })

    const next = cartReduce(cart, { type: 'setQty', variantId: 'variant-a', qty: 4 })
    expect(next.lines[0]?.qty).toBe(4)
    expect(next.subtotal).toBe(4000n)
  })

  it('setQty with qty=0 throws CartValidationError for qty', () => {
    const cart = cartReduce(emptyCart(), {
      type: 'addLine',
      variantId: 'variant-a',
      qty: 1,
      price: usdPrice(1000n),
    })

    expect(() =>
      cartReduce(cart, { type: 'setQty', variantId: 'variant-a', qty: 0 }),
    ).toThrow(CartValidationError)
    try {
      cartReduce(cart, { type: 'setQty', variantId: 'variant-a', qty: 0 })
    } catch (error) {
      expect(error).toBeInstanceOf(CartValidationError)
      expect((error as CartValidationError).field).toBe('qty')
    }
  })

  it('setQty of a variant that is not in the cart throws CartValidationError for variantId', () => {
    const cart = cartReduce(emptyCart(), {
      type: 'addLine',
      variantId: 'variant-a',
      qty: 1,
      price: usdPrice(1000n),
    })

    expect(() => cartReduce(cart, { type: 'setQty', variantId: 'missing', qty: 2 })).toThrow(
      CartValidationError,
    )
    try {
      cartReduce(cart, { type: 'setQty', variantId: 'missing', qty: 2 })
    } catch (error) {
      expect((error as CartValidationError).field).toBe('variantId')
    }
  })

  it('removeLine of a variant that is not in the cart changes nothing', () => {
    const cart = cartReduce(emptyCart(), {
      type: 'addLine',
      variantId: 'variant-a',
      qty: 1,
      price: usdPrice(1000n),
    })

    const next = cartReduce(cart, { type: 'removeLine', variantId: 'missing' })
    expect(next).toEqual(cart)
    expect(next).not.toBe(cart)
  })

  it('removeLine drops an existing line', () => {
    const cart = cartReduce(emptyCart(), {
      type: 'addLine',
      variantId: 'variant-a',
      qty: 1,
      price: usdPrice(1000n),
    })

    const next = cartReduce(cart, { type: 'removeLine', variantId: 'variant-a' })
    expect(next.lines).toHaveLength(0)
    expect(next.subtotal).toBe(0n)
    expect(next.currency).toBe('')
  })

  it('removeLine leaves no currency when an older cart had the variant in two lines', () => {
    const one = cartReduce(emptyCart(), { type: 'addLine', variantId: 'variant-a', qty: 1, price: usdPrice(1000n) })
    const twice = { ...one, lines: [...one.lines, { ...one.lines[0]!, lineId: 'line-2' }] }
    expect(cartReduce(twice, { type: 'removeLine', variantId: 'variant-a' })).toEqual(emptyCart())
  })

  it('clear empties lines and zeroes subtotal', () => {
    const cart = cartReduce(emptyCart(), {
      type: 'addLine',
      variantId: 'variant-a',
      qty: 2,
      price: usdPrice(1000n),
    })

    const next = cartReduce(cart, { type: 'clear' })
    expect(next.lines).toEqual([])
    expect(next.subtotal).toBe(0n)
    expect(next.currency).toBe('')
  })

  it('addLine with a second currency throws MixedCurrencyError', () => {
    const cart = cartReduce(emptyCart(), {
      type: 'addLine',
      variantId: 'variant-a',
      qty: 1,
      price: usdPrice(1000n),
    })

    expect(() =>
      cartReduce(cart, {
        type: 'addLine',
        variantId: 'variant-b',
        qty: 1,
        price: eurPrice(1000n),
      }),
    ).toThrow(MixedCurrencyError)
  })

  it('refuses more of a product than the database can hold', () => {
    const add = (qty: number) => ({ type: 'addLine' as const, variantId: 'variant-a', qty, price: usdPrice(1n) })
    const cart = cartReduce(emptyCart(), add(2_147_483_647))
    expect(() => cartReduce(cart, add(1))).toThrow(CartValidationError)
    expect(() => cartReduce(cart, { type: 'setQty', variantId: 'variant-a', qty: 2_147_483_648 })).toThrow(CartValidationError)
  })

  it('never mutates the input cart', () => {
    const cart = cartReduce(emptyCart(), {
      type: 'addLine',
      variantId: 'variant-a',
      qty: 1,
      price: usdPrice(1000n),
    })
    const linesBefore = cart.lines.map((line) => ({
      ...line,
      price: { ...line.price },
    }))

    const next = cartReduce(cart, {
      type: 'addLine',
      variantId: 'variant-b',
      qty: 1,
      price: usdPrice(500n),
    })

    expect(next).not.toBe(cart)
    expect(cart.lines).toEqual(linesBefore)
    expect(cart.lines).toHaveLength(1)
    expect(next.lines).toHaveLength(2)
  })
})

describe('groupByVendor', () => {
  it('splits a two-vendor cart into stable first-appearance groups', () => {
    let cart = cartReduce(emptyCart(), {
      type: 'addLine',
      variantId: 'v1',
      qty: 1,
      price: usdPrice(1000n),
      vendorId: 'seller-a',
    })
    cart = cartReduce(cart, {
      type: 'addLine',
      variantId: 'v2',
      qty: 2,
      price: usdPrice(500n),
      vendorId: 'seller-b',
    })
    cart = cartReduce(cart, {
      type: 'addLine',
      variantId: 'v3',
      qty: 1,
      price: usdPrice(300n),
      vendorId: 'seller-a',
    })

    const groups = groupByVendor(cart)
    expect(groups).toHaveLength(2)
    expect(groups[0]?.vendorId).toBe('seller-a')
    expect(groups[0]?.lines).toHaveLength(2)
    expect(groups[0]?.subtotal).toBe(1300n)
    expect(groups[1]?.vendorId).toBe('seller-b')
    expect(groups[1]?.lines).toHaveLength(1)
    expect(groups[1]?.subtotal).toBe(1000n)
  })

  it('groups all-null vendor lines into a single group', () => {
    let cart = cartReduce(emptyCart(), {
      type: 'addLine',
      variantId: 'v1',
      qty: 1,
      price: usdPrice(1000n),
    })
    cart = cartReduce(cart, {
      type: 'addLine',
      variantId: 'v2',
      qty: 1,
      price: usdPrice(2000n),
    })

    const groups = groupByVendor(cart)
    expect(groups).toHaveLength(1)
    expect(groups[0]?.vendorId).toBeNull()
    expect(groups[0]?.lines).toHaveLength(2)
    expect(groups[0]?.subtotal).toBe(3000n)
  })
})
