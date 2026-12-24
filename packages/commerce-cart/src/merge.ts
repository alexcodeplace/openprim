import { MixedCurrencyError } from './errors.js'
import { MAX_QTY, subtotalOf } from './reduce.js'
import type { Cart } from './types.js'

/** The user keeps the prices of what they had. */
export function mergeCarts(user: Cart, guest: Cart): Cart {
  if (guest.lines.length === 0) return user
  if (user.lines.length > 0 && user.currency !== guest.currency) throw new MixedCurrencyError(user.currency, guest.currency)
  const more = new Map(guest.lines.map((line) => [line.variantId, line]))
  const lines = user.lines.map((line) => {
    const same = more.get(line.variantId)
    more.delete(line.variantId)
    return same ? { ...line, qty: Math.min(line.qty + same.qty, MAX_QTY) } : line
  })
  lines.push(...more.values())
  return { id: user.id, currency: guest.currency, lines, subtotal: subtotalOf(lines) }
}
