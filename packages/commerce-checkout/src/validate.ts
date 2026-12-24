import type { Cart, PriceSnapshot } from '@openprim/commerce-cart'
import type { CatalogSnapshot, StaleSplit } from './types.js'

export type ValidateCheckoutInput = {
  cart: Cart
  catalog: CatalogSnapshot
  currency: string
}

export type ValidateCheckoutResult =
  | { ok: true }
  | {
      ok: false
      error: 'EMPTY_CART' | 'STALE_ITEMS' | 'CURRENCY_MISMATCH' | 'INVALID_QTY'
      stale?: StaleSplit
    }

function priceSnapshotsEqual(a: PriceSnapshot, b: PriceSnapshot): boolean {
  return (
    a.amount === b.amount &&
    a.currency === b.currency &&
    a.priceMode === b.priceMode
  )
}

/** Whether the cart can be sold as it is: everything is there, and at the price that the buyer saw. */
export function validateCheckout({ cart, catalog, currency }: ValidateCheckoutInput): ValidateCheckoutResult {
  if (cart.lines.length === 0) {
    return { ok: false, error: 'EMPTY_CART' }
  }

  if (currency !== cart.currency) {
    return { ok: false, error: 'CURRENCY_MISMATCH' }
  }

  for (const line of cart.lines) {
    if (line.price.currency !== currency) {
      return { ok: false, error: 'CURRENCY_MISMATCH' }
    }
  }

  const stale: StaleSplit = { removed: [], updated: [] }

  for (const line of cart.lines) {
    const entry = catalog.get(line.variantId)
    if (entry === undefined || entry.available === false) {
      stale.removed.push(line.variantId)
      continue
    }

    if (!priceSnapshotsEqual(line.price, entry.price)) {
      stale.updated.push({
        variantId: line.variantId,
        was: line.price.amount,
        now: entry.price.amount,
      })
    }
  }

  if (stale.removed.length > 0 || stale.updated.length > 0) {
    return { ok: false, error: 'STALE_ITEMS', stale }
  }

  for (const line of cart.lines) {
    if (!Number.isInteger(line.qty) || line.qty <= 0) {
      return { ok: false, error: 'INVALID_QTY' }
    }
  }

  return { ok: true }
}
