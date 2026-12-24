import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { eq, isNull } from 'drizzle-orm'
import { formatCurrency } from '@openprim/i18n/format'
import { formatPayoutAmount } from '@openprim/billing/payouts'
import { createJobs, jobsTable, pushSchema as pushJobs } from '@openprim/jobs'
import { outboxTable } from '@openprim/jobs/outbox'
import { ledgerEntries } from '@openprim/ledger'
import { accountCredits, getAccountBalance } from '@openprim/ledger/accounts'
import { inventoryItem } from '@openprim/commerce-inventory'
import { order } from '@openprim/commerce-orders'
import { getOrderFinance, requestOrderRefund, claimOrderRefundDispatch } from '@openprim/commerce-orders/finance'
import { getPurchase, claimPurchaseCharge, cancelReadyPurchase, recordPurchaseOutcome, recordPurchaseRefundOutcome,
  advancePurchaseShipment, getPurchaseProgramResults, PURCHASE_CHANGED_EVENT, type PurchaseView } from '@openprim/commerce-checkout/purchase'
import { prepareMarketplacePurchase, listMarketplaceDocuments, getMarketplaceDocument } from '@openprim/commerce-marketplace/documents'
import { getSellerProfile, getSellerBalances, listSellerEarnings, listSellerPayouts, getSellerDestinations,
  recordVerifiedSellerDestination, requestSellerPayout, sendSellerPayout, reconcileSellerPayout, getSellerPayout,
  sellerEarning } from '@openprim/commerce-marketplace/settlement'
import { getVendorListing, createVendorListing } from '@openprim/commerce-marketplace/listings'
import { getReferralWelcome } from '@openprim/affiliate/welcome'
import { getAffiliateEnrollment, listProgramLinks } from '@openprim/affiliate/programs'
import { listProgramConversions, programConversion } from '@openprim/affiliate/conversions'
import { PurchaseProvider, usePurchase, revivePurchaseResponse, type PurchaseBrowserClient } from '@openprim/commerce-checkout-react/purchase'
import { SellerSettlementProvider, useSellerSettlement, reviveSellerWorkspace, type SellerWorkspaceClient } from '@openprim/commerce-marketplace-react/settlement'
import { ProgramProvider, usePrograms, reviveProgramWorkspace, type ProgramBrowserClient, type ProgramWorkspace } from '@openprim/affiliate-react'
import { marketplacePurchaseJobs, MarketplaceBlueprintError, isMarketplaceBlueprintError } from '../src/blueprints/marketplace/wiring/purchase-events.js'
import { setupMarketplace, type MarketplaceFixture } from './support/marketplace/setup.js'
import { invoiceReceipt, payoutReceipt } from './support/marketplace/schema.js'
import { databaseTime } from './support/marketplace/source.js'

let fx: MarketplaceFixture
beforeAll(async () => { fx = await setupMarketplace(); await pushJobs(fx.db) })
afterAll(async () => { await fx?.stop() })
const encoded = (value: unknown): string => JSON.stringify(value, (_key, part: unknown) => typeof part === 'bigint' ? part.toString() : part)
const wire = (value: unknown): unknown => JSON.parse(encoded(value))

async function pay(view: PurchaseView, userId: string, interrupt = false): Promise<PurchaseView> {
  const dispatch = await fx.db.transaction(tx => claimPurchaseCharge(tx, fx.documents.purchase, { userId }, view.id))
  expect(dispatch).not.toBeNull()
  if (!dispatch) throw new Error('FIXTURE_DISPATCH_MISSING')
  if (dispatch.request) {
    expect(dispatch.provider).toBe(fx.providers.payment.provider)
    const result = await fx.providers.payment.charge(dispatch.request)
    expect(result.kind).toBe('settled')
  }
  if (interrupt) {
    const unknown = await fx.db.transaction(tx => recordPurchaseOutcome(tx, fx.documents.purchase, view.id, { kind: 'unknown' }))
    expect(unknown.state).toBe('unknown')
    expect(await fx.db.transaction(tx => claimPurchaseCharge(tx, fx.documents.purchase, { userId }, view.id))).toBeNull()
    await expect(fx.db.transaction(tx => cancelReadyPurchase(tx, fx.documents.purchase, { userId }, view.id))).rejects.toBeDefined()
  }
  const evidence = dispatch.request ? await fx.providers.paymentEvidence(dispatch.request.chargeKey)
    : { kind: 'account' as const, currency: view.currency }
  const paid = await fx.db.transaction(tx => recordPurchaseOutcome(tx, fx.documents.purchase, view.id, { kind: 'paid', evidence }))
  expect(await fx.db.transaction(tx => recordPurchaseOutcome(tx, fx.documents.purchase, view.id, { kind: 'paid', evidence }))).toEqual(paid)
  expect(await fx.db.transaction(tx => claimPurchaseCharge(tx, fx.documents.purchase, { userId }, view.id))).toBeNull()
  return paid
}
async function refund(view: PurchaseView, operationId: string, itemId: string, amountMinor: bigint) {
  const requested = await fx.db.transaction(tx => requestOrderRefund(tx, fx.admin, { orderId: view.orderId, operationId, items: [{ itemId, amountMinor }] }))
  const dispatched = await fx.db.transaction(tx => claimOrderRefundDispatch(tx, requested.id))
  if (!dispatched) throw new Error('FIXTURE_REFUND_DISPATCH_MISSING')
  expect(await fx.db.transaction(tx => claimOrderRefundDispatch(tx, requested.id))).toBeNull()
  const evidence = await fx.providers.refundEvidence(dispatched)
  const result = await fx.db.transaction(tx => recordPurchaseRefundOutcome(tx, fx.documents.purchase, view.id, requested.id, evidence))
  expect(await fx.db.transaction(tx => recordPurchaseRefundOutcome(tx, fx.documents.purchase, view.id, requested.id, evidence))).toEqual(result)
  return result
}

function PurchaseProbe() { return createElement('p', null, usePurchase().purchase?.state) }
function SellerProbe() { return createElement('p', null, useSellerSettlement().data?.profile?.name) }
function ProgramProbe() { return createElement('p', null, usePrograms().data?.ownerUserId) }

describe('independent complete marketplace blueprint', () => {
  it('keeps the independent runtime on public owners instead of package-private fixtures or copied money writes', () => {
    const wiring = readFileSync(new URL('../src/blueprints/marketplace/wiring/purchase-events.ts', import.meta.url), 'utf8')
    expect(wiring).not.toMatch(/packages\/[^'"\n]+\/src\//)
    expect(wiring).not.toMatch(/\.(insert|update|delete)\s*\(/)
    expect(wiring).not.toMatch(/\b(?:INSERT INTO|UPDATE|DELETE FROM)\b/)
    for (const name of ['schema', 'migrate', 'source', 'providers', 'setup']) {
      const source = readFileSync(new URL(`./support/marketplace/${name}.ts`, import.meta.url), 'utf8')
      expect(source).not.toMatch(/(?:packages\/[^'"\n]+\/src\/|@openprim\/[^'"\n]+\/src\/)/)
      expect(source).not.toMatch(/from ['"][^'"]*(?:proof-source|test-fixtures|test-helpers)/)
    }
  })

  it('validates the privileged worker identity before it gives out any event handler', () => {
    const base = { db: fx.db, documents: fx.documents, invoices: fx.providers.invoices }
    expect(() => marketplacePurchaseJobs({ ...base, serviceActor: { userId: fx.outsider } })).toThrow(MarketplaceBlueprintError)
    const error = new MarketplaceBlueprintError('BLUEPRINT_SOURCE')
    expect(isMarketplaceBlueprintError(error)).toBe(true)
    expect(isMarketplaceBlueprintError({ name: error.name, code: error.code, message: error.message })).toBe(true)
    expect(isMarketplaceBlueprintError({ name: error.name, code: 'OTHER', message: 'private' })).toBe(false)
  })

  it('composes real seller listings, signup, two-program purchase, earned-credit spend, refunds, payouts and source invoices', async () => {
    const { db, documents, providers } = fx
    expect(fx.sellerA.listing.product.variants).toHaveLength(2)
    expect(fx.sellerB.listing.product.variants).toHaveLength(1)
    expect((await getSellerProfile(db, fx.sellerA.actor))?.status).toBe('approved')
    expect((await getSellerProfile(db, fx.sellerB.actor))?.status).toBe('approved')
    expect(fx.welcome).toMatchObject({ bindingState: 'accepted', incentiveState: 'issued', amountMinor: 100n, beneficiaryUserId: fx.referrer })
    expect(fx.welcome.promotionSealedAt).toBeInstanceOf(Date)
    expect(await getReferralWelcome(db, { userId: fx.referrer }, { userId: fx.buyer, programKey: 'friends' })).toBeNull()
    await expect(getVendorListing(db, fx.sellerB.actor, fx.sellerA.listing.product.id)).rejects.toBeDefined()

    const input = fx.input('original-sale')
    if (!fx.welcome.promotionCode) throw new Error('FIXTURE_WELCOME_CODE_MISSING')
    input.promotion = { code: fx.welcome.promotionCode, vendorId: null }
    const quote = await db.transaction(tx => prepareMarketplacePurchase(tx, documents, { userId: fx.buyer }, input, fx.attribution))
    expect(quote).toMatchObject({ state: 'ready', currency: 'USD', totalMinor: 1650n, creditMinor: 0n, externalMinor: 1650n })
    expect(quote.order).toMatchObject({ subtotal: 1500n, shipping: 100n, discount: 100n, tax: 150n, total: 1650n })
    expect(await db.transaction(tx => prepareMarketplacePurchase(tx, documents, { userId: fx.buyer }, input, fx.attribution))).toEqual(quote)
    expect(await db.select().from(order)).toHaveLength(1)
    expect(await db.select().from(ledgerEntries)).toHaveLength(0)
    const originalFinance = await getOrderFinance(db, fx.admin, quote.orderId)
    expect(originalFinance?.items.reduce((sum, item) => sum + item.totalMinor, 0n)).toBe(1650n)
    expect(originalFinance?.items.reduce((sum, item) => sum + item.vendorShareMinor, 0n)).toBe(1300n)
    expect(await getPurchase(db, { userId: fx.outsider }, quote.id)).toBeNull()
    const paid = await pay(quote, fx.buyer, true)
    expect(providers.controls.chargeCalls).toBe(1)
    expect(paid.shipments).toHaveLength(2)
    const events = await db.select().from(outboxTable).where(eq(outboxTable.aggregateId, paid.id))
    expect(events).toHaveLength(1)
    const originalEvent = events[0]!
    const serviceActor = { ...fx.admin }
    let lastError: unknown
    const jobs = createJobs({
      db, outbox: true, handlers: marketplacePurchaseJobs({ db, documents, invoices: providers.invoices, serviceActor }), onError: (error) => { lastError = error },
    })
    const [done, failed] = [{ done: 1, failed: 0 }, { done: 0, failed: 1 }]
    const originalJob = async () => (await db.select().from(jobsTable).where(eq(jobsTable.id, originalEvent.id)))[0]
    /** Runs a job that has failed before its next try is due. */
    const again = async () => {
      await db.update(jobsTable).set({ scheduledFor: new Date() }).where(eq(jobsTable.id, originalEvent.id))
      return jobs.run()
    }
    // The handlers capture their authenticated service identity, not a later caller mutation.
    serviceActor.userId = fx.outsider; serviceActor.isAdmin = false
    providers.controls.failInvoice = true
    providers.controls.hideInvoiceReceipt = true
    expect(await jobs.run()).toEqual(failed)
    expect(lastError).toMatchObject({ code: 'BLUEPRINT_DOCUMENT_UNRESOLVED' })
    expect(await originalJob()).toMatchObject({ status: 'pending', attempts: 1 })
    const originalRemoteInvoices = await db.select().from(invoiceReceipt)
    expect(originalRemoteInvoices).toHaveLength(1)
    expect(providers.controls.invoiceCalls).toBe(1)
    const earnedBeforeRetry = await db.select().from(accountCredits)
    const sellersBeforeRetry = await db.select().from(sellerEarning)
    expect(sellersBeforeRetry).toHaveLength(2)
    expect(earnedBeforeRetry.length).toBeGreaterThanOrEqual(4)
    providers.controls.failInvoice = false
    expect(await again()).toEqual(failed)
    expect(lastError).toMatchObject({ code: 'BLUEPRINT_DOCUMENT_UNRESOLVED' })
    expect(await originalJob()).toMatchObject({ status: 'pending', attempts: 2 })
    expect(providers.controls.invoiceCalls).toBe(1)
    expect(providers.controls.invoiceReads).toBe(1)
    expect(await db.select().from(invoiceReceipt)).toEqual(originalRemoteInvoices)
    providers.controls.hideInvoiceReceipt = false
    expect(await again()).toEqual(done)
    expect(providers.controls.invoiceCalls).toBe(2)
    expect(providers.controls.invoiceReads).toBe(2)
    expect(await again()).toEqual({ done: 0, failed: 0 })
    const replay = originalEvent.payload as Parameters<typeof jobs.add>[2]
    await jobs.add(db, PURCHASE_CHANGED_EVENT, replay)
    expect(await jobs.run()).toEqual(done)
    expect((await db.select().from(accountCredits)).map(row => row.id).sort()).toEqual(earnedBeforeRetry.map(row => row.id).sort())
    expect((await db.select().from(sellerEarning)).map(row => row.id).sort()).toEqual(sellersBeforeRetry.map(row => row.id).sort())
    expect(await db.select().from(invoiceReceipt)).toHaveLength(2)
    const saleDocuments = await listMarketplaceDocuments(db, documents.policy, { userId: fx.buyer }, { limit: 100, purchaseId: paid.id })
    expect(saleDocuments.items).toHaveLength(2)
    expect(saleDocuments.items.some(item => item.document.result?.documentId === originalRemoteInvoices[0]!.result.documentId)).toBe(true)
    expect(saleDocuments.items.reduce((sum, item) => sum + item.document.totalMinor, 0n)).toBe(1650n)
    for (const document of saleDocuments.items) {
      expect(document.document.state).toBe('issued')
      expect(await getMarketplaceDocument(db, documents.policy, { userId: fx.outsider }, document.id)).toBeNull()
      expect(encoded(document)).not.toContain(fx.sellerA.credential)
      expect(encoded(document)).not.toContain(fx.sellerB.credential)
    }
    const programResult = await getPurchaseProgramResults(db, { userId: fx.buyer }, paid.id)
    const friend = programResult?.conversions.find(item => item.programKey === 'friends')
    const partner = programResult?.conversions.find(item => item.programKey === 'partners')
    expect(friend).toMatchObject({ state: 'credited', creditedMinor: 69n, beneficiaryUserId: fx.referrer, withdrawableAt: null })
    expect(partner).toMatchObject({ state: 'credited', creditedMinor: 69n, beneficiaryUserId: fx.affiliate, withdrawableAt: null })
    if (!friend?.accountId || !partner?.accountId) throw new Error('FIXTURE_NATIVE_EARNED_ACCOUNT_MISSING')
    const friendTarget = { accountId: friend.accountId, ownerRef: fx.referrer }, partnerTarget = { accountId: partner.accountId, ownerRef: fx.affiliate }
    expect((await getAccountBalance(db, friendTarget)).maturedMinor).toBe(69n)
    expect((await getAccountBalance(db, friendTarget)).withdrawableMinor).toBe(0n)
    expect((await getSellerBalances(db, fx.sellerA.actor))[0]?.withdrawableMinor).toBe(0n)

    const deliverPending = async () => { expect((await jobs.run()).failed).toBe(0) }
    for (const shipment of paid.shipments) {
      const seller = shipment.vendorId === fx.sellerA.vendorId ? fx.sellerA : fx.sellerB
      const actor = { userId: seller.actor.userId, vendorId: seller.vendorId }
      await db.transaction(tx => advancePurchaseShipment(tx, documents.purchase, actor, { purchaseId: paid.id, shipmentId: shipment.shipmentId, operationId: 'dispatch', command: { kind: 'dispatch' } }))
      await db.transaction(tx => advancePurchaseShipment(tx, documents.purchase, actor, { purchaseId: paid.id, shipmentId: shipment.shipmentId, operationId: 'reported', command: { kind: 'delivery-reported' } }))
    }
    await deliverPending()
    expect((await getAccountBalance(db, partnerTarget)).withdrawableMinor).toBe(0n)
    for (const shipment of paid.shipments) {
      await db.transaction(tx => advancePurchaseShipment(tx, documents.purchase, { userId: fx.buyer }, { purchaseId: paid.id,
        shipmentId: shipment.shipmentId, operationId: 'confirmed', command: { kind: 'confirm-receipt' } }))
    }
    await deliverPending()
    expect((await getAccountBalance(db, partnerTarget)).withdrawableMinor).toBe(69n)
    expect((await getSellerBalances(db, fx.sellerA.actor))[0]?.withdrawableMinor).toBe(900n)
    expect((await getSellerBalances(db, fx.sellerB.actor))[0]?.withdrawableMinor).toBe(400n)
    expect(await db.select().from(invoiceReceipt)).toHaveLength(2)

    // Store credit comes from a real attributed purchase, never a fixture balance insertion.
    const spend = fx.input('spend-earned-credit'); spend.credit = { accountId: friend.accountId, amountMinor: 50n }
    const secondary = await db.transaction(tx => prepareMarketplacePurchase(tx, documents, { userId: fx.referrer }, spend, { visitorRef: `visitor_${fx.referrer}`, receipts: [] }))
    expect(secondary).toMatchObject({ totalMinor: 1760n, creditMinor: 50n, externalMinor: 1710n })
    const paidSecondary = await pay(secondary, fx.referrer)
    await deliverPending()
    expect((await getAccountBalance(db, friendTarget)).maturedMinor).toBe(19n)
    const secondaryFinance = await getOrderFinance(db, fx.admin, secondary.orderId)
    const firstItem = secondaryFinance!.items.find(item => item.orderLineId === secondary.lines.find(line => line.vendorId === fx.sellerA.vendorId)?.orderLineId)!
    expect(firstItem.totalMinor).toBe(1100n)
    const partial = await refund(paidSecondary, 'partial-original-credit', firstItem.id, 550n)
    expect(partial.externalMinor + partial.creditMinor).toBe(550n)
    expect(partial.creditMinor).toBeGreaterThan(0n)
    await deliverPending()
    expect((await getAccountBalance(db, friendTarget)).maturedMinor).toBe(19n + partial.creditMinor)
    expect((await getAccountBalance(db, friendTarget)).lifetimeEarnedMinor).toBe(69n)
    const originalItem = originalFinance!.items.find(item => item.orderLineId === quote.lines.find(line => line.vendorId === fx.sellerA.vendorId)?.orderLineId)!
    await expect(db.transaction(tx => requestOrderRefund(tx, { ...fx.sellerB.actor, vendorId: fx.sellerB.vendorId }, {
      orderId: paid.orderId, operationId: 'foreign-component', items: [{ itemId: originalItem.id, amountMinor: 1n }],
    }))).rejects.toMatchObject({ code: 'ORDER_FINANCE_NOT_FOUND' })
    const originalRefund = await refund(paid, 'refund-reward-component', originalItem.id, originalItem.totalMinor)
    await deliverPending()
    const reversed = (await getPurchaseProgramResults(db, { userId: fx.buyer }, paid.id))!
    expect(reversed.conversions.find(item => item.id === friend.id)).toMatchObject({ creditedMinor: 69n, reversedMinor: 46n })
    expect(reversed.conversions.find(item => item.id === partner.id)).toMatchObject({ creditedMinor: 69n, reversedMinor: 46n })
    expect((await getAccountBalance(db, partnerTarget)).maturedMinor).toBe(23n)
    const spentReward = await getAccountBalance(db, friendTarget)
    expect(spentReward.maturedMinor).toBe(0n)
    expect(spentReward.carriedDebtMinor).toBe(46n - (19n + partial.creditMinor))
    const refundDocs = (await listMarketplaceDocuments(db, documents.policy, { userId: fx.buyer }, { limit: 100, purchaseId: paid.id })).items.filter(item => item.refundId === originalRefund.id)
    expect(refundDocs).toHaveLength(1)
    expect(refundDocs[0]?.document.totalMinor).toBe(originalRefund.amountMinor)
    expect(refundDocs[0]?.document.originalDocumentId).not.toBeNull()
    await expect(db.transaction(tx => requestOrderRefund(tx, fx.admin, { orderId: paid.orderId, operationId: 'over-refund', items: [{ itemId: originalItem.id, amountMinor: 1n }] })))
      .rejects.toMatchObject({ code: 'ORDER_FINANCE_REFUND_EXCEEDS_ITEM' })
    expect((await db.select().from(inventoryItem).where(eq(inventoryItem.skuId, fx.sellerA.selected.id)))[0]?.quantitySold).toBe(2)

    const verifiedAt = await databaseTime(db)
    const destination = await db.transaction(tx => recordVerifiedSellerDestination(tx, { vendorId: fx.sellerB.vendorId,
      operationId: 'verified-destination', provider: 'fixture', currency: 'USD', recipient: { kind: 'account', id: 'verified_seller_b' },
      verifiedOwnerUserId: fx.sellerB.actor.userId, verificationRef: 'provider_identity_fixture', verifiedAt }))
    const payout = await db.transaction(tx => requestSellerPayout(tx, fx.sellerB.actor, { operationId: 'original-payout', currency: 'USD', amountMinor: 100n }))
    expect(payout.destinationId).toBe(destination.id)
    const reserved = (await getSellerBalances(db, fx.sellerB.actor))[0]!
    const uncertain = await sendSellerPayout(db, providers.payouts, fx.admin, payout.payoutId)
    expect(uncertain.state).toBe('unknown')
    expect((await sendSellerPayout(db, providers.payouts, fx.admin, payout.payoutId)).state).toBe('unknown')
    expect(providers.controls.payoutCalls).toBe(1)
    expect((await getSellerBalances(db, fx.sellerB.actor))[0]).toEqual(reserved)
    expect(await getSellerPayout(db, fx.sellerA.actor, payout.payoutId)).toBeNull()
    await db.update(payoutReceipt).set({ paid: true }).where(eq(payoutReceipt.payoutId, payout.payoutId))
    expect((await reconcileSellerPayout(db, providers.payouts, fx.admin, payout.payoutId)).state).toBe('paid')
    expect(providers.controls.payoutCalls).toBe(1)

    // A distinct explicit market exercises the same compiled financial and invoice owners.
    const european = await db.transaction(tx => prepareMarketplacePurchase(tx, documents, { userId: fx.outsider }, fx.input('european-sale', 'eu-fixture'), { visitorRef: `visitor_${fx.outsider}`, receipts: [] }))
    expect(european).toMatchObject({ currency: 'EUR', totalMinor: 1920n })
    expect(formatCurrency('de-DE', Number(formatPayoutAmount(european.totalMinor, 2)), 'EUR')).toContain('19,20')
    const paidEuropean = await pay(european, fx.outsider)
    await deliverPending()
    const europeanDocs = await listMarketplaceDocuments(db, documents.policy, { userId: fx.outsider }, { limit: 100, purchaseId: european.id })
    expect(europeanDocs.items.every(item => item.document.currency === 'EUR' && item.document.language === 'de')).toBe(true)
    expect(europeanDocs.items.reduce((sum, item) => sum + item.document.totalMinor, 0n)).toBe(1920n)
    const beforeUnsupported = (await db.select().from(order)).length
    const unsupported = fx.input('unsupported'); unsupported.destinationCountry = 'CA'; unsupported.address!.country = 'CA'
    await expect(db.transaction(tx => prepareMarketplacePurchase(tx, documents, { userId: fx.outsider }, unsupported, { visitorRef: `visitor_${fx.outsider}`, receipts: [] }))).rejects.toBeDefined()
    const euroOnly = await db.transaction(tx => createVendorListing(tx, fx.sellerA.actor, {
      product: { kind: 'physical', slug: 'euro-only', title: 'Euro only', status: 'active', media: [], tags: [] },
      variants: [{ sku: 'EUR-ONLY', status: 'active', attributes: {}, quantityTotal: 2, prices: [{ currency: 'EUR', amount: 1200n, priceMode: 'inclusive' }] }],
    }))
    const mixed = fx.input('mixed-currency'); mixed.lines = [{ variantId: euroOnly.product.variants[0]!.id, quantity: 1 }, mixed.lines[1]!]
    await expect(db.transaction(tx => prepareMarketplacePurchase(tx, documents, { userId: fx.outsider }, mixed, { visitorRef: `visitor_${fx.outsider}`, receipts: [] }))).rejects.toBeDefined()
    expect((await db.select().from(order)).length).toBe(beforeUnsupported)
    expect(providers.controls.chargeCalls).toBe(3)

    const totalsBeforeForgedEvent = await db.select().from(ledgerEntries)
    for (const forged of [
      { purchaseId: paid.id, orderId: crypto.randomUUID(), event: { kind: 'paid' } },
      { purchaseId: paid.id, orderId: paid.orderId, event: { kind: 'refund', refundId: crypto.randomUUID() } },
      { purchaseId: paid.id, orderId: paid.orderId, event: { kind: 'shipment', shipmentId: paid.shipments[0]!.shipmentId, operationId: 'invented-operation' } },
    ] as (typeof replay)[]) {
      await jobs.add(db, PURCHASE_CHANGED_EVENT, forged)
      expect(await jobs.run()).toEqual(failed)
      expect(lastError).toMatchObject({ code: 'BLUEPRINT_SOURCE' })
    }
    expect(await db.select().from(ledgerEntries)).toHaveLength(totalsBeforeForgedEvent.length)

    // Compiled browser entrypoints consume the same real data; SSR must not call a transport.
    let browserCalls = 0
    const noRequest = async (): Promise<unknown> => { browserCalls++; throw new Error('SSR_MUST_NOT_REQUEST') }
    const purchaseClient: PurchaseBrowserClient = { prepare: noRequest, commit: noRequest, read: noRequest, cancel: noRequest }
    const currentPurchase = (await getPurchase(db, { userId: fx.outsider }, paidEuropean.id))!
    const response = revivePurchaseResponse(wire({ purchase: currentPurchase, paymentAction: null }))
    expect(renderToString(createElement(PurchaseProvider, { client: purchaseClient, buyerUserId: fx.outsider, scopeKey: 'native-session', initialResponse: response, children: createElement(PurchaseProbe) }))).toContain('paid')
    const sellerWorkspace = reviveSellerWorkspace(wire({ profile: await getSellerProfile(db, fx.sellerB.actor),
      balances: await getSellerBalances(db, fx.sellerB.actor), earnings: await listSellerEarnings(db, fx.sellerB.actor, { limit: 100 }),
      payouts: await listSellerPayouts(db, fx.sellerB.actor, { limit: 100 }), destinations: await getSellerDestinations(db, fx.sellerB.actor) }))
    const sellerClient: SellerWorkspaceClient = { read: noRequest, apply: noRequest, saveShipping: noRequest, requestPayout: noRequest, cancelPayout: noRequest, mature: noRequest }
    expect(renderToString(createElement(SellerSettlementProvider, { client: sellerClient, userId: fx.sellerB.actor.userId, scopeKey: 'native-seller', initialData: sellerWorkspace, children: createElement(SellerProbe) }))).toContain('Seller B')
    const programWorkspace: ProgramWorkspace = { ownerUserId: fx.affiliate,
      programs: [{ programKey: 'partners', kind: 'affiliate', currency: 'USD', accountPurpose: 'affiliate-earnings', accountKind: 'cash', termsVersion: 'terms-v1' }],
      enrollment: await getAffiliateEnrollment(db, { userId: fx.affiliate }, fx.affiliate),
      links: await listProgramLinks(db, { userId: fx.affiliate }, { ownerUserId: fx.affiliate, limit: 100 }),
      conversions: await listProgramConversions(db, { userId: fx.affiliate }, { ownerUserId: fx.affiliate, limit: 100 }),
      welcomes: [], balances: [await getAccountBalance(db, partnerTarget)], payouts: [] }
    const programClient: ProgramBrowserClient = { read: noRequest, enroll: noRequest, createLink: noRequest, setLinkActive: noRequest,
      requestPayout: noRequest, cancelPayout: noRequest, mature: noRequest }
    expect(renderToString(createElement(ProgramProvider, { client: programClient, userId: fx.affiliate, scopeKey: 'native-partner', initialData: reviveProgramWorkspace(wire(programWorkspace)), children: createElement(ProgramProbe) }))).toContain(fx.affiliate)
    expect(browserCalls).toBe(0)
    expect((await db.select().from(outboxTable).where(isNull(outboxTable.processedAt)))).toHaveLength(0)
    expect((await db.select().from(programConversion)).some(row => row.creditedMinor > 0n)).toBe(true)
  })
})
