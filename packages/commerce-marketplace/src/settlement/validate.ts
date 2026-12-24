import type { Actor } from '@openprim/util/actor'
import type { Address } from '@openprim/commerce-fulfillment'
import { quoteShipping, isShippingQuoteError, type ShippingService } from '@openprim/commerce-fulfillment/shipping'
import { type Caller, callerOf } from '../caller.js'
import { UUID_RE } from '../types.js'
import { invalid, SellerSettlementError } from './errors.js'
import type { ConfigureSellerTermsInput, ReviewSellerInput, SellerShippingInput, SellerSettlementRule, SellerCursor } from './types.js'

const MAX_MINOR = 9_223_372_036_854_775_807n
const encoder = new TextEncoder()
export function object(value: unknown, field: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(field)
}
export function text(value: unknown, field: string, max = 512, empty = false): string {
  if (typeof value !== 'string' || value.length > max || (!empty && !value.length) || value.trim() !== value
    || /[\x00-\x1f\x7f\ud800-\udfff]/u.test(value)) invalid(field)
  return value
}
export function uuid(value: unknown, field: string): string {
  if (typeof value !== 'string' || !UUID_RE.test(value)) invalid(field)
  return value.toLowerCase()
}
export function id(value: unknown, field: string): string {
  const result = text(value, field, 128)
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(result)) invalid(field)
  return result
}
export function integer(value: unknown, field: string, maximum: number, minimum = 0): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > maximum) invalid(field)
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
/** A person, such as the owner of a shop. */
export function actor(value: Actor): Caller {
  object(value, 'actor')
  return callerOf({ ...value, userId: uuid(value.userId, 'actor.userId') }, 'vendors.manage', uuid)
}
/** Somebody with `vendors.manage`, or the system. */
export function admin(value: Actor): Caller {
  object(value, 'actor')
  const result = callerOf(value, 'vendors.manage', uuid)
  if (!result.isAdmin) throw new SellerSettlementError('SELLER_FORBIDDEN')
  return result
}
/** A person with `vendors.manage`, whose ID is saved with what they decide. */
export function staff(value: Actor): Caller {
  const result = admin(value)
  return { ...result, userId: uuid(result.userId, 'actor.userId') }
}
export function date(value: unknown, field: string): Date {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime()) || value.getUTCFullYear() < 1 || value.getUTCFullYear() > 9999) invalid(field)
  return new Date(value.getTime())
}
export function cursor(value: SellerCursor | undefined): SellerCursor | undefined {
  if (value === undefined) return undefined
  object(value, 'cursor')
  return { createdAt: date(value.createdAt, 'cursor.createdAt'), id: uuid(value.id, 'cursor.id') }
}
export function address(value: unknown): Address {
  object(value, 'origin')
  const result: Address = { line1: text(value.line1, 'origin.line1', 500), city: text(value.city, 'origin.city', 200),
    postalCode: text(value.postalCode, 'origin.postalCode', 32, true), country: country(value.country) }
  for (const field of ['name', 'line2', 'region'] as const) {
    if (value[field] !== undefined) result[field] = text(value[field], `origin.${field}`, 500)
  }
  if (value.lat !== undefined || value.lon !== undefined) {
    if (typeof value.lat !== 'number' || !Number.isFinite(value.lat) || Math.abs(value.lat) > 90
      || typeof value.lon !== 'number' || !Number.isFinite(value.lon) || Math.abs(value.lon) > 180) invalid('origin.coordinates')
    result.lat = value.lat; result.lon = value.lon
  }
  return result
}
function service(value: unknown): Omit<ShippingService, 'vendorId'> {
  object(value, 'services')
  if (value.method !== 'delivery' && value.method !== 'pickup') invalid('service.method')
  if (value.priceMode !== 'inclusive' && value.priceMode !== 'exclusive') invalid('service.priceMode')
  if (!Array.isArray(value.countries) || !value.countries.length || value.countries.length > 249) invalid('service.countries')
  const countries = Array.from(value.countries, country)
  if (new Set(countries).size !== countries.length) invalid('service.countries')
  const result: Omit<ShippingService, 'vendorId'> = { id: id(value.id, 'service.id'), method: value.method, currency: currency(value.currency),
    priceMode: value.priceMode, amountMinor: money(value.amountMinor, 'service.amountMinor'),
    freeThresholdMinor: value.freeThresholdMinor === null ? null : money(value.freeThresholdMinor, 'service.freeThresholdMinor'), countries: countries.sort() }
  if (result.method === 'pickup') result.pickupLocationId = id(value.pickupLocationId, 'service.pickupLocationId')
  else if (value.pickupLocationId !== undefined) invalid('service.pickupLocationId')
  return result
}
export function shipping(value: SellerShippingInput): SellerShippingInput {
  object(value, 'shipping')
  if (!Array.isArray(value.services) || !value.services.length || value.services.length > 64) invalid('services')
  const services = Array.from(value.services, service).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  if (new Set(services.map(item => item.id)).size !== services.length) invalid('services')
  const origin = address(value.origin)
  if (services.some(item => item.method === 'pickup' && !item.countries.includes(origin.country))) invalid('service.countries')
  return { origin, services }
}
/** The existing shipping owner remains the authority for supported native service behavior. */
export function ownedServices(input: SellerShippingInput, vendorId: string): ShippingService[] {
  const services = input.services.map(item => ({ ...item, countries: [...item.countries], vendorId }))
  try {
    for (const selected of services) quoteShipping({ currency: selected.currency, groups: [{ id: 'profile-check', vendorId,
      qualifyingSubtotalMinor: 0n, selectedServiceId: selected.id, destinationCountry: selected.countries[0]!, services }] })
  } catch (error) {
    if (isShippingQuoteError(error)) invalid(error.field)
    throw error
  }
  return services
}
export function rule(value: SellerSettlementRule): SellerSettlementRule {
  object(value, 'rules')
  if (value.withdrawalAnchor !== 'paid' && value.withdrawalAnchor !== 'confirmed') invalid('rules.withdrawalAnchor')
  return { currency: currency(value.currency), holdSeconds: integer(value.holdSeconds, 'rules.holdSeconds', 315360000),
    withdrawalAnchor: value.withdrawalAnchor, withdrawalDelaySeconds: integer(value.withdrawalDelaySeconds, 'rules.withdrawalDelaySeconds', 315360000),
    minimumPayoutMinor: money(value.minimumPayoutMinor, 'rules.minimumPayoutMinor', true) }
}
export function terms(value: ConfigureSellerTermsInput): ConfigureSellerTermsInput {
  object(value, 'input')
  if (!Array.isArray(value.rules) || !value.rules.length || value.rules.length > 32) invalid('rules')
  const rules = Array.from(value.rules, rule).sort((a, b) => a.currency.localeCompare(b.currency))
  if (new Set(rules.map(item => item.currency)).size !== rules.length) invalid('rules')
  return { vendorId: uuid(value.vendorId, 'vendorId'), operationId: id(value.operationId, 'operationId'),
    merchandiseFeeBasisPoints: integer(value.merchandiseFeeBasisPoints, 'merchandiseFeeBasisPoints', 10000),
    shippingFeeBasisPoints: integer(value.shippingFeeBasisPoints, 'shippingFeeBasisPoints', 10000), rules }
}
export function review(value: ReviewSellerInput): ReviewSellerInput {
  object(value, 'input')
  if (value.action !== 'approve' && value.action !== 'suspend') invalid('action')
  return { vendorId: uuid(value.vendorId, 'vendorId'), operationId: id(value.operationId, 'operationId'), action: value.action, reason: text(value.reason, 'reason', 500) }
}
export function serialize(value: unknown): string {
  const result = JSON.stringify(value, (_key, item: unknown) => typeof item === 'bigint' ? item.toString() : item)
  if (typeof result !== 'string') invalid('snapshot')
  return result
}
export async function hash(value: unknown): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(serialize(value))))
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
}
/** Advisory collisions serialize harmlessly; actual vendor-owner uniqueness stays in the database. */
export async function applicationLock(ownerUserId: string): Promise<bigint> {
  const bytes = await crypto.subtle.digest('SHA-256', encoder.encode(serialize(['seller-application-v1', ownerUserId])))
  return new DataView(bytes).getBigInt64(0)
}
export function sellerAccountPurpose(vendorId: string): string { return `seller:${uuid(vendorId, 'vendorId')}` }
