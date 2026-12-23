/** Deterministic quotes from explicit, server-owned shipping service configuration. */
import type { PriceMode } from '@openprim/commerce-orders'

/** What a visitor may know. The other codes stay inside. */
const PUBLIC_SHIPPING_QUOTE: Partial<Record<string, number>> = {
  SHIPPING_INVALID_INPUT: 422,
  SHIPPING_SERVICE_UNAVAILABLE: 409,
  SHIPPING_DESTINATION_UNSUPPORTED: 422,
}

export interface ShippingService {
  id: string
  method: 'delivery' | 'pickup'
  vendorId: string | null
  currency: string
  priceMode: PriceMode
  amountMinor: bigint
  freeThresholdMinor: bigint | null
  countries: readonly string[]
  pickupLocationId?: string
}
export interface ShippingGroup {
  id: string
  vendorId: string | null
  qualifyingSubtotalMinor: bigint
  selectedServiceId: string
  destinationCountry: string
  services: readonly ShippingService[]
}
export interface ShippingQuoteLine {
  groupId: string
  vendorId: string | null
  serviceId: string
  method: 'delivery' | 'pickup'
  currency: string
  priceMode: PriceMode
  amountMinor: bigint
  pickupLocationId?: string
}
export interface ShippingQuote { currency: string; lines: ShippingQuoteLine[]; totalMinor: bigint }
export type ShippingQuoteErrorCode = 'SHIPPING_INVALID_INPUT' | 'SHIPPING_SERVICE_UNAVAILABLE' | 'SHIPPING_DESTINATION_UNSUPPORTED' | 'SHIPPING_AMOUNT_OVERFLOW'
const codes: readonly ShippingQuoteErrorCode[] = ['SHIPPING_INVALID_INPUT', 'SHIPPING_SERVICE_UNAVAILABLE', 'SHIPPING_DESTINATION_UNSUPPORTED', 'SHIPPING_AMOUNT_OVERFLOW']
export class ShippingQuoteError extends Error {
  get publicError() { return { code: this.code, status: PUBLIC_SHIPPING_QUOTE[this.code] } }
  override readonly name = 'ShippingQuoteError'
  constructor(readonly code: ShippingQuoteErrorCode, readonly field: string) { super(`${code}: ${field}`) }
}
export function isShippingQuoteError(error: unknown): error is ShippingQuoteError {
  if (!error || typeof error !== 'object') return false
  const value = error as Partial<ShippingQuoteError>
  return value.name === 'ShippingQuoteError' && codes.includes(value.code as ShippingQuoteErrorCode)
    && typeof value.message === 'string' && typeof value.field === 'string'
}
const MAX_MINOR = 9_223_372_036_854_775_807n
const ID = /^[A-Za-z0-9_-]{1,128}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
function requireValue(valid: boolean, field: string): void {
  if (!valid) throw new ShippingQuoteError('SHIPPING_INVALID_INPUT', field)
}
function id(value: unknown, field: string): void { requireValue(typeof value === 'string' && ID.test(value), field) }
function currency(value: unknown): void { requireValue(typeof value === 'string' && /^[A-Z]{3}$/.test(value), 'currency') }
function country(value: unknown): void { requireValue(typeof value === 'string' && /^[A-Z]{2}$/.test(value), 'country') }
function vendor(value: string | null): string | null {
  requireValue(value === null || (typeof value === 'string' && UUID.test(value)), 'vendorId')
  return value === null ? null : value.toLowerCase()
}
function money(value: unknown, field: string): void {
  requireValue(typeof value === 'bigint' && value >= 0n && value <= MAX_MINOR, field)
}
function validateService(service: ShippingService): void {
  requireValue(service !== null && typeof service === 'object' && !Array.isArray(service), 'service')
  id(service.id, 'service.id'); vendor(service.vendorId); currency(service.currency)
  requireValue(service.method === 'delivery' || service.method === 'pickup', 'service.method')
  requireValue(service.priceMode === 'inclusive' || service.priceMode === 'exclusive', 'service.priceMode')
  money(service.amountMinor, 'service.amountMinor')
  if (service.freeThresholdMinor !== null) money(service.freeThresholdMinor, 'service.freeThresholdMinor')
  requireValue(Array.isArray(service.countries) && service.countries.length > 0 && service.countries.length <= 249, 'service.countries')
  for (const code of service.countries) country(code)
  requireValue(new Set(service.countries).size === service.countries.length, 'service.countries')
  if (service.method === 'pickup') id(service.pickupLocationId, 'service.pickupLocationId')
  else requireValue(service.pickupLocationId === undefined, 'service.pickupLocationId')
}

/** The amount is the entered shipping price, tagged with its tax mode; this function does not calculate tax. */
export function quoteShipping(input: { currency: string; groups: readonly ShippingGroup[] }): ShippingQuote {
  requireValue(input !== null && typeof input === 'object' && !Array.isArray(input), 'input')
  currency(input.currency)
  requireValue(Array.isArray(input.groups) && input.groups.length <= 128, 'groups')
  const groupIds = new Set<string>()
  const lines: ShippingQuoteLine[] = []
  let totalMinor = 0n
  for (const group of input.groups) {
    requireValue(group !== null && typeof group === 'object' && !Array.isArray(group), 'group')
    id(group.id, 'group.id'); id(group.selectedServiceId, 'group.selectedServiceId'); country(group.destinationCountry)
    const vendorId = vendor(group.vendorId)
    requireValue(!groupIds.has(group.id), 'group.id'); groupIds.add(group.id)
    money(group.qualifyingSubtotalMinor, 'group.qualifyingSubtotalMinor')
    requireValue(Array.isArray(group.services) && group.services.length <= 64, 'group.services')
    const serviceIds = new Set<string>()
    for (const service of group.services) {
      validateService(service)
      requireValue(!serviceIds.has(service.id), 'service.id'); serviceIds.add(service.id)
    }
    const service = group.services.find(candidate => candidate.id === group.selectedServiceId)
    if (!service || service.currency !== input.currency || vendor(service.vendorId) !== vendorId) {
      throw new ShippingQuoteError('SHIPPING_SERVICE_UNAVAILABLE', 'selectedServiceId')
    }
    if (!service.countries.includes(group.destinationCountry)) throw new ShippingQuoteError('SHIPPING_DESTINATION_UNSUPPORTED', 'destinationCountry')
    const amountMinor = service.freeThresholdMinor !== null && group.qualifyingSubtotalMinor >= service.freeThresholdMinor ? 0n : service.amountMinor
    totalMinor += amountMinor
    if (totalMinor > MAX_MINOR) throw new ShippingQuoteError('SHIPPING_AMOUNT_OVERFLOW', 'totalMinor')
    lines.push({ groupId: group.id, vendorId, serviceId: service.id, method: service.method,
      currency: input.currency, priceMode: service.priceMode, amountMinor,
      ...(service.method === 'pickup' ? { pickupLocationId: service.pickupLocationId! } : {}) })
  }
  return { currency: input.currency, lines, totalMinor }
}
