import { OrderValidationError } from './errors.js'
import { assertUuid, type BuyerRef, type NewOrder, type NewOrderLine, type NewVendorSplit } from './types.js'

const MAX_MINOR = 9_223_372_036_854_775_807n
function object(value: unknown, field: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new OrderValidationError(field)
}
export function text(value: unknown, field: string, max = 200): string {
  if (typeof value !== 'string' || !value.length || value.length > max || value.trim() !== value
    || /[\x00-\x1f\x7f\ud800-\udfff]/u.test(value)) throw new OrderValidationError(field)
  return value
}
function currency(value: unknown): string {
  const code = text(value, 'currency', 3)
  if (!/^[A-Z]{3}$/.test(code)) throw new OrderValidationError('currency')
  return code
}
export function orderAmount(value: unknown, field: string): bigint {
  if (typeof value !== 'bigint' || value < 0n || value > MAX_MINOR) throw new OrderValidationError(field)
  return value
}
function vendor(value: unknown): string | null | undefined {
  if (value === null || value === undefined) return value
  return text(value, 'vendorId')
}
/** A name is only shown, so spaces around it are no reason to refuse an order. */
function title(value: unknown): string {
  const name = typeof value === 'string' ? value.trim() : ''
  if (!name.length || name.length > 500 || /[\x00\ud800-\udfff]/u.test(name)) throw new OrderValidationError('title')
  return name
}
function evidence(value: unknown, field: string, tax: bigint | undefined): object {
  object(value, field)
  let json = ''
  try { json = JSON.stringify(value) } catch { /* a bigint or a cycle */ }
  if (tax === undefined || !json.length || json.length > 65_536) throw new OrderValidationError(field)
  return JSON.parse(json) as object
}
function buyer(value: unknown): BuyerRef {
  object(value, 'buyerRef')
  const hasUser = value.userId !== undefined && value.userId !== ''
  const hasGuest = value.guestEmail !== undefined && value.guestEmail !== ''
  if (hasUser === hasGuest) throw new OrderValidationError('buyerRef')
  if (hasUser) {
    const id = text(value.userId, 'userId', 36)
    assertUuid(id, 'userId')
    return { userId: id }
  }
  return { guestEmail: text(value.guestEmail, 'buyerRef', 320) }
}
function line(value: NewOrderLine): NewOrderLine {
  object(value, 'lines')
  const variantId = text(value.variantId, 'variantId', 36)
  assertUuid(variantId, 'variantId')
  const kind = value.kind, qty = value.qty
  if (!['physical','digital','voucher'].includes(kind)) throw new OrderValidationError('kind')
  if (!Number.isSafeInteger(qty) || qty < 1 || qty > 2_147_483_647) throw new OrderValidationError('qty')
  const copy: NewOrderLine = { variantId, kind, qty, unitPrice: orderAmount(value.unitPrice, 'unitPrice'),
    lineTotal: orderAmount(value.lineTotal, 'lineTotal'), currency: currency(value.currency), vendorId: vendor(value.vendorId) }
  if (value.title !== undefined) copy.title = title(value.title)
  if (value.paidMinor !== undefined) copy.paidMinor = orderAmount(value.paidMinor, 'paidMinor')
  if (value.taxMinor !== undefined) copy.taxMinor = orderAmount(value.taxMinor, 'taxMinor')
  if (value.taxEvidence !== undefined) copy.taxEvidence = evidence(value.taxEvidence, 'taxEvidence', copy.taxMinor)
  return copy
}
function split(value: NewVendorSplit): NewVendorSplit {
  object(value, 'splits')
  const funder = value.funder
  if (funder !== 'platform' && funder !== 'vendor') throw new OrderValidationError('funder')
  return { vendorId: vendor(value.vendorId) ?? null, amount: orderAmount(value.amount, 'amount'), funder }
}
/** Validate and own the complete request before the first database await; never retain caller arrays. */
export function copyNewOrder(value: NewOrder): NewOrder {
  object(value, 'order')
  if (!Array.isArray(value.lines) || value.lines.length < 1 || value.lines.length > 256) throw new OrderValidationError('lines')
  if (!Array.isArray(value.splits) || value.splits.length < 1 || value.splits.length > 256) throw new OrderValidationError('splits')
  const priceMode = value.priceMode
  if (priceMode !== 'inclusive' && priceMode !== 'exclusive') throw new OrderValidationError('priceMode')
  const copy: NewOrder = { idempotencyKey: text(value.idempotencyKey, 'idempotencyKey'), buyerRef: buyer(value.buyerRef),
    currency: currency(value.currency), priceMode, subtotal: orderAmount(value.subtotal, 'subtotal'),
    shipping: value.shipping === undefined ? 0n : orderAmount(value.shipping, 'shipping'),
    tax: orderAmount(value.tax, 'tax'), discount: orderAmount(value.discount, 'discount'), total: orderAmount(value.total, 'total'),
    lines: Array.from(value.lines, line), splits: Array.from(value.splits, split) }
  for (const field of ['paidMinor', 'taxMinor'] as const) {
    if (new Set(copy.lines.map((item) => item[field] === undefined)).size > 1) throw new OrderValidationError(field)
  }
  if (value.shippingTaxMinor !== undefined) copy.shippingTaxMinor = orderAmount(value.shippingTaxMinor, 'shippingTaxMinor')
  if (value.shippingTaxEvidence !== undefined) {
    copy.shippingTaxEvidence = evidence(value.shippingTaxEvidence, 'shippingTaxEvidence', copy.shippingTaxMinor)
  }
  if (value.taxRef !== undefined) copy.taxRef = text(value.taxRef, 'taxRef')
  return copy
}
