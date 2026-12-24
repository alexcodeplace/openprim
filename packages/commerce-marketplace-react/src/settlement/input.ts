import type { VendorApplicationInput, VendorShippingInput, RequestVendorPayoutInput, VendorListInput } from '@openprim/commerce-marketplace/settlement'
import type { VendorWorkspaceRequest } from './types.js'
import { address, cursor } from './revive.js'
import { invalid } from './errors.js'
import * as v from './value.js'

function page(value: unknown): VendorListInput {
  const row = v.object(value)
  return { limit: v.integer(row.limit, 100, 1), ...(row.cursor === undefined ? {} : { cursor: cursor(row.cursor) }) }
}
export function readInput(value: VendorWorkspaceRequest): VendorWorkspaceRequest {
  const row = v.object(v.copied(value))
  return { ...(row.earnings === undefined ? {} : { earnings: page(row.earnings) }), ...(row.payouts === undefined ? {} : { payouts: page(row.payouts) }) }
}
export function application(value: VendorApplicationInput): VendorApplicationInput {
  const row = v.object(v.copied(value))
  return { operationId: v.text(row.operationId, 128), name: v.text(row.name, 512) }
}
export function payout(value: RequestVendorPayoutInput): RequestVendorPayoutInput {
  const row = v.object(v.copied(value)), amountMinor = v.money(row.amountMinor)
  if (amountMinor === 0n) invalid()
  return { operationId: v.text(row.operationId, 128), currency: v.currency(row.currency), amountMinor }
}
export function shipping(value: VendorShippingInput): VendorShippingInput {
  const row = v.object(v.copied(value))
  const services = v.array(row.services, 64).map(value => {
    const item = v.object(value)
    const result: VendorShippingInput['services'][number] = { id: v.text(item.id, 128),
      method: v.choice(item.method, ['delivery', 'pickup'] as const), currency: v.currency(item.currency),
      priceMode: v.choice(item.priceMode, ['inclusive', 'exclusive'] as const), amountMinor: v.money(item.amountMinor),
      freeThresholdMinor: v.nullable(item.freeThresholdMinor, v.money), countries: v.array(item.countries, 64).map(country => v.text(country, 2)) }
    if (item.pickupLocationId !== undefined) result.pickupLocationId = v.text(item.pickupLocationId, 128)
    if (!result.countries.length || result.countries.some(country => !/^[A-Z]{2}$/.test(country))) invalid()
    return result
  })
  if (!services.length || new Set(services.map(item => item.id)).size !== services.length) invalid()
  return { origin: address(row.origin), services }
}
