import { and, desc, eq, lt, or } from 'drizzle-orm'
import { getTransactionIdentity, type Querier, type PostgresTransaction } from '@openprim/db'
import { requestReviewedPayoutInTransaction, cancelReviewedPayoutInTransaction } from '@openprim/affiliate/payouts'
import type { Actor } from '@openprim/util/actor'
import { cursorAfter } from '../cursor.js'
import { sellerDestinationCurrent, sellerPayout, type MarketplaceSettlementSchema } from './schema.js'
import type { RequestSellerPayoutInput, SellerPayout, SellerPayoutPage } from './financial-types.js'
import type { SellerListInput } from './types.js'
import { ensureProfile, loadTerms, now, ownedVendor } from './rows.js'
import { linkedAccount } from './financial-rows.js'
import { loadDestination } from './destinations.js'
import { copyPayoutInput, loadSellerPayout, nativeFunding, payoutView, requirePayout } from './payout-rows.js'
import { integrity, SellerSettlementError, safely } from './errors.js'
import * as v from './validate.js'

/** Reserves exactly the verified owner's original native funds and metadata together. */
export async function requestSellerPayout<S extends MarketplaceSettlementSchema>(tx: PostgresTransaction<S>, actor: Actor, value: RequestSellerPayoutInput): Promise<SellerPayout> {
  getTransactionIdentity(tx)
  const caller = v.actor(actor), input = copyPayoutInput(value)
  return safely(() => tx.transaction(async scoped => {
    const seller = await ownedVendor(scoped, caller.userId, true)
    if (!seller) throw new SellerSettlementError('SELLER_NOT_FOUND')
    const requestHash = await v.hash({ vendorId: seller.id, ownerUserId: caller.userId, input })
    const [prior] = await scoped.select().from(sellerPayout).where(and(eq(sellerPayout.vendorId, seller.id), eq(sellerPayout.operationId, input.operationId))).limit(1)
    if (prior) {
      if (prior.requestHash !== requestHash) throw new SellerSettlementError('SELLER_CONFLICT')
      return payoutView(scoped, prior)
    }
    if (seller.status !== 'approved') throw new SellerSettlementError('SELLER_INVALID_STATE')
    const profile = await ensureProfile(scoped, seller)
    if (profile.activeTermsId === null) throw new SellerSettlementError('SELLER_UNCONFIGURED')
    const terms = await loadTerms(scoped, seller.id, profile.activeTermsId)
    const rule = terms.value.rules.find(item => item.currency === input.currency)
    const [current] = await scoped.select().from(sellerDestinationCurrent)
      .where(and(eq(sellerDestinationCurrent.vendorId, seller.id), eq(sellerDestinationCurrent.currency, input.currency))).limit(1)
    if (!rule || !current) throw new SellerSettlementError('SELLER_UNCONFIGURED')
    const source = await linkedAccount(scoped, seller, input.currency)
    if (!source) throw new SellerSettlementError('SELLER_UNCONFIGURED')
    const destination = await loadDestination(scoped, seller.id, input.currency, current.destinationId)
    integrity(destination.verifiedOwnerUserId === caller.userId)
    const payoutId = crypto.randomUUID()
    await requestReviewedPayoutInTransaction(scoped, { payoutId,
      funding: { kind: 'account', accountId: source.account.id, ownerRef: caller.userId },
      provider: destination.provider, amountMinor: input.amountMinor, currency: input.currency, minimumMinor: rule.minimumPayoutMinor,
      recipient: { kind: destination.recipientKind, id: destination.recipientId } })
    const [saved] = await scoped.insert(sellerPayout).values({ payoutId, vendorId: seller.id, ownerUserId: caller.userId, accountId: source.account.id,
      currency: input.currency, operationId: input.operationId, requestHash, destinationId: destination.id,
      settlementPolicyRef: terms.value.id, amountMinor: input.amountMinor, minimumMinor: rule.minimumPayoutMinor, createdAt: await now(scoped) }).returning()
    integrity(saved !== undefined && saved.payoutId === payoutId && saved.accountId === source.account.id && saved.requestHash === requestHash)
    return payoutView(scoped, saved)
  }))
}
export async function getSellerPayout<S extends MarketplaceSettlementSchema>(q: Querier<S>, actor: Actor, payoutId: string): Promise<SellerPayout | null> {
  const caller = v.actor(actor), id = v.uuid(payoutId, 'payoutId')
  return safely(async () => {
    const seller = await ownedVendor(q, caller.userId)
    if (!seller) return null
    const row = await loadSellerPayout(q, id, seller.id)
    if (!row) return null
    integrity(row.ownerUserId === caller.userId)
    return payoutView(q, row)
  })
}
export async function listSellerPayouts<S extends MarketplaceSettlementSchema>(q: Querier<S>, actor: Actor, input: SellerListInput): Promise<SellerPayoutPage> {
  const caller = v.actor(actor)
  v.object(input, 'input')
  const limit = v.integer(input.limit, 'limit', 100, 1), cursor = v.cursor(input.cursor)
  return safely(async () => {
    const seller = await ownedVendor(q, caller.userId)
    if (!seller) return { items: [], nextCursor: null }
    const rows = await q.select().from(sellerPayout).where(and(eq(sellerPayout.vendorId, seller.id), eq(sellerPayout.ownerUserId, caller.userId),
      cursor === undefined ? undefined : or(lt(sellerPayout.createdAt, cursor.createdAt), and(eq(sellerPayout.createdAt, cursor.createdAt), lt(sellerPayout.payoutId, cursor.id)))))
      .orderBy(desc(sellerPayout.createdAt), desc(sellerPayout.payoutId)).limit(limit + 1)
    const selected = rows.slice(0, limit), last = selected.at(-1), items: SellerPayout[] = []
    for (const row of selected) items.push(await payoutView(q, row))
    return { items, nextCursor: rows.length > limit && last ? cursorAfter({ createdAt: last.createdAt, id: last.payoutId }) : null }
  })
}
export async function cancelSellerPayout<S extends MarketplaceSettlementSchema>(tx: PostgresTransaction<S>, actor: Actor, payoutId: string): Promise<SellerPayout> {
  getTransactionIdentity(tx)
  const caller = v.actor(actor), id = v.uuid(payoutId, 'payoutId')
  return safely(() => tx.transaction(async scoped => {
    const seller = await ownedVendor(scoped, caller.userId, true)
    if (!seller) throw new SellerSettlementError('SELLER_NOT_FOUND')
    const row = await loadSellerPayout(scoped, id, seller.id)
    requirePayout(row)
    integrity(row.ownerUserId === caller.userId)
    await payoutView(scoped, row)
    await cancelReviewedPayoutInTransaction(scoped, { payoutId: id, funding: nativeFunding(row) })
    return payoutView(scoped, row)
  }))
}
