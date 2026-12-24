import { system } from '@openprim/util/actor'
import { managesOrders } from '../permission.js'
import type { OrderActor } from '../types.js'
import type { TaxRateEvidence } from '@openprim/tax/line-pricing'
import type { BindOrderFinanceInput, OrderAccountFunding, OrderFinanceItemInput, OrderPaymentEvidence,
  OrderRefundEvidence, RequestOrderRefundInput } from './types.js'
import { readCursor } from '../cursor.js'
import { invalid } from './errors.js'

export const MAX_MINOR = 9_223_372_036_854_775_807n
export const MAX_CASH = BigInt(Number.MAX_SAFE_INTEGER)
const encoder = new TextEncoder()
export function object(value: unknown, field: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(field)
}
export function text(value: unknown, field: string, max = 200): string {
  if (typeof value !== 'string' || !value.length || value.length > max || value.trim() !== value
    || /[\x00-\x1f\x7f\ud800-\udfff]/u.test(value)) invalid(field)
  return value
}
export function id(value: unknown, field: string, max = 128): string {
  const result = text(value, field, max)
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:%-]*$/.test(result)) invalid(field)
  return result
}
export function uuid(value: unknown, field: string): string {
  const result = text(value, field, 36)
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(result)) invalid(field)
  return result.toLowerCase()
}
export function amount(value: unknown, field: string, positive = false): bigint {
  if (typeof value !== 'bigint' || value < (positive ? 1n : 0n) || value > MAX_MINOR) invalid(field)
  return value
}
export function cash(value: unknown, field: string): bigint {
  const result = amount(value, field)
  if (result > MAX_CASH) invalid(field)
  return result
}
export function currency(value: unknown): string {
  const result = text(value, 'currency', 3)
  if (!/^[A-Z]{3}$/.test(result)) invalid('currency')
  return result
}
export function integer(value: unknown, field: string, maximum: number, minimum = 1): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > maximum) invalid(field)
  return value
}
export function date(value: unknown, field: string): Date {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime()) || value.getUTCFullYear() < 1 || value.getUTCFullYear() > 9999) invalid(field)
  return new Date(value.getTime())
}
/** Its fields and their order are part of the saved hash of a refund, so they stay. The system has no ID there. */
export type Caller = { userId: string | undefined; vendorId: string | undefined; isAdmin: boolean }
export function actor(value: OrderActor): Caller {
  object(value, 'actor')
  const isAdmin = managesOrders(value)
  return { userId: isAdmin && value.userId === system.userId ? undefined : uuid(value.userId, 'actor.userId'),
    vendorId: value.vendorId === undefined ? undefined : text(value.vendorId, 'actor.vendorId'), isAdmin }
}
export function evidenceRate(value: TaxRateEvidence): TaxRateEvidence {
  object(value, 'rate')
  return { basisPoints: integer(value.basisPoints, 'rate.basisPoints', 1_000_000, 0),
    jurisdiction: text(value.jurisdiction, 'rate.jurisdiction', 128), ruleRef: text(value.ruleRef, 'rate.ruleRef', 256) }
}
function financeItem(value: OrderFinanceItemInput): OrderFinanceItemInput {
  object(value, 'items')
  return { id: id(value.id, 'itemId'), orderLineId: value.orderLineId === null ? null : uuid(value.orderLineId, 'orderLineId'),
    vendorId: value.vendorId === null ? null : text(value.vendorId, 'vendorId'),
    originalNetMinor: amount(value.originalNetMinor, 'originalNetMinor'), discountNetMinor: amount(value.discountNetMinor, 'discountNetMinor'),
    taxMinor: amount(value.taxMinor, 'taxMinor'), platformTaxMinor: amount(value.platformTaxMinor, 'platformTaxMinor'),
    vendorShareMinor: amount(value.vendorShareMinor, 'vendorShareMinor'), rewardBudgetMinor: amount(value.rewardBudgetMinor, 'rewardBudgetMinor'),
    rate: evidenceRate(value.rate) }
}
function credit(value: OrderAccountFunding | null): OrderAccountFunding | null {
  if (value === null) return null
  object(value, 'credit')
  return { accountId: uuid(value.accountId, 'accountId'), ownerRef: uuid(value.ownerRef, 'ownerRef'),
    reservationId: uuid(value.reservationId, 'reservationId'), amountMinor: amount(value.amountMinor, 'credit.amountMinor', true) }
}
export function binding(value: BindOrderFinanceInput): BindOrderFinanceInput {
  object(value, 'input')
  if (!Array.isArray(value.items) || value.items.length < 1 || value.items.length > 512) invalid('items')
  const items = Array.from(value.items, financeItem)
  if (new Set(items.map(item => item.id)).size !== items.length) invalid('items')
  const result = { orderId: uuid(value.orderId, 'orderId'), chargeKey: id(value.chargeKey, 'chargeKey', 200),
    provider: value.provider === null ? null : id(value.provider, 'provider', 80),
    externalMinor: cash(value.externalMinor, 'externalMinor'), credit: credit(value.credit), items }
  if ((result.externalMinor === 0n) !== (result.provider === null)) invalid('provider')
  return result
}
export function payment(value: OrderPaymentEvidence): OrderPaymentEvidence {
  object(value, 'evidence')
  switch (value.kind) {
    case 'provider': return { kind: 'provider', provider: id(value.provider, 'provider', 80), providerRef: text(value.providerRef, 'providerRef'),
      amountMinor: cash(value.amountMinor, 'amountMinor'), currency: currency(value.currency), settledAt: date(value.settledAt, 'settledAt') }
    case 'account': return { kind: 'account', currency: currency(value.currency) }
    default: return invalid('evidence.kind')
  }
}
export function refundRequest(value: RequestOrderRefundInput): RequestOrderRefundInput {
  object(value, 'input')
  if (!Array.isArray(value.items) || value.items.length < 1 || value.items.length > 256) invalid('items')
  const items = Array.from(value.items, item => {
    object(item, 'items')
    return { itemId: id(item.itemId, 'itemId'), amountMinor: amount(item.amountMinor, 'amountMinor', true) }
  })
  if (new Set(items.map(item => item.itemId)).size !== items.length) invalid('items')
  return { orderId: uuid(value.orderId, 'orderId'), operationId: id(value.operationId, 'operationId'), items }
}
export function refundEvidence(value: OrderRefundEvidence): OrderRefundEvidence {
  object(value, 'evidence')
  switch (value.kind) {
    case 'account': case 'pending': case 'unknown': return { kind: value.kind }
    case 'refunded': return { kind: 'refunded', provider: id(value.provider, 'provider', 80), providerRef: text(value.providerRef, 'providerRef'),
      amountMinor: cash(value.amountMinor, 'amountMinor'), currency: currency(value.currency) }
    case 'definite_failure': return { kind: 'definite_failure', provider: id(value.provider, 'provider', 80), code: id(value.code, 'code', 100),
      ...(value.providerRef === undefined ? {} : { providerRef: text(value.providerRef, 'providerRef') }) }
    default: return invalid('evidence.kind')
  }
}
/** Null and nothing are the first page. */
export function cursor(value: string | null | undefined): { createdAt: Date; id: string } | undefined {
  return value === undefined || value === null ? undefined : readCursor(value) ?? invalid('cursor')
}
/** Each input is already a bounded copied shape with an explicit stable field order. */
export async function hash(value: unknown): Promise<string> {
  const source = JSON.stringify(value, (_key, item: unknown) => typeof item === 'bigint' ? item.toString() : item)
  if (typeof source !== 'string') invalid('snapshot')
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(source))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}
