import { and, asc, desc, eq, isNotNull, lt, or } from 'drizzle-orm'
import { getTransactionIdentity, type PostgresTransaction, type Querier } from '@openprim/db'
import { lock } from '@openprim/db/locking'
import type { Actor } from '@openprim/util/actor'
import { applyAsVendor } from '../vendor.js'
import { vendor } from '../schema.js'
import { sellerProfile, type MarketplaceSettlementSchema } from './schema.js'
import { ownedVendor, vendorById, profileView, now } from './rows.js'
import { integrity, safely, SellerSettlementError } from './errors.js'
import { cursorAfter } from '../cursor.js'
import type { SellerApplicationInput, SellerListInput, SellerPage, SellerProfile } from './types.js'
import * as v from './validate.js'

export async function applySeller<S extends MarketplaceSettlementSchema>(tx: PostgresTransaction<S>, actorInput: Actor, input: SellerApplicationInput): Promise<SellerProfile> {
  getTransactionIdentity(tx)
  const actor = v.actor(actorInput)
  v.object(input, 'input')
  const request = { ownerUserId: actor.userId, operationId: v.id(input.operationId, 'operationId'), name: v.text(input.name, 'name') }
  const requestHash = await v.hash(request)
  return safely(() => tx.transaction(async scoped => {
    // Two applications of one user wait for each other, so that a repeated one finds the first.
    await lock(scoped, `@openprim/commerce-marketplace:seller-application ${actor.userId}`)
    const existing = await ownedVendor(scoped, actor.userId, true)
    if (existing) {
      const [profile] = await scoped.select().from(sellerProfile).where(eq(sellerProfile.vendorId, existing.id)).limit(1)
      if (!profile || profile.applicationOperationId !== request.operationId || profile.applicationHash !== requestHash) throw new SellerSettlementError('SELLER_CONFLICT')
      return profileView(scoped, existing)
    }
    const created = await applyAsVendor(scoped, { ownerUserId: actor.userId, name: request.name })
    const row = await vendorById(scoped, created.id, true)
    integrity(row !== null && row.ownerUserId === actor.userId && row.name === request.name && row.status === 'pending')
    const [profile] = await scoped.insert(sellerProfile).values({ vendorId: row.id, applicationOperationId: request.operationId,
      applicationHash: requestHash, createdAt: await now(scoped) }).returning()
    integrity(profile !== undefined && profile.vendorId === row.id && profile.applicationHash === requestHash && profile.applicationOperationId === request.operationId)
    return profileView(scoped, row)
  }))
}
export async function getSellerProfile<S extends MarketplaceSettlementSchema>(q: Querier<S>, actorInput: Actor): Promise<SellerProfile | null> {
  const actor = v.actor(actorInput)
  return safely(async () => { const row = await ownedVendor(q, actor.userId); return row ? profileView(q, row) : null })
}
export async function getAdminSellerProfile<S extends MarketplaceSettlementSchema>(q: Querier<S>, actorInput: Actor, idValue: string): Promise<SellerProfile | null> {
  v.admin(actorInput)
  const id = v.uuid(idValue, 'vendorId')
  return safely(async () => { const row = await vendorById(q, id); return row ? profileView(q, row) : null })
}
export async function listSellerApplications<S extends MarketplaceSettlementSchema>(q: Querier<S>, actorInput: Actor, input: SellerListInput): Promise<SellerPage> {
  v.admin(actorInput); v.object(input, 'input')
  const limit = v.integer(input.limit, 'limit', 100, 1), cursor = v.cursor(input.cursor)
  return safely(async () => {
    const rows = await q.select({ vendor, createdAt: sellerProfile.createdAt }).from(sellerProfile).innerJoin(vendor, eq(vendor.id, sellerProfile.vendorId))
      .where(and(isNotNull(sellerProfile.applicationOperationId), cursor === undefined ? undefined : or(lt(sellerProfile.createdAt, cursor.createdAt),
        and(eq(sellerProfile.createdAt, cursor.createdAt), lt(sellerProfile.vendorId, cursor.id)))))
      .orderBy(desc(sellerProfile.createdAt), desc(sellerProfile.vendorId)).limit(limit + 1)
    const selected = rows.slice(0, limit), last = selected.at(-1), items: SellerProfile[] = []
    for (const row of selected) items.push(await profileView(q, row.vendor))
    return { items, nextCursor: rows.length > limit && last ? cursorAfter({ createdAt: last.createdAt, id: last.vendor.id }) : null }
  })
}
