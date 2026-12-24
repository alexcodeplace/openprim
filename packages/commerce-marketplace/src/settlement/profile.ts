import { and, asc, desc, eq, isNotNull, lt, or } from 'drizzle-orm'
import { getTransactionIdentity, type PostgresTransaction, type Querier } from '@openprim/db'
import { lock } from '@openprim/db/locking'
import type { Actor } from '@openprim/util/actor'
import { applyAsVendor } from '../vendor.js'
import { vendor } from '../schema.js'
import { vendorProfile, type MarketplaceSettlementSchema } from './schema.js'
import { ownedVendor, vendorById, profileView, now } from './rows.js'
import { integrity, safely, VendorSettlementError } from './errors.js'
import { cursorAfter } from '../cursor.js'
import type { VendorApplicationInput, VendorListInput, VendorPage, VendorProfile } from './types.js'
import * as v from './validate.js'

export async function applyVendor<S extends MarketplaceSettlementSchema>(tx: PostgresTransaction<S>, actorInput: Actor, input: VendorApplicationInput): Promise<VendorProfile> {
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
      const [profile] = await scoped.select().from(vendorProfile).where(eq(vendorProfile.vendorId, existing.id)).limit(1)
      if (!profile || profile.applicationOperationId !== request.operationId || profile.applicationHash !== requestHash) throw new VendorSettlementError('SELLER_CONFLICT')
      return profileView(scoped, existing)
    }
    const created = await applyAsVendor(scoped, { ownerUserId: actor.userId, name: request.name })
    const row = await vendorById(scoped, created.id, true)
    integrity(row !== null && row.ownerUserId === actor.userId && row.name === request.name && row.status === 'pending')
    const [profile] = await scoped.insert(vendorProfile).values({ vendorId: row.id, applicationOperationId: request.operationId,
      applicationHash: requestHash, createdAt: await now(scoped) }).returning()
    integrity(profile !== undefined && profile.vendorId === row.id && profile.applicationHash === requestHash && profile.applicationOperationId === request.operationId)
    return profileView(scoped, row)
  }))
}
export async function getVendorProfile<S extends MarketplaceSettlementSchema>(q: Querier<S>, actorInput: Actor): Promise<VendorProfile | null> {
  const actor = v.actor(actorInput)
  return safely(async () => { const row = await ownedVendor(q, actor.userId); return row ? profileView(q, row) : null })
}
export async function getAdminVendorProfile<S extends MarketplaceSettlementSchema>(q: Querier<S>, actorInput: Actor, idValue: string): Promise<VendorProfile | null> {
  v.admin(actorInput)
  const id = v.uuid(idValue, 'vendorId')
  return safely(async () => { const row = await vendorById(q, id); return row ? profileView(q, row) : null })
}
export async function listVendorApplications<S extends MarketplaceSettlementSchema>(q: Querier<S>, actorInput: Actor, input: VendorListInput): Promise<VendorPage> {
  v.admin(actorInput); v.object(input, 'input')
  const limit = v.integer(input.limit, 'limit', 100, 1), cursor = v.cursor(input.cursor)
  return safely(async () => {
    const rows = await q.select({ vendor, createdAt: vendorProfile.createdAt }).from(vendorProfile).innerJoin(vendor, eq(vendor.id, vendorProfile.vendorId))
      .where(and(isNotNull(vendorProfile.applicationOperationId), cursor === undefined ? undefined : or(lt(vendorProfile.createdAt, cursor.createdAt),
        and(eq(vendorProfile.createdAt, cursor.createdAt), lt(vendorProfile.vendorId, cursor.id)))))
      .orderBy(desc(vendorProfile.createdAt), desc(vendorProfile.vendorId)).limit(limit + 1)
    const selected = rows.slice(0, limit), last = selected.at(-1), items: VendorProfile[] = []
    for (const row of selected) items.push(await profileView(q, row.vendor))
    return { items, nextCursor: rows.length > limit && last ? cursorAfter({ createdAt: last.createdAt, id: last.vendor.id }) : null }
  })
}
