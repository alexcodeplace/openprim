import type { PreparePurchaseInput } from '@openprim/commerce-marketplace/purchase'
import { invalid } from './errors.js'
import * as v from './value.js'

function address(value: unknown): NonNullable<PreparePurchaseInput['address']> {
  const row = v.object(value)
  const result: NonNullable<PreparePurchaseInput['address']> = { line1: v.text(row.line1, 512), city: v.text(row.city, 256),
    postalCode: v.text(row.postalCode, 64, true), country: v.text(row.country, 2) }
  for (const key of ['name', 'line2', 'region'] as const) if (row[key] !== undefined) result[key] = v.text(row[key], 512, true)
  for (const key of ['lat', 'lon'] as const) if (row[key] !== undefined) {
    const value = row[key]
    if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > (key === 'lat' ? 90 : 180)) invalid()
    result[key] = value
  }
  return result
}
/** Boundary copying only: authoritative country, pricing, stock and eligibility checks run on the server. */
export function prepareInput(value: PreparePurchaseInput): PreparePurchaseInput {
  const row = v.object(v.copy(value))
  const promotion = row.promotion === null ? null : v.object(row.promotion)
  const credit = row.credit === null ? null : v.object(row.credit)
  const result: PreparePurchaseInput = { operationId: v.text(row.operationId, 128), market: v.text(row.market, 128),
    destinationCountry: v.text(row.destinationCountry, 2), address: row.address === null ? null : address(row.address),
    lines: v.array(row.lines, 64, 1).map(value => { const item = v.object(value); return { variantId: v.uuid(item.variantId), quantity: v.integer(item.quantity) } }),
    deliveries: v.array(row.deliveries, 64, 1).map(value => { const item = v.object(value); return { vendorId: v.uuid(item.vendorId), serviceId: v.text(item.serviceId, 128) } }),
    promotion: promotion === null ? null : { code: v.text(promotion.code, 128), vendorId: promotion.vendorId === null ? null : v.uuid(promotion.vendorId) },
    credit: credit === null ? null : { accountId: v.uuid(credit.accountId), amountMinor: v.amount(credit.amountMinor) } }
  if (result.credit?.amountMinor === 0n || new Set(result.lines.map(item => item.variantId)).size !== result.lines.length
    || new Set(result.deliveries.map(item => item.vendorId)).size !== result.deliveries.length) invalid()
  return result
}
export function inputIdentity(value: PreparePurchaseInput): string {
  return JSON.stringify(value, (_key, item: unknown) => typeof item === 'bigint' ? item.toString() : item)
}
