import type { Cart, CartLine, PriceSnapshot } from '@openprim/commerce-cart'
import type { ProductKind } from '@openprim/commerce-orders'
import { describe, expect, it } from 'vitest'
import type { CatalogSnapshot } from './types.js'
import { validateCheckout } from './validate.js'

function price(amount: bigint, currency = 'ILS', priceMode: PriceSnapshot['priceMode'] = 'exclusive'): PriceSnapshot {
  return { amount, currency, priceMode }
}

function line(
  variantId: string,
  qty: number,
  amount: bigint,
  priceMode: PriceSnapshot['priceMode'] = 'exclusive',
): CartLine {
  return {
    lineId: `line-${variantId}`,
    variantId,
    qty,
    price: price(amount, 'ILS', priceMode),
    vendorId: null,
  }
}

function cart(lines: CartLine[], currency = 'ILS'): Cart {
  const subtotal = lines.reduce((sum, l) => sum + l.price.amount * BigInt(l.qty), 0n)
  return { id: 'cart-1', currency, lines, subtotal }
}

function catalogFrom(
  entries: Record<string, { available: boolean; price: PriceSnapshot; title?: string; kind?: ProductKind }>,
): CatalogSnapshot {
  return new Map(
    Object.entries(entries).map(([variantId, entry]) => [
      variantId,
      { kind: entry.kind ?? 'digital', ...entry },
    ]),
  )
}

const baseInput = { currency: 'ILS' }

describe('validate-empty-cart', () => {
  it('0 lines → EMPTY_CART', () => {
    const result = validateCheckout({
      ...baseInput,
      cart: cart([]),
      catalog: catalogFrom({}),
    })
    expect(result).toEqual({ ok: false, error: 'EMPTY_CART' })
  })
})

describe('validate-stale-removed', () => {
  it('removed item → STALE_ITEMS with exact stale split', () => {
    const variantId = 'variant-missing'
    const result = validateCheckout({
      ...baseInput,
      cart: cart([line(variantId, 1, 1000n)]),
      catalog: catalogFrom({}),
    })
    expect(result).toEqual({
      ok: false,
      error: 'STALE_ITEMS',
      stale: { removed: [variantId], updated: [] },
    })
  })

  it('unavailable catalog entry → removed', () => {
    const variantId = 'variant-unavail'
    const result = validateCheckout({
      ...baseInput,
      cart: cart([line(variantId, 1, 1000n)]),
      catalog: catalogFrom({
        [variantId]: { available: false, price: price(1000n) },
      }),
    })
    expect(result).toEqual({
      ok: false,
      error: 'STALE_ITEMS',
      stale: { removed: [variantId], updated: [] },
    })
  })
})

describe('validate-stale-priced', () => {
  it('drifted price → STALE_ITEMS with exact stale split', () => {
    const variantId = 'variant-drift'
    const result = validateCheckout({
      ...baseInput,
      cart: cart([line(variantId, 1, 1000n)]),
      catalog: catalogFrom({
        [variantId]: { available: true, price: price(1200n) },
      }),
    })
    expect(result).toEqual({
      ok: false,
      error: 'STALE_ITEMS',
      stale: {
        removed: [],
        updated: [{ variantId, was: 1000n, now: 1200n }],
      },
    })
  })
})

describe('validate-currency-mismatch', () => {
  it('line currency ≠ input → CURRENCY_MISMATCH', () => {
    const usdLine = line('v1', 1, 1000n)
    usdLine.price = price(1000n, 'USD')
    const result = validateCheckout({
      ...baseInput,
      cart: cart([usdLine]),
      catalog: catalogFrom({
        v1: { available: true, price: price(1000n, 'USD') },
      }),
    })
    expect(result).toEqual({ ok: false, error: 'CURRENCY_MISMATCH' })
  })

  it('input currency ≠ cart.currency → CURRENCY_MISMATCH', () => {
    const result = validateCheckout({
      ...baseInput,
      currency: 'USD',
      cart: cart([line('v1', 1, 1000n)], 'ILS'),
      catalog: catalogFrom({
        v1: { available: true, price: price(1000n) },
      }),
    })
    expect(result).toEqual({ ok: false, error: 'CURRENCY_MISMATCH' })
  })
})

describe('a cart that can be sold', () => {
  it('fits when everything is there at the price that the buyer saw', () => {
    expect(validateCheckout({
      ...baseInput,
      cart: cart([line('v1', 2, 1000n)]),
      catalog: catalogFrom({ v1: { available: true, price: price(1000n) } }),
    })).toEqual({ ok: true })
  })
})

describe('validate-invalid-qty', () => {
  it('non-integer qty → INVALID_QTY', () => {
    const variantId = 'variant-fractional-qty'
    const cartLine = line(variantId, 1.5, 1000n)
    const result = validateCheckout({
      ...baseInput,
      cart: { id: 'cart-1', currency: 'ILS', lines: [cartLine], subtotal: 1500n },
      catalog: catalogFrom({
        [variantId]: { available: true, price: price(1000n) },
      }),
    })
    expect(result).toEqual({ ok: false, error: 'INVALID_QTY' })
  })

  it('zero qty → INVALID_QTY', () => {
    const variantId = 'variant-zero-qty'
    const result = validateCheckout({
      ...baseInput,
      cart: cart([line(variantId, 0, 1000n)]),
      catalog: catalogFrom({
        [variantId]: { available: true, price: price(1000n) },
      }),
    })
    expect(result).toEqual({ ok: false, error: 'INVALID_QTY' })
  })
})
