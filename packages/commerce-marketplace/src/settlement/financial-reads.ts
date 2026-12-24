import { and, asc, desc, eq, lt, or } from 'drizzle-orm'
import { getTransactionIdentity, type Querier, type PostgresTransaction } from '@openprim/db'
import { getAccountBalance, matureAccountCredits, type AccountBalance, type AccountMaturityResult } from '@openprim/ledger/accounts'
import type { Actor } from '@openprim/util/actor'
import { cursorAfter } from '../cursor.js'
import { sellerAccountLink, sellerEarning, type MarketplaceSettlementSchema } from './schema.js'
import type { SellerListInput } from './types.js'
import type { SellerEarningPage } from './financial-types.js'
import { ownedVendor } from './rows.js'
import { checkedAccount, earningView, linkedAccount } from './financial-rows.js'
import { integrity, SellerSettlementError, safely } from './errors.js'
import * as v from './validate.js'

export async function getSellerBalances<S extends MarketplaceSettlementSchema>(q: Querier<S>, actor: Actor): Promise<AccountBalance[]> {
  const caller = v.actor(actor)
  return safely(async () => {
    const seller = await ownedVendor(q, caller.userId)
    if (!seller) return []
    const links = await q.select().from(sellerAccountLink).where(and(eq(sellerAccountLink.vendorId, seller.id),
      eq(sellerAccountLink.ownerUserId, caller.userId))).orderBy(asc(sellerAccountLink.currency)).limit(33)
    integrity(links.length <= 32)
    const balances: AccountBalance[] = []
    for (const link of links) {
      await checkedAccount(q, link)
      balances.push(await getAccountBalance(q, { accountId: link.accountId, ownerRef: caller.userId }))
    }
    return balances
  })
}
export async function listSellerEarnings<S extends MarketplaceSettlementSchema>(q: Querier<S>, actor: Actor, input: SellerListInput): Promise<SellerEarningPage> {
  const caller = v.actor(actor)
  v.object(input, 'input')
  const limit = v.integer(input.limit, 'limit', 100, 1), cursor = v.cursor(input.cursor)
  return safely(async () => {
    const seller = await ownedVendor(q, caller.userId)
    if (!seller) return { items: [], nextCursor: null }
    const rows = await q.select().from(sellerEarning).where(and(eq(sellerEarning.vendorId, seller.id), eq(sellerEarning.ownerUserId, caller.userId),
      cursor === undefined ? undefined : or(lt(sellerEarning.createdAt, cursor.createdAt), and(eq(sellerEarning.createdAt, cursor.createdAt), lt(sellerEarning.id, cursor.id)))))
      .orderBy(desc(sellerEarning.createdAt), desc(sellerEarning.id)).limit(limit + 1)
    const selected = rows.slice(0, limit), last = selected.at(-1)
    return { items: selected.map(earningView), nextCursor: rows.length > limit && last ? cursorAfter(last) : null }
  })
}
/** Promote only due original credits using the existing account operation; dates/policy are not changed. */
export async function matureSellerAccount<S extends MarketplaceSettlementSchema>(tx: PostgresTransaction<S>, actor: Actor, currency: string, limit: number): Promise<AccountMaturityResult> {
  getTransactionIdentity(tx)
  const caller = v.actor(actor), unit = v.currency(currency), maximum = v.integer(limit, 'limit', 256, 1)
  return safely(() => tx.transaction(async scoped => {
    const seller = await ownedVendor(scoped, caller.userId, true)
    if (!seller) throw new SellerSettlementError('SELLER_NOT_FOUND')
    const source = await linkedAccount(scoped, seller, unit)
    if (!source) throw new SellerSettlementError('SELLER_UNCONFIGURED')
    return matureAccountCredits(scoped, { accountId: source.account.id, ownerRef: caller.userId }, maximum)
  }))
}
