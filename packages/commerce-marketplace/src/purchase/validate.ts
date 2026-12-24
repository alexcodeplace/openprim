import type { Address } from '@openprim/commerce-fulfillment'
import type { ManualShipmentCommand, ShipmentRequester } from '../manual.js'
import type { OrderPaymentEvidence, OrderRefundEvidence } from '@openprim/commerce-orders/finance'
import type { Actor } from '@openprim/util/actor'
import { type Caller, callerOf } from '../caller.js'
import type { PreparePurchaseInput, PurchaseAttributionFacts, PurchaseChange, PurchaseOutcome } from './types.js'
import { readCursor } from '../cursor.js'
import { invalid } from './errors.js'

export const MAX_MINOR = 9_223_372_036_854_775_807n
export const MAX_CASH = BigInt(Number.MAX_SAFE_INTEGER)
const encoder = new TextEncoder()
export function object(value: unknown, field: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(field)
}
export function text(value: unknown, field: string, max = 200, empty = false): string {
  if (typeof value !== 'string' || (!empty && value.length === 0) || value.length > max || value.trim() !== value
    || /[\x00-\x1f\x7f\ud800-\udfff]/u.test(value)) invalid(field)
  return value
}
export function id(value: unknown, field: string, max = 128): string {
  const result = text(value, field, max)
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(result)) invalid(field)
  return result
}
export function uuid(value: unknown, field: string): string {
  const result = text(value, field, 36)
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(result)) invalid(field)
  return result.toLowerCase()
}
export function integer(value: unknown, field: string, max: number, min = 1): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) invalid(field)
  return value
}
export function money(value: unknown, field: string, positive = false): bigint {
  if (typeof value !== 'bigint' || value < (positive ? 1n : 0n) || value > MAX_MINOR) invalid(field)
  return value
}
export function currency(value: unknown): string {
  const result = text(value, 'currency', 3)
  if (!/^[A-Z]{3}$/.test(result)) invalid('currency')
  return result
}
export function country(value: unknown): string {
  const result = text(value, 'country', 2)
  if (!/^[A-Z]{2}$/.test(result)) invalid('country')
  return result
}
export function flag(value: unknown, field: string): boolean { if (typeof value !== 'boolean') invalid(field); return value }
export function choice<T extends string>(value: unknown, choices: readonly T[], field: string): T {
  if (typeof value !== 'string' || !choices.includes(value as T)) invalid(field)
  return value as T
}
export function date(value: unknown, field: string): Date {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime()) || value.getUTCFullYear() < 1 || value.getUTCFullYear() > 9999) invalid(field)
  return new Date(value.getTime())
}
export function array(value: unknown, field: string, max: number, min = 0): unknown[] {
  if (!Array.isArray(value) || value.length < min || value.length > max) invalid(field)
  return Array.from(value)
}
export function unique(values: readonly string[], field: string): void { if (new Set(values).size !== values.length) invalid(field) }
export function address(value: unknown): Address {
  object(value, 'address')
  const result: Address = { line1: text(value.line1, 'address.line1', 500), city: text(value.city, 'address.city', 200),
    postalCode: text(value.postalCode, 'address.postalCode', 32, true), country: country(value.country) }
  for (const field of ['name', 'line2', 'region'] as const) if (value[field] !== undefined) result[field] = text(value[field], `address.${field}`, 500)
  if (value.lat !== undefined || value.lon !== undefined) {
    if (typeof value.lat !== 'number' || !Number.isFinite(value.lat) || Math.abs(value.lat) > 90
      || typeof value.lon !== 'number' || !Number.isFinite(value.lon) || Math.abs(value.lon) > 180) invalid('address.coordinates')
    result.lat = value.lat; result.lon = value.lon
  }
  return result
}
export function actor(value: Actor): Caller {
  object(value, 'actor')
  return callerOf(value, 'orders.manage', uuid)
}
/** The buyer, who acts for themselves. */
export function buyer(value: Actor): { userId: string } { return { userId: uuid(actor(value).userId, 'actor.userId') } }
export function request(value: PreparePurchaseInput): PreparePurchaseInput {
  object(value, 'input')
  const lines = array(value.lines, 'lines', 64, 1).map(item => {
    object(item, 'line')
    return { variantId: uuid(item.variantId, 'variantId'), quantity: integer(item.quantity, 'quantity', 2_147_483_647) }
  })
  unique(lines.map(line => line.variantId), 'variantId')
  const deliveries = array(value.deliveries, 'deliveries', 64, 1).map(item => {
    object(item, 'delivery')
    return { vendorId: uuid(item.vendorId, 'vendorId'), serviceId: id(item.serviceId, 'serviceId') }
  })
  unique(deliveries.map(item => item.vendorId), 'deliveries')
  let promotion: PreparePurchaseInput['promotion'] = null, credit: PreparePurchaseInput['credit'] = null
  if (value.promotion !== null) {
    object(value.promotion, 'promotion')
    const code = text(value.promotion.code, 'promotion.code', 64)
    if (!/^[A-Z0-9_-]+$/.test(code)) invalid('promotion.code')
    promotion = { code, vendorId: value.promotion.vendorId === null ? null : uuid(value.promotion.vendorId, 'promotion.vendorId') }
  }
  if (value.credit !== null) {
    object(value.credit, 'credit')
    credit = { accountId: uuid(value.credit.accountId, 'accountId'), amountMinor: money(value.credit.amountMinor, 'credit.amountMinor', true) }
  }
  return { operationId: id(value.operationId, 'operationId'), market: id(value.market, 'market', 64), lines,
    destinationCountry: country(value.destinationCountry), address: value.address === null ? null : address(value.address), deliveries, promotion, credit }
}
export function attribution(value: PurchaseAttributionFacts): PurchaseAttributionFacts {
  object(value, 'attribution')
  const visitorRef = text(value.visitorRef, 'visitorRef', 256)
  if (!/^[A-Za-z0-9_-]{22,256}$/.test(visitorRef)) invalid('visitorRef')
  const receipts = array(value.receipts, 'receipts', 32).map(item => {
    object(item, 'receipt')
    return { programKey: id(item.programKey, 'programKey', 64), receiptId: uuid(item.receiptId, 'receiptId') }
  })
  unique(receipts.map(item => item.programKey), 'receipts')
  return { visitorRef, receipts }
}
export function payment(value: OrderPaymentEvidence): OrderPaymentEvidence {
  object(value, 'payment')
  if (value.kind === 'account') return { kind: 'account', currency: currency(value.currency) }
  if (value.kind !== 'provider') invalid('payment.kind')
  const amountMinor = money(value.amountMinor, 'amountMinor')
  if (amountMinor > MAX_CASH) invalid('amountMinor')
  return { kind: 'provider', provider: text(value.provider, 'provider', 80), providerRef: text(value.providerRef, 'providerRef'),
    amountMinor, currency: currency(value.currency), settledAt: date(value.settledAt, 'settledAt') }
}
export function outcome(value: PurchaseOutcome): PurchaseOutcome {
  object(value, 'outcome')
  switch (value.kind) {
    case 'paid': return { kind: 'paid', evidence: payment(value.evidence) }
    case 'unknown': return { kind: 'unknown' }
    case 'pending': return { kind: 'pending', provider: text(value.provider, 'provider', 80), providerRef: text(value.providerRef, 'providerRef'),
      amountMinor: money(value.amountMinor, 'amountMinor', true), currency: currency(value.currency) }
    case 'cancelled': {
      const code = id(value.code, 'code', 100)
      if (value.source === 'provider') return { kind: 'cancelled', source: 'provider', provider: text(value.provider, 'provider', 80), code }
      if (value.source === 'account') return { kind: 'cancelled', source: 'account', code }
      return invalid('outcome.source')
    }
    default: return invalid('outcome.kind')
  }
}
export function refundEvidence(value: OrderRefundEvidence): OrderRefundEvidence {
  object(value, 'evidence')
  switch (value.kind) {
    case 'account': case 'pending': case 'unknown': return { kind: value.kind }
    case 'refunded': return { kind: 'refunded', provider: text(value.provider, 'provider', 80), providerRef: text(value.providerRef, 'providerRef'), amountMinor: money(value.amountMinor, 'amountMinor'), currency: currency(value.currency) }
    case 'definite_failure': return { kind: 'definite_failure', provider: text(value.provider, 'provider', 80), code: id(value.code, 'code', 100),
      ...(value.providerRef === undefined ? {} : { providerRef: text(value.providerRef, 'providerRef') }) }
    default: return invalid('evidence.kind')
  }
}
/** Null and nothing are the first page. */
export function cursor(value: string | null | undefined): { createdAt: Date; id: string } | undefined {
  return value === undefined || value === null ? undefined : readCursor(value) ?? invalid('cursor')
}
export function change(value: PurchaseChange): PurchaseChange {
  object(value, 'event')
  switch (value.kind) {
    case 'paid': return { kind: 'paid' }
    case 'refund': return { kind: 'refund', refundId: uuid(value.refundId, 'refundId') }
    case 'shipment': return { kind: 'shipment', shipmentId: uuid(value.shipmentId, 'shipmentId'), operationId: id(value.operationId, 'operationId') }
    default: return invalid('event.kind')
  }
}
export function shipmentActor(value: unknown): ShipmentRequester {
  object(value, 'actor')
  if ('guestEmail' in value) {
    if (value.userId !== undefined || value.vendorId !== undefined || value.capabilities !== undefined) invalid('actor')
    return { guestEmail: text(value.guestEmail, 'guestEmail', 320) }
  }
  const caller = actor(value as unknown as Actor)
  return { ...caller, ...(value.vendorId === undefined ? {} : { vendorId: uuid(value.vendorId, 'actor.vendorId') }) }
}
export function shipmentCommand(value: ManualShipmentCommand): ManualShipmentCommand {
  object(value, 'command')
  switch (value.kind) {
    case 'dispatch': return { kind: 'dispatch', ...(value.trackingNumber === undefined ? {} : { trackingNumber: text(value.trackingNumber, 'trackingNumber', 256) }),
      ...(value.carrierName === undefined ? {} : { carrierName: text(value.carrierName, 'carrierName', 128) }) }
    case 'delivery-reported': case 'delivery-failed': case 'pickup-ready': case 'confirm-receipt': case 'cancel': return { kind: value.kind }
    case 'pickup-collected': return { kind: 'pickup-collected', token: text(value.token, 'token', 128) }
    default: return invalid('command.kind')
  }
}
export function serialize(value: unknown): string {
  const serialized = JSON.stringify(value, (_key, item: unknown) => typeof item === 'bigint' ? item.toString() : item)
  if (typeof serialized !== 'string' || serialized.length > 262144) invalid('snapshotSize')
  return serialized
}
export async function hash(value: unknown): Promise<string> {
  const data = encoder.encode(serialize(value))
  if (data.byteLength > 262144) invalid('snapshotSize')
  const digest = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}
