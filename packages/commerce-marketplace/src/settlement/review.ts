import { and, asc, eq } from 'drizzle-orm'
import { getTransactionIdentity, type PostgresTransaction } from '@openprim/db'
import type { Actor } from '@openprim/util/actor'
import { ledgerAccounts, setAccountStatus } from '@openprim/ledger/accounts'
import { approveVendor, suspendVendor } from '../vendor.js'
import { vendorReview, vendorAccountLink, type MarketplaceSettlementSchema } from './schema.js'
import { fromStorage, now, profileView, requireConfiguration, vendorById, type VendorRow } from './rows.js'
import { integrity, safely, VendorSettlementError } from './errors.js'
import type { ReviewVendorInput, VendorReview } from './types.js'
import * as v from './validate.js'

function reviewView(row: typeof vendorReview.$inferSelect): VendorReview {
  return fromStorage(() => {
    const input = v.review(row)
    integrity(/^[a-f0-9]{64}$/.test(row.requestHash) && row.status === (input.action === 'approve' ? 'approved' : 'suspended'))
    return { id: v.uuid(row.id, 'id'), vendorId: input.vendorId, operationId: input.operationId,
      actorUserId: v.uuid(row.actorUserId, 'actorUserId'), action: input.action, reason: input.reason,
      status: row.status, reviewedAt: v.date(row.reviewedAt, 'reviewedAt') }
  })
}
async function freezeAccounts<S extends MarketplaceSettlementSchema>(tx: PostgresTransaction<S>, seller: VendorRow): Promise<void> {
  const links = await tx.select().from(vendorAccountLink).where(eq(vendorAccountLink.vendorId, seller.id)).orderBy(asc(vendorAccountLink.accountId))
  integrity(links.length <= 32)
  for (const link of links) {
    integrity(link.ownerUserId === seller.ownerUserId)
    const [account] = await tx.select().from(ledgerAccounts).where(and(eq(ledgerAccounts.id, link.accountId), eq(ledgerAccounts.ownerRef, seller.ownerUserId))).for('update')
    integrity(account !== undefined && account.currency === link.currency && account.kind === 'cash' && account.purpose === v.sellerAccountPurpose(seller.id))
    if (account.status !== 'frozen') await setAccountStatus(tx, { accountId: account.id, ownerRef: seller.ownerUserId }, 'frozen')
  }
}
export async function reviewVendor<S extends MarketplaceSettlementSchema>(tx: PostgresTransaction<S>, actorInput: Actor, value: ReviewVendorInput): Promise<VendorReview> {
  getTransactionIdentity(tx)
  const actor = v.staff(actorInput), input = v.review(value), requestHash = await v.hash({ actorUserId: actor.userId, input })
  return safely(() => tx.transaction(async scoped => {
    const seller = await vendorById(scoped, input.vendorId, true)
    if (!seller) throw new VendorSettlementError('SELLER_NOT_FOUND')
    const [existing] = await scoped.select().from(vendorReview).where(and(eq(vendorReview.vendorId, seller.id), eq(vendorReview.operationId, input.operationId))).limit(1)
    if (existing) {
      if (existing.requestHash !== requestHash) throw new VendorSettlementError('SELLER_CONFLICT')
      return reviewView(existing)
    }
    if (input.action === 'approve') {
      if (seller.status !== 'pending') throw new VendorSettlementError('SELLER_INVALID_STATE')
      await requireConfiguration(scoped, await profileView(scoped, seller))
      await approveVendor(scoped, actor, seller.id)
    } else {
      if (seller.status !== 'pending' && seller.status !== 'approved') throw new VendorSettlementError('SELLER_INVALID_STATE')
      await suspendVendor(scoped, actor, seller.id)
      await freezeAccounts(scoped, seller)
    }
    const current = await vendorById(scoped, seller.id)
    const status = input.action === 'approve' ? 'approved' : 'suspended'
    integrity(current !== null && current.status === status && current.ownerUserId === seller.ownerUserId)
    const [recorded] = await scoped.insert(vendorReview).values({ vendorId: seller.id, operationId: input.operationId, requestHash,
      actorUserId: actor.userId, action: input.action, reason: input.reason, status, reviewedAt: await now(scoped) }).returning()
    integrity(recorded !== undefined && recorded.requestHash === requestHash && recorded.status === status)
    return reviewView(recorded)
  }))
}
