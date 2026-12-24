import { and, asc, eq } from 'drizzle-orm'
import type { Querier, PostgresTransaction } from '@openprim/db'
import { openAccount, getAccount, setAccountStatus, type Account } from '@openprim/ledger/accounts'
import { vendorAccountLink, vendorEarning, vendorEarningItem, type MarketplaceSettlementSchema } from './schema.js'
import type { VendorEarning } from './financial-types.js'
import type { VendorRow } from './rows.js'
import { fromStorage, now } from './rows.js'
import { integrity, VendorSettlementError } from './errors.js'
import * as v from './validate.js'

export type EarningRow = typeof vendorEarning.$inferSelect
export type EarningItemRow = typeof vendorEarningItem.$inferSelect
export type SellerLinkRow = typeof vendorAccountLink.$inferSelect
export async function checkedAccount<S extends MarketplaceSettlementSchema>(q: Querier<S>, link: SellerLinkRow): Promise<Account> {
  const identity = fromStorage(() => ({ accountId: v.uuid(link.accountId, 'accountId'), ownerRef: v.uuid(link.ownerUserId, 'ownerUserId') }))
  const account = await getAccount(q, identity)
  integrity(account !== null && account.currency === link.currency && account.kind === 'cash'
    && account.purpose === v.sellerAccountPurpose(link.vendorId))
  return account
}
export async function linkedAccount<S extends MarketplaceSettlementSchema>(q: Querier<S>, seller: VendorRow, currency: string): Promise<{ account: Account; link: SellerLinkRow } | null> {
  const [link] = await q.select().from(vendorAccountLink).where(and(eq(vendorAccountLink.vendorId, seller.id), eq(vendorAccountLink.currency, currency))).limit(1)
  if (!link) return null
  integrity(link.ownerUserId === seller.ownerUserId)
  return { account: await checkedAccount(q, link), link }
}
/** A late valid obligation may open an account, but never unfreeze an existing one. */
export async function openSellerAccount<S extends MarketplaceSettlementSchema>(tx: PostgresTransaction<S>, seller: VendorRow, currency: string): Promise<Account> {
  const current = await linkedAccount(tx, seller, currency)
  let account = current?.account
  if (!account) {
    const existing = await tx.select({ currency: vendorAccountLink.currency }).from(vendorAccountLink).where(eq(vendorAccountLink.vendorId, seller.id)).limit(33)
    if (existing.length >= 32) throw new VendorSettlementError('SELLER_INVALID_STATE')
    account = await openAccount(tx, { ownerRef: seller.ownerUserId, purpose: v.sellerAccountPurpose(seller.id), kind: 'cash', currency })
    const [inserted] = await tx.insert(vendorAccountLink).values({ vendorId: seller.id, currency, accountId: account.id,
      ownerUserId: seller.ownerUserId, createdAt: await now(tx) }).onConflictDoNothing().returning()
    integrity(inserted !== undefined && inserted.accountId === account.id && inserted.ownerUserId === seller.ownerUserId)
  }
  if (seller.status !== 'approved' && account.status !== 'frozen') {
    account = await setAccountStatus(tx, { accountId: account.id, ownerRef: seller.ownerUserId }, 'frozen')
    integrity(account.status === 'frozen')
  }
  return account
}
export function earningView(row: EarningRow): VendorEarning {
  return fromStorage(() => {
    v.uuid(row.id, 'earningId'); v.uuid(row.purchaseId, 'purchaseId'); v.uuid(row.orderId, 'orderId')
    v.uuid(row.vendorId, 'vendorId'); v.uuid(row.ownerUserId, 'ownerUserId'); v.uuid(row.accountId, 'accountId'); v.uuid(row.settlementPolicyRef, 'settlementPolicyRef')
    const originalMinor = v.money(row.originalMinor, 'originalMinor'), reversedMinor = v.money(row.reversedMinor, 'reversedMinor')
    integrity(reversedMinor <= originalMinor && (row.creditId === null) === (originalMinor === 0n) && /^[a-f0-9]{64}$/.test(row.sourceHash))
    if (row.creditId !== null) v.uuid(row.creditId, 'creditId')
    const paidAt = v.date(row.paidAt, 'paidAt'), matureAt = v.date(row.matureAt, 'matureAt')
    const confirmedAt = row.confirmedAt === null ? null : v.date(row.confirmedAt, 'confirmedAt')
    const withdrawableAt = row.withdrawableAt === null ? null : v.date(row.withdrawableAt, 'withdrawableAt')
    integrity(matureAt >= paidAt && (row.confirmationRef === null) === (confirmedAt === null)
      && (row.authorizationRef === null) === (withdrawableAt === null) && (!confirmedAt || confirmedAt >= paidAt)
      && (!withdrawableAt || (row.creditId !== null && withdrawableAt >= matureAt)))
    v.text(row.paymentRef, 'paymentRef', 200)
    if (row.confirmationRef !== null) v.text(row.confirmationRef, 'confirmationRef', 200)
    if (row.authorizationRef !== null) v.text(row.authorizationRef, 'authorizationRef', 200)
    return { id: row.id, purchaseId: row.purchaseId, orderId: row.orderId, vendorId: row.vendorId, ownerUserId: row.ownerUserId,
      accountId: row.accountId, currency: v.currency(row.currency), settlementPolicyRef: row.settlementPolicyRef,
      originalMinor, reversedMinor, creditId: row.creditId, paidAt, matureAt, confirmedAt, withdrawableAt, confirmationRef: row.confirmationRef }
  })
}
export async function earningItems<S extends MarketplaceSettlementSchema>(q: Querier<S>, row: EarningRow): Promise<EarningItemRow[]> {
  const items = await q.select().from(vendorEarningItem).where(eq(vendorEarningItem.earningId, row.id)).orderBy(asc(vendorEarningItem.itemId)).limit(513)
  integrity(items.length > 0 && items.length <= 512)
  for (const item of items) fromStorage(() => {
    v.text(item.itemId, 'itemId', 128); v.money(item.amountMinor, 'amountMinor'); v.money(item.refundedMinor, 'refundedMinor')
    integrity(item.refundedMinor <= item.amountMinor)
  })
  integrity(items.reduce((sum, item) => sum + item.amountMinor, 0n) === row.originalMinor
    && items.reduce((sum, item) => sum + item.refundedMinor, 0n) === row.reversedMinor)
  return items
}
