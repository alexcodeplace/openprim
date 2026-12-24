import { CheckoutValidationError } from './errors.js'
import type { CheckoutInput } from './types.js'

const encoder = new TextEncoder()
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const CURRENCY_RE = /^[A-Z]{3}$/
const MAX_MINOR = 9_223_372_036_854_775_807n

type PriceMode = 'inclusive' | 'exclusive'
export type CopiedCheckoutInput = Omit<CheckoutInput, 'promoCode' | 'delivery' | 'isMember'> & {
  priceMode: PriceMode
  promoCode: string | null
  delivery: Record<string, string>
  isMember: boolean
}

function validMode(value: unknown): value is PriceMode {
  return value === 'inclusive' || value === 'exclusive'
}

/** An empty field of a form is no code. */
function promoCode(value: unknown): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string' || value.length > 200 || /[\x00-\x1f\x7f]/.test(value)) throw new CheckoutValidationError('INVALID_INPUT')
  return value.trim() || null
}

/** In the order of the names, so that the same choice is the same request. */
function delivery(value: unknown): Record<string, string> {
  if (value === undefined || value === null) return {}
  if (typeof value !== 'object' || Array.isArray(value)) throw new CheckoutValidationError('INVALID_INPUT')
  const fields = Object.entries(value)
  if (fields.length > 50 || fields.some(([name, text]) => name.length > 100 || typeof text !== 'string' || text.length > 1000)) {
    throw new CheckoutValidationError('INVALID_INPUT')
  }
  return Object.fromEntries(fields.sort(([a], [b]) => (a < b ? -1 : 1))) as Record<string, string>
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
  if (input.total !== undefined && typeof input.total !== 'bigint') throw new CheckoutValidationError('INVALID_INPUT')
  // An order has one, so prices with and without tax can't be in one cart.
  const { priceMode } = lines[0]!.price
  if (lines.some((line) => line.price.priceMode !== priceMode)) throw new CheckoutValidationError('INVALID_INPUT')
  return {
    idempotencyKey: input.idempotencyKey,
    buyerRef: { userId: input.buyerRef.userId.toLowerCase() },
    currency: input.currency, priceMode, buyerCountry: input.buyerCountry,
    promoCode: promoCode(input.promoCode), delivery: delivery(input.delivery), isMember: input.isMember === true,
    ...(input.total === undefined ? {} : { total: input.total }),
    cart: { id: 'checkout-request', currency: cart.currency, lines,
      subtotal: lines.reduce((sum, line) => sum + line.price.amount * BigInt(line.qty), 0n) },
  }
}

/**
 * Versioned fixed-order tuple, not JSON serialization of an arbitrary caller object. A request without a code and a choice of shipping
 * has the hash that it always had.
 */
export async function checkoutRequestHash(input: CopiedCheckoutInput): Promise<string> {
  const bytes = encoder.encode(JSON.stringify([
    1, input.buyerRef.userId, input.currency, input.priceMode, input.buyerCountry,
    input.cart.currency, input.cart.lines.map(line => [
      line.variantId, line.qty, line.price.amount.toString(), line.price.currency, line.price.priceMode,
    ]),
    ...(input.promoCode === null && Object.keys(input.delivery).length === 0 ? [] : [input.promoCode, Object.entries(input.delivery)]),
  ]))
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('')
}
