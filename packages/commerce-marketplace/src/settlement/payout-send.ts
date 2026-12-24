import type { TransactionalDatabase } from '@openprim/db'
import { sendReviewedPayout, reconcileReviewedPayout, type ReviewedPayoutPreflight } from '@openprim/affiliate/payouts'
import { PayoutError, type PayoutProvider } from '@openprim/billing/payouts'
import type { Actor } from '@openprim/util/actor'
import type { MarketplaceSettlementSchema } from './schema.js'
import type { SellerPayout } from './financial-types.js'
import { loadSellerPayout, payoutView, requirePayout } from './payout-rows.js'
import { sellerSourcePreflight } from './payout-preflight.js'
import { safely } from './errors.js'
import * as v from './validate.js'

/** No enclosing SQL transaction: native reviewed payout commits its claim before provider I/O. */
export async function sendSellerPayout<S extends MarketplaceSettlementSchema>(db: TransactionalDatabase<S>, provider: PayoutProvider,
  actor: Actor, payoutId: string, preflight?: ReviewedPayoutPreflight<S>): Promise<SellerPayout> {
  const caller = v.staff(actor), id = v.uuid(payoutId, 'payoutId')
  let check: ReviewedPayoutPreflight<S>['check'] | undefined
  if (preflight !== undefined) {
    if (!preflight || typeof preflight !== 'object' || Array.isArray(preflight) || typeof preflight.check !== 'function') throw new PayoutError('PAYOUT_INVALID_INPUT')
    check = preflight.check.bind(preflight)
  }
  return safely(async () => {
    const row = await loadSellerPayout(db, id)
    requirePayout(row)
    await payoutView(db, row)
    await sendReviewedPayout(db, provider, { payoutId: id, approval: { kind: 'manual', actorId: caller.userId } }, {
      async check(tx, payout) {
        await sellerSourcePreflight(tx, row, payout)
        if (check) await check(tx, payout)
      },
    })
    return payoutView(db, row)
  })
}
/** Provider reconciliation reads the original request; it never submits another transfer. */
export async function reconcileSellerPayout<S extends MarketplaceSettlementSchema>(db: TransactionalDatabase<S>, provider: PayoutProvider,
  actor: Actor, payoutId: string, providerRef?: string): Promise<SellerPayout> {
  v.admin(actor)
  const id = v.uuid(payoutId, 'payoutId')
  const evidence = providerRef === undefined ? undefined : v.id(providerRef, 'providerRef')
  return safely(async () => {
    const row = await loadSellerPayout(db, id)
    requirePayout(row)
    await payoutView(db, row)
    await reconcileReviewedPayout(db, provider, { payoutId: id, ...(evidence === undefined ? {} : { providerRef: evidence }) })
    return payoutView(db, row)
  })
}
