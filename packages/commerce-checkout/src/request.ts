import { CheckoutValidationError } from './errors.js'
import type { CheckoutInput } from './types.js'

const encoder = new TextEncoder()
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const CURRENCY_RE = /^[A-Z]{3}$/
const MAX_MINOR = 9_223_372_036_854_775_807n

type PriceMode = 'inclusive' | 'exclusive'
type CopiedCheckoutInput = CheckoutInput & { priceMode: PriceMode }

function validMode(value: unknown): value is PriceMode {
  return value === 'inclusive' || value === 'exclusive'
}

/** Copy only the request's economic input before any asynchronous work. */
export function copyCheckoutInput(input: CheckoutInput): CopiedCheckoutInput {
  if (!input || typeof input !== 'object') throw new CheckoutValidationError('INVALID_INPUT')
  if (typeof input.idempotencyKey !== 'string' || input.idempotencyKey.length < 1
    || input.idempotencyKey.length > 200 || /[\s\x00-\x1f\x7f]/.test(input.idempotencyKey)) {
    throw new CheckoutValidationError('INVALID_CHARGE_KEY')
  }
  if (typeof input.buyerRef?.userId !== 'string' || !UUID_RE.test(input.buyerRef.userId)
    || typeof input.currency !== 'string' || !CURRENCY_RE.test(input.currency)
    || typeof input.buyerCountry !== 'string' || !/^[A-Z]{2}$/.test(input.buyerCountry)) throw new CheckoutValidationError('INVALID_INPUT')
  const cart = input.cart
  // The buyer's cart may be full, so don't tell them that it's empty.
  if (!cart || !Array.isArray(cart.lines)) throw new CheckoutValidationError('INVALID_INPUT')
  if (cart.lines.length === 0) throw new CheckoutValidationError('EMPTY_CART')
  if (cart.lines.length > 256 || typeof cart.currency !== 'string' || !CURRENCY_RE.test(cart.currency)) {
    throw new CheckoutValidationError('INVALID_INPUT')
  }
  const seenVariants = new Set<string>()
  const lines = Array.from(cart.lines, (line, index) => {
    if (!line || typeof line.variantId !== 'string' || !UUID_RE.test(line.variantId)) {
      throw new CheckoutValidationError('INVALID_INPUT')
    }
    if (!Number.isSafeInteger(line.qty) || line.qty < 1 || line.qty > 2_147_483_647) {
      throw new CheckoutValidationError('INVALID_QTY')
    }
    const price = line.price
    if (!price || typeof price.amount !== 'bigint' || price.amount < 0n || price.amount > MAX_MINOR
      || typeof price.currency !== 'string' || !CURRENCY_RE.test(price.currency) || !validMode(price.priceMode)) {
      throw new CheckoutValidationError('INVALID_INPUT')
    }
    const variantId = line.variantId.toLowerCase()
    if (seenVariants.has(variantId)) throw new CheckoutValidationError('INVALID_INPUT')
    seenVariants.add(variantId)
    return {
      lineId: String(index), variantId, qty: line.qty,
      price: { amount: price.amount, currency: price.currency, priceMode: price.priceMode },
      vendorId: null,
    }
  })
  // An order has one, so prices with and without tax can't be in one cart.
  const { priceMode } = lines[0]!.price
  if (lines.some((line) => line.price.priceMode !== priceMode)) throw new CheckoutValidationError('INVALID_INPUT')
  return {
    idempotencyKey: input.idempotencyKey,
    buyerRef: { userId: input.buyerRef.userId.toLowerCase() },
    currency: input.currency, priceMode, buyerCountry: input.buyerCountry,
    cart: { id: 'checkout-request', currency: cart.currency, lines,
      subtotal: lines.reduce((sum, line) => sum + line.price.amount * BigInt(line.qty), 0n) },
  }
}

/** Versioned fixed-order tuple, not JSON serialization of an arbitrary caller object. */
export async function checkoutRequestHash(input: CopiedCheckoutInput): Promise<string> {
  const bytes = encoder.encode(JSON.stringify([
    1, input.buyerRef.userId, input.currency, input.priceMode, input.buyerCountry,
    input.cart.currency, input.cart.lines.map(line => [
      line.variantId, line.qty, line.price.amount.toString(), line.price.currency, line.price.priceMode,
    ]),
  ]))
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('')
}
