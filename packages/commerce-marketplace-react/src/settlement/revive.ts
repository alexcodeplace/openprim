import type { AccountBalance } from '@openprim/ledger/accounts'
import type { VendorProfile, VendorEarning, VendorPayout, VendorDestinationView } from '@openprim/commerce-marketplace/settlement'
import type { VendorWorkspace } from './types.js'
import { VendorBindingError, invalid } from './errors.js'
import * as v from './value.js'

export function address(value: unknown): NonNullable<VendorProfile['origin']> {
  const row = v.object(value), result: NonNullable<VendorProfile['origin']> = { line1: v.text(row.line1, 512), city: v.text(row.city, 256),
    postalCode: v.text(row.postalCode, 64, true), country: v.text(row.country, 2) }
  if (!/^[A-Z]{2}$/.test(result.country)) invalid()
  for (const key of ['name', 'line2', 'region'] as const) if (row[key] !== undefined) result[key] = v.text(row[key], 512, true)
  for (const key of ['lat', 'lon'] as const) if (row[key] !== undefined) {
    const coordinate = row[key]
    if (typeof coordinate !== 'number' || !Number.isFinite(coordinate) || Math.abs(coordinate) > (key === 'lat' ? 90 : 180)) invalid()
    result[key] = coordinate
  }
  return result
}
function service(value: unknown): VendorProfile['services'][number] {
  const row = v.object(value)
  const result: VendorProfile['services'][number] = { id: v.text(row.id, 128), vendorId: v.uuid(row.vendorId),
    method: v.choice(row.method, ['delivery', 'pickup'] as const), currency: v.currency(row.currency),
    priceMode: v.choice(row.priceMode, ['inclusive', 'exclusive'] as const), amountMinor: v.money(row.amountMinor),
    freeThresholdMinor: v.nullable(row.freeThresholdMinor, v.money), countries: v.array(row.countries, 64).map(item => v.text(item, 2)) }
  if (result.countries.length === 0 || result.countries.some(country => !/^[A-Z]{2}$/.test(country))
    || new Set(result.countries).size !== result.countries.length) invalid()
  if (row.pickupLocationId !== undefined) result.pickupLocationId = v.text(row.pickupLocationId, 128)
  if (result.method === 'pickup' && (!result.pickupLocationId || result.amountMinor !== 0n)) invalid()
  return result
}
function profile(value: unknown): VendorProfile | null {
  if (value === null) return null
  const row = v.object(value), result: VendorProfile = { vendorId: v.uuid(row.vendorId), ownerUserId: v.uuid(row.ownerUserId),
    name: v.text(row.name, 512), status: v.choice(row.status, ['pending', 'approved', 'suspended'] as const),
    origin: v.nullable(row.origin, address), merchandiseFeeBasisPoints: v.integer(row.merchandiseFeeBasisPoints),
    shippingFeeBasisPoints: v.nullable(row.shippingFeeBasisPoints, value => v.integer(value)),
    settlementPolicyRef: v.nullable(row.settlementPolicyRef, v.uuid), createdAt: v.date(row.createdAt),
    services: v.array(row.services, 64).map(service) }
  if (new Set(result.services.map(item => item.id)).size !== result.services.length || result.services.some(item => item.vendorId !== result.vendorId)) invalid()
  if (result.status === 'approved' && (!result.origin || !result.services.length || !result.settlementPolicyRef || result.shippingFeeBasisPoints === null)) invalid()
  return result
}
function balance(value: unknown): AccountBalance {
  const row = v.object(value), native = v.object(row.account)
  return { account: { id: v.uuid(native.id), ownerRef: v.uuid(native.ownerRef), purpose: v.text(native.purpose, 128), currency: v.currency(native.currency),
    kind: v.choice(native.kind, ['cash'] as const), status: v.choice(native.status, ['active', 'frozen'] as const), createdAt: v.date(native.createdAt) },
    pendingMinor: v.money(row.pendingMinor), maturedMinor: v.money(row.maturedMinor), carriedDebtMinor: v.money(row.carriedDebtMinor),
    withdrawableMinor: v.money(row.withdrawableMinor), lifetimeEarnedMinor: v.money(row.lifetimeEarnedMinor) }
}
function earning(value: unknown): VendorEarning {
  const row = v.object(value), result: VendorEarning = { id: v.uuid(row.id), purchaseId: v.uuid(row.purchaseId), orderId: v.uuid(row.orderId),
    vendorId: v.uuid(row.vendorId), ownerUserId: v.uuid(row.ownerUserId), accountId: v.uuid(row.accountId), currency: v.currency(row.currency),
    settlementPolicyRef: v.uuid(row.settlementPolicyRef), originalMinor: v.money(row.originalMinor), reversedMinor: v.money(row.reversedMinor),
    creditId: v.nullable(row.creditId, v.uuid), paidAt: v.date(row.paidAt), matureAt: v.date(row.matureAt),
    confirmedAt: v.nullable(row.confirmedAt, v.date), withdrawableAt: v.nullable(row.withdrawableAt, v.date), confirmationRef: v.nullable(row.confirmationRef, value => v.text(value, 200)) }
  if (result.reversedMinor > result.originalMinor || (result.originalMinor === 0n) !== (result.creditId === null)
    || result.matureAt < result.paidAt || (result.confirmedAt === null) !== (result.confirmationRef === null)
    || (result.confirmedAt !== null && result.confirmedAt < result.paidAt)
    || (result.withdrawableAt !== null && (result.creditId === null || result.withdrawableAt < result.matureAt))) invalid()
  return result
}
function recipient(value: unknown): VendorDestinationView['recipient'] {
  const row = v.object(value)
  return { kind: v.choice(row.kind, ['account', 'email'] as const), id: v.text(row.id, 254) }
}
function destination(value: unknown): VendorDestinationView {
  const row = v.object(value)
  return { id: v.uuid(row.id), vendorId: v.uuid(row.vendorId), provider: v.text(row.provider, 40), currency: v.currency(row.currency),
    recipient: recipient(row.recipient), verifiedAt: v.date(row.verifiedAt) }
}
function payout(value: unknown): VendorPayout {
  const row = v.object(value), funding = v.object(row.funding)
  if (funding.kind !== 'account') invalid()
  const result: VendorPayout = { payoutId: v.uuid(row.payoutId), vendorId: v.uuid(row.vendorId), destinationId: v.uuid(row.destinationId),
    settlementPolicyRef: v.uuid(row.settlementPolicyRef), operationId: v.text(row.operationId, 128), createdAt: v.date(row.createdAt),
    funding: { kind: 'account', accountId: v.uuid(funding.accountId), ownerRef: v.uuid(funding.ownerRef) },
    amountMinor: v.money(row.amountMinor), currency: v.currency(row.currency), provider: v.text(row.provider, 40), recipient: recipient(row.recipient),
    state: v.choice(row.state, ['ready', 'submitting', 'submitted', 'pending', 'unknown', 'paid', 'failed', 'cancelled'] as const),
    providerRef: v.nullable(row.providerRef, value => v.text(value, 200)), errorCode: v.nullable(row.errorCode, value => v.text(value, 100)) }
  if (result.amountMinor === 0n || (result.state === 'paid' && result.providerRef === null)) invalid()
  return result
}
/** Where the next page starts. Only the server reads it. */
export function cursor(value: unknown): string | null {
  return v.nullable(value, (text) => v.text(text, 200))
}
function workspace(value: unknown): VendorWorkspace {
  const row = v.object(v.copied(value)), earnings = v.object(row.earnings), payouts = v.object(row.payouts)
  const result: VendorWorkspace = { profile: profile(row.profile), balances: v.array(row.balances, 32).map(balance),
    earnings: { items: v.array(earnings.items, 100).map(earning), nextCursor: cursor(earnings.nextCursor) },
    payouts: { items: v.array(payouts.items, 100).map(payout), nextCursor: cursor(payouts.nextCursor) },
    destinations: v.array(row.destinations, 32).map(destination) }
  if (!result.profile) {
    if (result.balances.length || result.earnings.items.length || result.earnings.nextCursor || result.payouts.items.length || result.payouts.nextCursor || result.destinations.length) invalid()
    return result
  }
  const seller = result.profile, accounts = new Map(result.balances.map(item => [item.account.id, item.account]))
  if (accounts.size !== result.balances.length || new Set(result.balances.map(item => item.account.currency)).size !== result.balances.length
    || new Set(result.destinations.map(item => item.currency)).size !== result.destinations.length
    || new Set(result.earnings.items.map(item => item.id)).size !== result.earnings.items.length
    || new Set(result.payouts.items.map(item => item.payoutId)).size !== result.payouts.items.length) invalid()
  for (const account of accounts.values()) if (account.ownerRef !== seller.ownerUserId || account.purpose !== `seller:${seller.vendorId}`) invalid()
  for (const item of result.destinations) if (item.vendorId !== seller.vendorId) invalid()
  for (const item of result.earnings.items) if (item.vendorId !== seller.vendorId || item.ownerUserId !== seller.ownerUserId
    || accounts.get(item.accountId)?.currency !== item.currency) invalid()
  for (const item of result.payouts.items) if (item.vendorId !== seller.vendorId || item.funding.kind !== 'account'
    || item.funding.ownerRef !== seller.ownerUserId || accounts.get(item.funding.accountId)?.currency !== item.currency) invalid()
  for (const { items, nextCursor } of [result.earnings, result.payouts]) if (nextCursor !== null && items.length === 0) invalid()
  return result
}
export function reviveVendorWorkspace(value: unknown): VendorWorkspace {
  try { return workspace(value) } catch { throw new VendorBindingError('SELLER_BINDING_INVALID_WIRE') }
}
