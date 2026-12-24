import { and, desc, eq, isNull, lt, or } from 'drizzle-orm'
import { cursorAfter } from '../cursor.js'
import type { Querier } from '@openprim/db'
import { affiliatePayoutTransfersTable } from '@openprim/affiliate/schema'
import type { Actor } from '@openprim/util/actor'
import { vendorPayout, type MarketplaceSettlementSchema } from './schema.js'
import type { VendorPayout, VendorPayoutPage, VendorPayoutReviewInput } from './financial-types.js'
import { loadSellerPayout, payoutView } from './payout-rows.js'
import { invalid, safely } from './errors.js'
import * as v from './validate.js'

/** Explicit trusted administrator read; the owner-only getters retain their original isolation. */
export async function getVendorPayoutForReview<S extends MarketplaceSettlementSchema>(q: Querier<S>, actor: Actor, payoutId: string): Promise<VendorPayout | null> {
  v.admin(actor)
  const id = v.uuid(payoutId, 'payoutId')
  return safely(async () => {
    const row = await loadSellerPayout(q, id)
    return row === null ? null : payoutView(q, row)
  })
}
/** Filter before bounded pagination; the original native view verifies every returned source. */
export async function listVendorPayoutsForReview<S extends MarketplaceSettlementSchema>(q: Querier<S>, actor: Actor, input: VendorPayoutReviewInput): Promise<VendorPayoutPage> {
  v.admin(actor); v.object(input, 'input')
  const limit = v.integer(input.limit, 'limit', 100, 1), cursor = v.cursor(input.cursor)
  const vendorId = input.vendorId === undefined ? undefined : v.uuid(input.vendorId, 'vendorId')
  const states = ['ready','submitting','submitted','pending','unknown','paid','failed','cancelled'] as const
  const requestedState = input.state
  const state = requestedState === undefined ? undefined : states.find(value => value === requestedState)
  if (requestedState !== undefined && state === undefined) invalid('state')
  return safely(async () => {
    const rows = await q.select({ payout: vendorPayout }).from(vendorPayout)
      .leftJoin(affiliatePayoutTransfersTable, eq(affiliatePayoutTransfersTable.payoutId, vendorPayout.payoutId))
      .where(and(vendorId === undefined ? undefined : eq(vendorPayout.vendorId, vendorId),
        state === undefined ? undefined : or(eq(affiliatePayoutTransfersTable.state, state), isNull(affiliatePayoutTransfersTable.payoutId)),
        cursor === undefined ? undefined : or(lt(vendorPayout.createdAt, cursor.createdAt),
          and(eq(vendorPayout.createdAt, cursor.createdAt), lt(vendorPayout.payoutId, cursor.id)))))
      .orderBy(desc(vendorPayout.createdAt), desc(vendorPayout.payoutId)).limit(limit + 1)
    const selected = rows.slice(0, limit), last = selected.at(-1)?.payout, items: VendorPayout[] = []
    for (const row of selected) items.push(await payoutView(q, row.payout))
    return { items, nextCursor: rows.length > limit && last ? cursorAfter({ createdAt: last.createdAt, id: last.payoutId }) : null }
  })
}
