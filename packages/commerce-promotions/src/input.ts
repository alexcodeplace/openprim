import { invalid, isPromoValidationError } from './errors.js'
import type { CheckPromoInput, DiscountableCart, DiscountLine, PromoEligibility, PromoScope, PromotionDefinition, PromotionOwner, PromotionTarget } from './types.js'
import { hundredths } from './percent.js'
import { assertPromoShape } from './validate.js'

export const MAX_MINOR = 9_223_372_036_854_775_807n
const encoder = new TextEncoder()
export function object(value: unknown, field: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(field)
}
function text(value: unknown, field: string, max = 200): string {
  if (typeof value !== 'string' || !value.length || value.length > max || value.trim() !== value || /[\x00-\x1f\x7f]/.test(value)) invalid(field)
  return value
}
export function opaque(value: unknown, field: string): string {
  const result = text(value, field, 128)
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(result)) invalid(field)
  return result
}
export function uuid(value: unknown, field: string): string {
  const result = text(value, field, 36)
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(result)) invalid(field)
  return result.toLowerCase()
}
export function integer(value: unknown, field: string, max = 2_147_483_647): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > max) invalid(field)
  return value
}
function amount(value: unknown, field: string): bigint {
  if (typeof value !== 'bigint' || value < 0n || value > MAX_MINOR) invalid(field)
  return value
}
function currency(value: unknown): string {
  const result = text(value, 'currency', 3)
  if (!/^[A-Z]{3}$/.test(result)) invalid('currency')
  return result
}
export function flag(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') invalid(field)
  return value
}
function date(value: unknown, field: string): Date {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) invalid(field)
  return new Date(value.getTime())
}
function nullableIdentity(value: unknown, field: string): string | null {
  return value === null ? null : text(value, field)
}
export function owner(value: PromotionOwner): PromotionOwner {
  object(value, 'owner')
  return { vendorId: nullableIdentity(value.vendorId, 'vendorId') }
}
export function promotionTarget(value: PromotionTarget): PromotionTarget {
  return { ...owner(value), promoId: uuid(value.promoId, 'promoId') }
}
function code(value: unknown): string {
  const result = text(value, 'code', 64)
  if (!/^[A-Z0-9_-]+$/.test(result)) invalid('code')
  return result
}
function strings(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.length > 256) invalid(field)
  const result = Array.from(value, item => text(item, field))
  if (new Set(result).size !== result.length) invalid(field)
  return result.sort()
}
function scope(value: unknown): PromoScope {
  object(value, 'scope')
  switch (value.kind) {
    case 'all': return { kind: 'all' }
    case 'products': return { kind: 'products', ids: strings(value.ids, 'scope.ids') }
    case 'categories': return { kind: 'categories', ids: strings(value.ids, 'scope.ids') }
    case 'tags': return { kind: 'tags', tags: strings(value.tags, 'scope.tags') }
    case 'vendor': return { kind: 'vendor', vendorId: text(value.vendorId, 'scope.vendorId') }
    default: return invalid('scope.kind')
  }
}
function eligibility(value: unknown): PromoEligibility {
  object(value, 'eligibility')
  const result: PromoEligibility = {}
  for (const field of ['firstPurchaseOnly', 'membersOnly', 'allowlistOnly'] as const) {
    if (value[field] !== undefined) result[field] = flag(value[field], `eligibility.${field}`)
  }
  return result
}
/** As the table has it. These names are in the saved hash of a promotion, too, so that a repeated `createPromotion` finds it. */
export type SavedDefinition = Omit<PromotionDefinition, 'percent'> & { valueBps?: number }

export function definition(value: PromotionDefinition): SavedDefinition {
  object(value, 'definition')
  const { percent } = value
  if (!['percentage', 'fixed', 'bogo'].includes(value.kind)) invalid('kind')
  const result: SavedDefinition = { code: code(value.code), kind: value.kind, scope: scope(value.scope),
    eligibility: eligibility(value.eligibility), active: flag(value.active, 'active') }
  if (percent !== undefined) result.valueBps = hundredths(percent) ?? invalid('percent')
  for (const key of ['valueAmount', 'maxDiscountAmount', 'minOrderAmount', 'maxOrderAmount'] as const) {
    if (value[key] !== undefined) result[key] = amount(value[key], key)
  }
  if (value.currency !== undefined) result.currency = currency(value.currency)
  if (value.bogo !== undefined) {
    object(value.bogo, 'bogo')
    result.bogo = { buyQty: integer(value.bogo.buyQty, 'bogo.buyQty'), getQty: integer(value.bogo.getQty, 'bogo.getQty') }
  }
  for (const key of ['maxUses', 'perUserCap'] as const) {
    if (value[key] !== undefined) result[key] = integer(value[key], key)
  }
  for (const key of ['startsAt', 'endsAt'] as const) {
    if (value[key] !== undefined) result[key] = date(value[key], key)
  }
  if (result.startsAt && result.endsAt && result.endsAt <= result.startsAt) invalid('endsAt')
  if (result.eligibility.firstPurchaseOnly && result.perUserCap !== 1) invalid('perUserCap')
  try { assertPromoShape({ ...result, percent }) }
  catch (error) { if (isPromoValidationError(error)) invalid(error.field); throw error }
  return result
}
export function recipients(value: readonly string[] = [], policy: SavedDefinition): string[] {
  const result = strings(value, 'recipientUserIds')
  if (result.length && !policy.eligibility.allowlistOnly) invalid('recipientUserIds')
  return result
}
function line(value: DiscountLine): DiscountLine {
  object(value, 'cart.line')
  const result: DiscountLine = { lineId: text(value.lineId, 'lineId', 128), unitPrice: amount(value.unitPrice, 'unitPrice'),
    qty: integer(value.qty, 'qty'), vendorId: nullableIdentity(value.vendorId, 'line.vendorId') }
  if (value.productId !== undefined) result.productId = text(value.productId, 'productId')
  if (value.categoryIds !== undefined) result.categoryIds = strings(value.categoryIds, 'categoryIds')
  if (value.tags !== undefined) result.tags = strings(value.tags, 'tags')
  return result
}
function cart(value: DiscountableCart): DiscountableCart {
  object(value, 'cart')
  if (!Array.isArray(value.lines) || value.lines.length > 256) invalid('cart.lines')
  // An empty cart has no currency yet.
  const cartCurrency = value.lines.length === 0 ? '' : currency(value.currency)
  const lines: DiscountLine[] = []
  let bytes = encoder.encode(JSON.stringify({ currency: cartCurrency, lines: [] })).byteLength
  for (const source of value.lines) {
    const copied = line(source)
    bytes += encoder.encode(JSON.stringify(copied, (_key, item: unknown) => typeof item === 'bigint' ? item.toString() : item)).byteLength + (lines.length ? 1 : 0)
    if (bytes > 262_144) invalid('cart')
    lines.push(copied)
  }
  const result = { currency: cartCurrency, lines }
  if (new Set(result.lines.map(item => item.lineId)).size !== result.lines.length) invalid('lineId')
  amount(result.lines.reduce((sum, item) => sum + item.unitPrice * BigInt(item.qty), 0n), 'cart.total')
  return result
}
/** Copies the question, so that nobody changes it while the database answers. */
export function question(value: CheckPromoInput): Required<Pick<CheckPromoInput, 'userId' | 'vendorId' | 'cart' | 'isFirstPurchase' | 'isMember'>> & { code: string } {
  object(value, 'input')
  return {
    code: typeof value.code === 'string' ? value.code.trim() : '', vendorId: value.vendorId == null ? null : text(value.vendorId, 'vendorId'),
    userId: nullableIdentity(value.userId, 'userId'), cart: cart(value.cart),
    isFirstPurchase: value.isFirstPurchase === true, isMember: value.isMember === true,
  }
}
/** All callers supply already-whitelisted, bounded shapes with a stable field order. */
export async function hash(value: unknown): Promise<string> {
  const source = JSON.stringify(value, (_key, item: unknown) => typeof item === 'bigint' ? item.toString() : item)
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(source))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}
