import { and, asc, eq } from 'drizzle-orm'
import { getTransactionIdentity, type Querier, type PostgresTransaction } from '@openprim/db'
import { assertPayoutRequest } from '@openprim/billing/payouts'
import type { Actor } from '@openprim/util/actor'
import { vendorDestination, vendorDestinationCurrent, type MarketplaceSettlementSchema } from './schema.js'
import type { VendorDestinationView, VerifiedVendorDestination } from './financial-types.js'
import { ensureProfile, fromStorage, loadTerms, now, ownedVendor, vendorById } from './rows.js'
import { integrity, invalid, VendorSettlementError, safely } from './errors.js'
import * as v from './validate.js'

export type DestinationRow = typeof vendorDestination.$inferSelect
function copied(value: VerifiedVendorDestination): VerifiedVendorDestination {
  v.object(value, 'destination'); v.object(value.recipient, 'recipient')
  if (value.recipient.kind !== 'account' && value.recipient.kind !== 'email') invalid('recipient.kind')
  const provider = v.text(value.provider, 'provider', 40)
  if (!/^[a-z][a-z0-9-]{1,39}$/.test(provider)) invalid('provider')
  return { vendorId: v.uuid(value.vendorId, 'vendorId'), operationId: v.id(value.operationId, 'operationId'), provider,
    currency: v.currency(value.currency), recipient: { kind: value.recipient.kind, id: v.text(value.recipient.id, 'recipient.id', 254) },
    verifiedOwnerUserId: v.uuid(value.verifiedOwnerUserId, 'verifiedOwnerUserId'), verificationRef: v.text(value.verificationRef, 'verificationRef', 200),
    verifiedAt: v.date(value.verifiedAt, 'verifiedAt') }
}
function destinationInput(row: DestinationRow): VerifiedVendorDestination {
  return fromStorage(() => copied({ vendorId: row.vendorId, operationId: row.operationId, provider: row.provider, currency: row.currency,
    recipient: { kind: row.recipientKind, id: row.recipientId }, verifiedOwnerUserId: row.verifiedOwnerUserId,
    verificationRef: row.verificationRef, verifiedAt: row.verifiedAt }))
}
export async function destinationView(row: DestinationRow): Promise<VendorDestinationView> {
  const input = destinationInput(row)
  integrity(row.requestHash === await v.hash(input))
  return { id: row.id, vendorId: input.vendorId, provider: input.provider, currency: input.currency,
    recipient: { ...input.recipient }, verifiedAt: new Date(input.verifiedAt) }
}
export async function loadDestination<S extends MarketplaceSettlementSchema>(q: Querier<S>, vendorId: string, currency: string, id: string): Promise<DestinationRow> {
  const [row] = await q.select().from(vendorDestination).where(and(eq(vendorDestination.id, id),
    eq(vendorDestination.vendorId, vendorId), eq(vendorDestination.currency, currency))).limit(1)
  integrity(row !== undefined)
  await destinationView(row)
  return row
}
/** Trusted provider verification is recorded once; routing facts alone never approve a payout. */
export async function recordVerifiedVendorDestination<S extends MarketplaceSettlementSchema>(tx: PostgresTransaction<S>, evidence: VerifiedVendorDestination): Promise<VendorDestinationView> {
  getTransactionIdentity(tx)
  const input = copied(evidence), requestHash = await v.hash(input)
  return safely(() => tx.transaction(async scoped => {
    const seller = await vendorById(scoped, input.vendorId, true)
    if (!seller || seller.ownerUserId !== input.verifiedOwnerUserId) throw new VendorSettlementError('SELLER_NOT_FOUND')
    const [existing] = await scoped.select().from(vendorDestination).where(and(eq(vendorDestination.vendorId, seller.id), eq(vendorDestination.operationId, input.operationId))).limit(1)
    if (existing) {
      if (existing.requestHash !== requestHash) throw new VendorSettlementError('SELLER_CONFLICT')
      return destinationView(existing)
    }
    const profile = await ensureProfile(scoped, seller)
    if (profile.activeTermsId === null) throw new VendorSettlementError('SELLER_UNCONFIGURED')
    const terms = await loadTerms(scoped, seller.id, profile.activeTermsId)
    const rule = terms.value.rules.find(item => item.currency === input.currency)
    if (!rule) throw new VendorSettlementError('SELLER_UNCONFIGURED')
    const id = crypto.randomUUID()
    assertPayoutRequest({ payoutId: id, amountMinor: rule.minimumPayoutMinor, currency: input.currency, recipient: input.recipient })
    const [created] = await scoped.insert(vendorDestination).values({ id, vendorId: seller.id, operationId: input.operationId, requestHash,
      provider: input.provider, currency: input.currency, recipientKind: input.recipient.kind, recipientId: input.recipient.id,
      verifiedOwnerUserId: input.verifiedOwnerUserId, verificationRef: input.verificationRef, verifiedAt: input.verifiedAt, createdAt: await now(scoped) }).returning()
    integrity(created !== undefined && created.id === id && created.requestHash === requestHash && created.verifiedOwnerUserId === seller.ownerUserId)
    const [active] = await scoped.select({ verifiedAt: vendorDestination.verifiedAt }).from(vendorDestinationCurrent)
      .innerJoin(vendorDestination, eq(vendorDestination.id, vendorDestinationCurrent.destinationId))
      .where(and(eq(vendorDestinationCurrent.vendorId, seller.id), eq(vendorDestinationCurrent.currency, input.currency))).limit(1)
    // Evidence that arrives late is kept as history; the seller has verified a newer destination since.
    if (active && active.verifiedAt > input.verifiedAt) return destinationView(created)
    const [current] = await scoped.insert(vendorDestinationCurrent).values({ vendorId: seller.id, currency: input.currency, destinationId: id })
      .onConflictDoUpdate({ target: [vendorDestinationCurrent.vendorId, vendorDestinationCurrent.currency], set: { destinationId: id } }).returning()
    integrity(current?.destinationId === id)
    return destinationView(created)
  }))
}
export async function getVendorDestinations<S extends MarketplaceSettlementSchema>(q: Querier<S>, actor: Actor): Promise<VendorDestinationView[]> {
  const caller = v.actor(actor)
  return safely(async () => {
    const seller = await ownedVendor(q, caller.userId)
    if (!seller) return []
    const current = await q.select({ currency: vendorDestinationCurrent.currency, destinationId: vendorDestinationCurrent.destinationId })
      .from(vendorDestinationCurrent).where(eq(vendorDestinationCurrent.vendorId, seller.id)).orderBy(asc(vendorDestinationCurrent.currency)).limit(33)
    integrity(current.length <= 32)
    const result: VendorDestinationView[] = []
    for (const item of current) {
      const destination = await loadDestination(q, seller.id, item.currency, item.destinationId)
      integrity(destination.verifiedOwnerUserId === caller.userId)
      result.push(await destinationView(destination))
    }
    return result
  })
}
