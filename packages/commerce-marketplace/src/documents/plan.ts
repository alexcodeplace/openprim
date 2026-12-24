import { and, eq } from 'drizzle-orm'
import { getTransactionIdentity, type PostgresTransaction } from '@openprim/db'
import { preparePurchase, type PreparePurchaseInput, type PurchaseAttributionFacts, type PurchaseView } from '../purchase.js'
import type { Actor } from '@openprim/util/actor'
import { vendorById, now } from '../settlement/rows.js'
import { marketplaceInvoiceSelection, marketplaceInvoiceCurrent, purchaseInvoicePlan, type MarketplaceDocumentsSchema } from './schema.js'
import type { MarketplaceDocumentDependencies, MarketplaceDocumentRule } from './types.js'
import { integrity, safely, unconfigured } from './errors.js'
import { checkedIssuer, selectionView } from './issuers.js'
import { checkedPlans, components, loadSource, planHash, type Source, type PlanRow } from './source.js'
import { saleLines } from './build.js'
import * as capture from './capture.js'
import * as v from './validate.js'

interface Slice { vendorId: string | null; sellerOwnerUserId: string | null; issuerId: string }
async function selectedIssuers<S extends MarketplaceDocumentsSchema>(tx: PostgresTransaction<S>, source: Source,
  deps: MarketplaceDocumentDependencies<S>, rule: MarketplaceDocumentRule): Promise<Slice[]> {
  const result: Slice[] = []
  if (rule.mode === 'platform') {
    integrity(rule.platformIssuerId !== null)
    result.push({ vendorId: null, sellerOwnerUserId: null, issuerId: rule.platformIssuerId })
  } else {
    for (const original of [...source.vendors].sort((a, b) => a.vendorId < b.vendorId ? -1 : a.vendorId > b.vendorId ? 1 : 0)) {
      const vendor = await vendorById(tx, original.vendorId, true)
      integrity(vendor !== null && vendor.ownerUserId === original.ownerUserId)
      const [current] = await tx.select({ selection: marketplaceInvoiceSelection }).from(marketplaceInvoiceCurrent)
        .innerJoin(marketplaceInvoiceSelection, eq(marketplaceInvoiceSelection.id, marketplaceInvoiceCurrent.selectionId))
        .where(and(eq(marketplaceInvoiceCurrent.vendorId, vendor.id), eq(marketplaceInvoiceCurrent.marketplaceKey, deps.policy.marketplaceKey),
          eq(marketplaceInvoiceCurrent.currency, source.purchase.currency))).limit(1)
      if (!current) throw unconfigured('issuer', `Seller ${vendor.id} has chosen no invoice account for ${source.purchase.currency}`)
      const selection = current.selection
      await selectionView(selection)
      integrity(selection.vendorId === vendor.id && selection.marketplaceKey === deps.policy.marketplaceKey && selection.ownerUserId === vendor.ownerUserId)
      if (selection.currency !== rule.currency || selection.language !== rule.language) {
        throw unconfigured('issuer', `The invoice account of seller ${vendor.id} is not for ${rule.currency} and ${rule.language}, as your policy asks`)
      }
      result.push({ vendorId: vendor.id, sellerOwnerUserId: vendor.ownerUserId, issuerId: selection.issuerId })
    }
  }
  // All vendor locks precede issuer locks. The same stable issuer ordering is used for every new plan.
  for (const slice of [...result].sort((a, b) => a.issuerId < b.issuerId ? -1 : a.issuerId > b.issuerId ? 1 : 0)) {
    await checkedIssuer(tx, deps.policy, slice.vendorId, slice.issuerId, rule.currency, rule.language, true, true)
  }
  return result
}
/** Invoice policy capture and existing purchase reservations either both commit or both roll back. */
export async function prepareMarketplacePurchase<S extends MarketplaceDocumentsSchema>(tx: PostgresTransaction<S>, depsValue: MarketplaceDocumentDependencies<S>,
  actorValue: Actor, inputValue: PreparePurchaseInput, attributionValue: PurchaseAttributionFacts): Promise<PurchaseView> {
  getTransactionIdentity(tx)
  const deps = capture.dependencies(depsValue), actor = v.actor(actorValue)
  const input = capture.purchaseInput(inputValue), attribution = capture.attribution(attributionValue)
  return safely(() => tx.transaction(async scoped => {
    const purchase = await preparePurchase(scoped, deps.purchase, actor, input, attribution)
    const source = await loadSource(scoped, deps, purchase.id)
    const [existing] = await scoped.select({ id: purchaseInvoicePlan.id }).from(purchaseInvoicePlan)
      .where(eq(purchaseInvoicePlan.purchaseId, purchase.id)).limit(1)
    if (existing) {
      await checkedPlans(scoped, source, deps.policy.marketplaceKey)
      return purchase
    }
    if (purchase.state !== 'ready') throw unconfigured('purchase', `Purchase ${purchase.id} was made without invoices`)
    const rule = deps.policy.rules.find(item => item.currency === purchase.currency)
    if (!rule) throw unconfigured('policy', `Your policy has no rule for ${purchase.currency}`)
    const slices = await selectedIssuers(scoped, source, deps, rule)
    const value = await deps.parties.readBuyerParty(scoped, purchase.buyerUserId)
    if (value === null) throw unconfigured('buyerParty', `parties.readBuyerParty has nobody for buyer ${purchase.buyerUserId}`)
    const party = v.party(value), createdAt = await now(scoped)
    for (const slice of slices) {
      const items = components(source, slice.vendorId)
      const row: PlanRow = { id: crypto.randomUUID(), purchaseId: purchase.id, orderId: purchase.orderId, buyerUserId: purchase.buyerUserId,
        marketplaceKey: deps.policy.marketplaceKey, policyVersion: deps.policy.version, scopeKey: slice.vendorId ?? 'platform', ...slice,
        currency: rule.currency, language: rule.language, ruleMode: rule.mode, documentType: rule.documentType,
        externalPaymentMethod: rule.externalPaymentMethod, customerName: party.name, customerEmail: party.email ?? null, customerTaxId: party.taxId ?? null,
        totalMinor: items.reduce((sum, item) => sum + item.item.totalMinor, 0n), taxMinor: items.reduce((sum, item) => sum + item.item.taxMinor, 0n),
        sourceHash: '', createdAt }
      saleLines(source, row)
      row.sourceHash = await planHash(source, row)
      const [saved] = await scoped.insert(purchaseInvoicePlan).values(row).returning()
      integrity(saved !== undefined && saved.id === row.id && saved.sourceHash === row.sourceHash)
    }
    await checkedPlans(scoped, source, deps.policy.marketplaceKey)
    return purchase
  }))
}
