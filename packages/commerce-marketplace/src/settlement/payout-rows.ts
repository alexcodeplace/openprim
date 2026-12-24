import { and, eq } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { getReviewedPayout } from '@openprim/affiliate/payouts'
import type { ReviewedPayoutFunding } from '@openprim/affiliate/payouts'
import { vendorPayout, type MarketplaceSettlementSchema } from './schema.js'
import type { VendorPayout, RequestVendorPayoutInput } from './financial-types.js'
import { checkedAccount } from './financial-rows.js'
import { destinationView, loadDestination } from './destinations.js'
import { fromStorage, loadTerms } from './rows.js'
import { integrity, VendorSettlementError } from './errors.js'
import * as v from './validate.js'

export type SellerPayoutRow = typeof vendorPayout.$inferSelect
export function copyPayoutInput(value: RequestVendorPayoutInput): RequestVendorPayoutInput {
  v.object(value, 'input')
  return { operationId: v.id(value.operationId, 'operationId'), currency: v.currency(value.currency), amountMinor: v.money(value.amountMinor, 'amountMinor', true) }
}
export function nativeFunding(row: SellerPayoutRow): ReviewedPayoutFunding {
  return { kind: 'account', accountId: row.accountId, ownerRef: row.ownerUserId }
}
export async function loadSellerPayout<S extends MarketplaceSettlementSchema>(q: Querier<S>, id: string, vendorId?: string): Promise<SellerPayoutRow | null> {
  const [row] = await q.select().from(vendorPayout).where(and(eq(vendorPayout.payoutId, id),
    vendorId === undefined ? undefined : eq(vendorPayout.vendorId, vendorId))).limit(1)
  return row ?? null
}
export async function payoutView<S extends MarketplaceSettlementSchema>(q: Querier<S>, row: SellerPayoutRow): Promise<VendorPayout> {
  const input = fromStorage(() => {
    v.uuid(row.payoutId, 'payoutId'); v.uuid(row.vendorId, 'vendorId'); v.uuid(row.ownerUserId, 'ownerUserId')
    v.uuid(row.accountId, 'accountId'); v.uuid(row.destinationId, 'destinationId'); v.uuid(row.settlementPolicyRef, 'settlementPolicyRef')
    v.money(row.minimumMinor, 'minimumMinor', true)
    return copyPayoutInput({ operationId: row.operationId, currency: row.currency, amountMinor: row.amountMinor })
  })
  integrity(row.requestHash === await v.hash({ vendorId: row.vendorId, ownerUserId: row.ownerUserId, input }))
  const destination = await loadDestination(q, row.vendorId, row.currency, row.destinationId)
  const saved = await destinationView(destination)
  integrity(destination.verifiedOwnerUserId === row.ownerUserId)
  const terms = await loadTerms(q, row.vendorId, row.settlementPolicyRef)
  const rule = terms.value.rules.find(item => item.currency === row.currency)
  integrity(rule !== undefined && rule.minimumPayoutMinor === row.minimumMinor && row.amountMinor >= row.minimumMinor)
  await checkedAccount(q, { vendorId: row.vendorId, ownerUserId: row.ownerUserId, currency: row.currency, accountId: row.accountId, createdAt: row.createdAt })
  const payout = await getReviewedPayout(q, nativeFunding(row), row.payoutId)
  integrity(payout.amountMinor === row.amountMinor && payout.currency === row.currency && payout.provider === saved.provider
    && payout.recipient.kind === saved.recipient.kind && payout.recipient.id === saved.recipient.id)
  return { ...payout, vendorId: row.vendorId, destinationId: row.destinationId,
    settlementPolicyRef: row.settlementPolicyRef, operationId: row.operationId, createdAt: fromStorage(() => v.date(row.createdAt, 'createdAt')) }
}
export function requirePayout(row: SellerPayoutRow | null): asserts row is SellerPayoutRow {
  if (!row) throw new VendorSettlementError('SELLER_NOT_FOUND')
}
