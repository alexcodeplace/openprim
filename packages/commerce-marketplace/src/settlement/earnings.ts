import { and, eq } from 'drizzle-orm'
import { getTransactionIdentity, type PostgresTransaction } from '@openprim/db'
import { creditAccount, reverseAccountCredit, authorizeAccountCredit, accountCredits } from '@openprim/ledger/accounts'
import { readPurchaseSettlementSource, type PurchaseComposition, type PurchaseSellerFacts, type PurchaseSettlementFacts } from '../purchase.js'
import { sellerEarning, sellerEarningItem, type MarketplaceSettlementSchema } from './schema.js'
import type { SellerSettlementRule } from './types.js'
import type { SellerEarning, SellerEarningsResult } from './financial-types.js'
import { fromStorage, loadTerms, now, vendorById, type VendorRow } from './rows.js'
import { earningItems, earningView, openSellerAccount, type EarningRow } from './financial-rows.js'
import { earningOperation } from './financial-keys.js'
import { integrity, SellerSettlementError, safely } from './errors.js'
import * as v from './validate.js'

interface SellerSource {
  original: PurchaseSellerFacts
  vendor: VendorRow
  rule: SellerSettlementRule
  sourceHash: string
  originalMinor: bigint
  matureAt: Date
}
async function sources<S extends MarketplaceSettlementSchema>(tx: PostgresTransaction<S>, facts: PurchaseSettlementFacts): Promise<SellerSource[]> {
  integrity(facts.paidAt instanceof Date && typeof facts.paymentRef === 'string' && facts.paymentRef.length > 0)
  const ordered = [...facts.sellers].sort((a, b) => a.vendorId < b.vendorId ? -1 : a.vendorId > b.vendorId ? 1 : 0)
  integrity(ordered.length > 0 && ordered.length <= 64 && new Set(ordered.map(item => item.vendorId)).size === ordered.length)
  const result: SellerSource[] = []
  // Acquire every vendor before the first account, preserving the global source-to-account order.
  for (const item of ordered) {
    const vendor = await vendorById(tx, item.vendorId, true)
    integrity(vendor !== null && vendor.ownerUserId === item.ownerUserId)
    if (item.settlementPolicyRef === null) throw new SellerSettlementError('SELLER_UNCONFIGURED')
    const terms = await loadTerms(tx, vendor.id, item.settlementPolicyRef)
    const rule = terms.value.rules.find(entry => entry.currency === facts.currency)
    if (!rule) throw new SellerSettlementError('SELLER_UNCONFIGURED')
    const components = [...item.components].sort((a, b) => a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0)
    integrity(components.length > 0 && components.length <= 512 && new Set(components.map(value => value.itemId)).size === components.length)
    let originalMinor = 0n, reversedMinor = 0n
    for (const component of components) fromStorage(() => {
      v.text(component.itemId, 'itemId', 128)
      originalMinor += v.money(component.amountMinor, 'amountMinor')
      reversedMinor += v.money(component.refundedMinor, 'refundedMinor')
      integrity(component.refundedMinor <= component.amountMinor)
    })
    fromStorage(() => { v.money(originalMinor, 'originalMinor'); v.money(reversedMinor, 'reversedMinor') })
    const matureAt = fromStorage(() => v.date(new Date(facts.paidAt!.getTime() + rule.holdSeconds * 1000), 'matureAt'))
    const sourceHash = await v.hash({ purchaseId: facts.purchaseId, orderId: facts.orderId, buyerUserId: facts.buyerUserId,
      vendorId: vendor.id, ownerUserId: vendor.ownerUserId, currency: facts.currency, settlementPolicyRef: item.settlementPolicyRef,
      rule, paidAt: facts.paidAt, paymentRef: facts.paymentRef,
      components: components.map(component => ({ itemId: component.itemId, amountMinor: component.amountMinor })) })
    result.push({ original: { ...item, components }, vendor, rule, sourceHash, originalMinor, matureAt })
  }
  return result
}
async function originalCredit<S extends MarketplaceSettlementSchema>(tx: PostgresTransaction<S>, row: EarningRow): Promise<void> {
  if (row.originalMinor === 0n) { integrity(row.creditId === null && row.reversedMinor === 0n); return }
  const credit = await creditAccount(tx, { accountId: row.accountId, ownerRef: row.ownerUserId,
    operationId: earningOperation(row.id, 'credit'), amountMinor: row.originalMinor, currency: row.currency,
    sourceType: 'seller_purchase', sourceId: row.id, matureAt: row.matureAt, withdrawableAt: null })
  integrity(credit.id === row.creditId && credit.amountMinor === row.originalMinor && credit.reversedMinor === row.reversedMinor
    && credit.withdrawableAt?.getTime() === row.withdrawableAt?.getTime())
}
async function applyOriginal<S extends MarketplaceSettlementSchema>(tx: PostgresTransaction<S>, facts: PurchaseSettlementFacts, source: SellerSource): Promise<SellerEarning> {
  const native = await openSellerAccount(tx, source.vendor, facts.currency)
  const [existing] = await tx.select().from(sellerEarning).where(and(eq(sellerEarning.purchaseId, facts.purchaseId), eq(sellerEarning.vendorId, source.vendor.id))).for('update')
  let row = existing
  if (row) {
    earningView(row)
    if (row.sourceHash !== source.sourceHash) throw new SellerSettlementError('SELLER_CONFLICT')
    integrity(row.accountId === native.id && row.ownerUserId === source.vendor.ownerUserId && row.originalMinor === source.originalMinor
      && row.paidAt.getTime() === facts.paidAt!.getTime() && row.paymentRef === facts.paymentRef)
    await originalCredit(tx, row)
  } else {
    const id = crypto.randomUUID()
    const credit = source.originalMinor === 0n ? null : await creditAccount(tx, { accountId: native.id, ownerRef: source.vendor.ownerUserId,
      operationId: earningOperation(id, 'credit'), amountMinor: source.originalMinor, currency: facts.currency,
      sourceType: 'seller_purchase', sourceId: id, matureAt: source.matureAt, withdrawableAt: null })
    const [inserted] = await tx.insert(sellerEarning).values({ id, purchaseId: facts.purchaseId, orderId: facts.orderId, buyerUserId: facts.buyerUserId,
      vendorId: source.vendor.id, ownerUserId: source.vendor.ownerUserId, accountId: native.id, currency: facts.currency,
      settlementPolicyRef: source.original.settlementPolicyRef!, sourceHash: source.sourceHash, originalMinor: source.originalMinor,
      creditId: credit?.id ?? null, paidAt: facts.paidAt!, paymentRef: facts.paymentRef!, matureAt: source.matureAt, createdAt: await now(tx) }).returning()
    integrity(inserted !== undefined && inserted.id === id && inserted.originalMinor === source.originalMinor)
    row = inserted
    await tx.insert(sellerEarningItem).values(source.original.components.map(item => ({ earningId: id, itemId: item.itemId, amountMinor: item.amountMinor })))
  }
  const saved = await earningItems(tx, row)
  integrity(saved.length === source.original.components.length)
  // After a refund that failed at the bank, the buyer still waits for the money. So the seller's share stays taken back, and the
  // refund that is paid instead takes back no more.
  const components = saved.map((item, index) => {
    const observed = source.original.components[index]!
    integrity(item.itemId === observed.itemId && item.amountMinor === observed.amountMinor)
    return observed.refundedMinor < item.refundedMinor ? { ...observed, refundedMinor: item.refundedMinor } : observed
  })
  const reversedMinor = components.reduce((sum, item) => sum + item.refundedMinor, 0n)
  const original = source.original
  if (row.confirmedAt !== null && (row.confirmedAt.getTime() !== original.confirmedAt?.getTime() || row.confirmationRef !== original.confirmationRef)) {
    throw new SellerSettlementError('SELLER_CONFLICT')
  }
  integrity((original.confirmedAt === null) === (original.confirmationRef === null))
  if (original.confirmedAt !== null) integrity(original.confirmedAt >= facts.paidAt!)
  if (reversedMinor > row.reversedMinor) {
    integrity(row.creditId !== null)
    await reverseAccountCredit(tx, { accountId: row.accountId, ownerRef: row.ownerUserId, creditId: row.creditId,
      operationId: earningOperation(row.id, 'reversal', reversedMinor), amountMinor: reversedMinor - row.reversedMinor, currency: row.currency })
    const [credit] = await tx.select().from(accountCredits).where(and(eq(accountCredits.id, row.creditId), eq(accountCredits.accountId, row.accountId)))
    integrity(credit !== undefined && credit.reversedMinor === reversedMinor)
  }
  let withdrawableAt = row.withdrawableAt, authorizationRef = row.authorizationRef
  const anchor = source.rule.withdrawalAnchor === 'paid' ? facts.paidAt : original.confirmedAt
  const evidence = source.rule.withdrawalAnchor === 'paid' ? facts.paymentRef : original.confirmationRef
  if (anchor !== null && row.creditId !== null) {
    integrity(evidence !== null)
    const target = fromStorage(() => v.date(new Date(Math.max(row.matureAt.getTime(), anchor.getTime() + source.rule.withdrawalDelaySeconds * 1000)), 'withdrawableAt'))
    if (withdrawableAt !== null && (withdrawableAt.getTime() !== target.getTime() || authorizationRef !== evidence)) throw new SellerSettlementError('SELLER_CONFLICT')
    if (withdrawableAt === null && reversedMinor < row.originalMinor) {
      const authorized = await authorizeAccountCredit(tx, { accountId: row.accountId, ownerRef: row.ownerUserId }, row.creditId,
        earningOperation(row.id, 'authorization'), target)
      integrity(authorized.withdrawableAt?.getTime() === target.getTime())
      withdrawableAt = target; authorizationRef = evidence
    }
  }
  for (const observed of components) {
    const prior = saved.find(item => item.itemId === observed.itemId)!
    if (observed.refundedMinor === prior.refundedMinor) continue
    const [updated] = await tx.update(sellerEarningItem).set({ refundedMinor: observed.refundedMinor })
      .where(and(eq(sellerEarningItem.earningId, row.id), eq(sellerEarningItem.itemId, observed.itemId), eq(sellerEarningItem.refundedMinor, prior.refundedMinor))).returning()
    integrity(updated !== undefined && updated.amountMinor === observed.amountMinor && updated.refundedMinor === observed.refundedMinor)
  }
  const [updated] = await tx.update(sellerEarning).set({ reversedMinor, confirmedAt: original.confirmedAt,
    confirmationRef: original.confirmationRef, withdrawableAt, authorizationRef }).where(and(eq(sellerEarning.id, row.id),
      eq(sellerEarning.sourceHash, source.sourceHash), eq(sellerEarning.reversedMinor, row.reversedMinor))).returning()
  integrity(updated !== undefined && updated.reversedMinor === reversedMinor && updated.creditId === row.creditId && updated.originalMinor === row.originalMinor
    && updated.accountId === row.accountId && updated.withdrawableAt?.getTime() === withdrawableAt?.getTime()
    && updated.authorizationRef === authorizationRef && updated.confirmationRef === original.confirmationRef)
  await earningItems(tx, updated)
  return earningView(updated)
}
/** Reconciles actual immutable seller obligations without inventing a second account or refund engine. */
export async function reconcileMarketplaceEarnings<S extends MarketplaceSettlementSchema>(tx: PostgresTransaction<S>, deps: PurchaseComposition<S>, purchaseId: string): Promise<SellerEarningsResult> {
  getTransactionIdentity(tx)
  const id = v.uuid(purchaseId, 'purchaseId')
  return safely(() => tx.transaction(async scoped => {
    const facts = await readPurchaseSettlementSource(scoped, deps, id)
    if (facts.state !== 'paid') {
      const [impossible] = await scoped.select({ id: sellerEarning.id }).from(sellerEarning).where(eq(sellerEarning.purchaseId, id)).limit(1)
      integrity(impossible === undefined)
      return { purchaseId: id, items: [] }
    }
    const originals = await sources(scoped, facts)
    const items: SellerEarning[] = []
    for (const item of originals) items.push(await applyOriginal(scoped, facts, item))
    return { purchaseId: id, items }
  }))
}
