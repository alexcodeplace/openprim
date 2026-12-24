import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { and, eq, sql } from 'drizzle-orm'
import { isTransactionCapabilityError, type PostgresTransaction } from '@openprim/db'
import { product, variant, variantPrice } from '@openprim/commerce-catalog'
import { inventoryItem, stockReservation, sweepStaleReservations } from '@openprim/commerce-inventory'
import { order, orderLine, orderStep } from '@openprim/commerce-orders'
import { bindOrderFinance, getOrderFinance, requestOrderRefund, claimOrderRefundDispatch, recordOrderRefundOutcome,
  orderFinance, type OrderPaymentEvidence } from '@openprim/commerce-orders/finance'
import { createPromotion, promo, promoReservation } from '@openprim/commerce-promotions'
import { openAccount, creditAccount, getAccountBalance, ledgerAccounts } from '@openprim/ledger/accounts'
import { ledgerEntries } from '@openprim/ledger'
import { createProgramLink, enrollAffiliate, recordProgramClick } from './programs.js'
import { getProgramConversion, programConversion } from './conversions.js'
import { issueReferralWelcome } from './welcome.js'
import { _resetVelocityMap } from '@openprim/affiliate/security'
import { resetAdaptersForTest, resetFraudAdapterRegistrationForTest } from '@openprim/affiliate/fraud'
import { advanceManualShipment, manualShipment, manualShipmentEvent, issuePickupProof } from './manual.js'
import { shipment } from '@openprim/commerce-fulfillment'
import { createJobs, pushSchema as pushJobs } from '@openprim/jobs'
import { outboxTable } from '@openprim/jobs/outbox'
import { system } from '@openprim/util/actor'
import {
  preparePurchase, claimPurchaseCharge, recordPurchaseOutcome, recordPurchaseRefundOutcome, advancePurchaseShipment, cancelReadyPurchase, getPurchase, getBuyerPurchaseByOperation, listBuyerPurchases,
  listPurchasesForReconciliation, queuePurchaseReconciliation, reconcilePurchasePrograms, getPurchaseProgramResults,
  pushPurchaseSchema, PURCHASE_CHANGED_EVENT, purchaseChangedEventSchema, PurchaseError, isPurchaseError,
  purchaseSession, purchaseLine, purchaseDelivery, purchaseProgram,
  type PurchaseComposition, type PurchaseView, type PurchaseOutcome,
} from './purchase.js'
import { makePurchaseFixture, resetPurchaseFixture, deps, request, attribution, address, customer, seller, signupRecord, signupReader,
  BUYER, OTHER, OWNER_A, OWNER_B, VENDOR_A, VENDOR_B, PRODUCT_A, SKU_A, SKU_B, REFERRER,
  type PurchaseFixtureDb, type PurchaseFixtureSchema } from './purchase-fixture.test-support.js'

let db: PurchaseFixtureDb
beforeAll(async () => { db = await makePurchaseFixture() })
beforeEach(async () => {
  _resetVelocityMap(); resetAdaptersForTest(); resetFraudAdapterRegistrationForTest()
  await resetPurchaseFixture(db)
})
afterAll(async () => { await db?.$client.close(); resetAdaptersForTest(); resetFraudAdapterRegistrationForTest() })
const actor = { userId: BUYER, capabilities: [] }
const prepare = (config = deps(), input = request(), proof = attribution) => db.transaction(tx => preparePurchase(tx, config, actor, input, proof))
const claim = (view: PurchaseView, config = deps()) => db.transaction(tx => claimPurchaseCharge(tx, config, actor, view.id))
function proof(view: PurchaseView): OrderPaymentEvidence {
  return view.externalMinor === 0n ? { kind: 'account', currency: view.currency }
    : { kind: 'provider', provider: 'fixture', providerRef: `payment-${view.id}`, amountMinor: view.externalMinor, currency: view.currency, settledAt: new Date() }
}
async function pay(view: PurchaseView, config = deps()) {
  await claim(view, config)
  const evidence = proof(view)
  const result = await db.transaction(tx => recordPurchaseOutcome(tx, config, view.id, { kind: 'paid', evidence }))
  return { result, evidence }
}
async function credit(amountMinor = 3000n, ownerRef = BUYER, purpose = 'referral-credit') {
  return db.transaction(async tx => {
    const account = await openAccount(tx, { ownerRef, purpose, currency: 'USD', kind: 'credit' })
    await creditAccount(tx, { accountId: account.id, ownerRef, operationId: 'seed-credit', amountMinor, currency: 'USD', sourceType: 'fixture', sourceId: 'seed', matureAt: new Date(0), withdrawableAt: null })
    return { accountId: account.id, ownerRef }
  })
}
async function campaign(vendorId: string | null = null, basisPoints = 1000, first = false) {
  return db.transaction(tx => createPromotion(tx, { vendorId }, { operationId: crypto.randomUUID(),
    definition: { code: vendorId === null ? 'PROMO' : 'VENDORPROMO', kind: 'percentage', percent: basisPoints / 100,
      scope: { kind: 'all' }, eligibility: { firstPurchaseOnly: first }, active: true, maxUses: 5, perUserCap: 1 }, recipientUserIds: [] }))
}
async function partners() {
  const config = deps()
  config.markets[0]!.programKeys = ['partners']
  config.programs = [{ programKey: 'partners', source: 'receipt', budgetBasisPoints: 5000,
    policy: { programKey: 'partners', version: 'partners-v1', kind: 'affiliate', currency: 'USD', attributionModel: 'last-click',
      firstPurchaseOnly: false, maxOrdersPerBuyer: 2, earningWindowSeconds: 86400, accountPurpose: 'affiliate-earnings',
      accountKind: 'cash', maturityAnchor: 'paid', holdSeconds: 0, withdrawalAnchor: 'confirmed', withdrawalDelaySeconds: 0 } }]
  await db.transaction(tx => enrollAffiliate(tx, { userId: REFERRER, capabilities: [] }, { accepted: true, termsVersion: 'terms-v1' }))
  const link = await db.transaction(tx => createProgramLink(tx, { userId: REFERRER, capabilities: [] }, { operationId: 'partner-link', programKey: 'partners', kind: 'affiliate', targetPath: '/products' }))
  const click = await db.transaction(tx => recordProgramClick(tx, { code: link.code, operationId: 'visitor-click', visitorRef: attribution.visitorRef, windowSeconds: 86400,
    security: { ipHash: '0123456789abcdef', refererUrl: 'https://publisher.example/story', userAgent: 'FixtureBrowser', country: 'US',
      secFetch: { secFetchMode: 'navigate', secFetchDest: 'document', secFetchSite: 'cross-site' },
      settings: { allowedCountries: ['US'], brandKeywordBlocklist: [], disallowedRefererHosts: [], couponDomains: [] } } }))
  if (!click.accepted) throw new Error('Actual fixture click rejected')
  return { config, proof: { visitorRef: attribution.visitorRef, receipts: [{ programKey: 'partners', receiptId: click.receiptId }] } }
}

describe('complete physical purchase composition', () => {
  it('recovers the exact original buyer operation without inventing another source or effect', async () => {
    const input = request('lost-response'), view = await prepare(deps(), input)
    expect(await getBuyerPurchaseByOperation(db, actor, input.operationId)).toEqual(view)
    expect(await getBuyerPurchaseByOperation(db, actor, 'absent-operation')).toBeNull()
    expect(await getBuyerPurchaseByOperation(db, { userId: OTHER, capabilities: [] }, input.operationId)).toBeNull()
    expect(await getBuyerPurchaseByOperation(db, { userId: OTHER, capabilities: ['orders.manage', 'vendors.manage', 'affiliate.manage'] }, input.operationId)).toBeNull()
    const { result } = await pay(view)
    expect(await getBuyerPurchaseByOperation(db, actor, input.operationId)).toEqual(result)
    expect(await getBuyerPurchaseByOperation(db, { userId: BUYER, capabilities: ['orders.manage', 'vendors.manage', 'affiliate.manage'] }, input.operationId)).toEqual(result)
    expect(await db.select().from(purchaseSession)).toHaveLength(1)
    expect(await db.select().from(order)).toHaveLength(1)
    expect(await db.select().from(stockReservation)).toHaveLength(2)
    expect(await db.select().from(outboxTable)).toHaveLength(1)
  })

  it('needs the settings for fraud checks only for partner programs', async () => {
    const without = <T extends PurchaseComposition<PurchaseFixtureSchema>>(config: T) => ({ ...config, fraudHost: undefined, fraudConfig: undefined })
    expect(await prepare(without(deps()))).toMatchObject({ state: 'ready' })
    const { config, proof } = await partners()
    await expect(prepare(without(config), request('second'), proof)).rejects.toMatchObject({ code: 'PURCHASE_INVALID_INPUT', field: 'fraudHost' })
    await expect(prepare({ ...config, fraudConfig: undefined }, request('second'), proof)).rejects.toMatchObject({ code: 'PURCHASE_INVALID_INPUT', field: 'fraudConfig' })
  })

  it('makes no order for an amount that the provider of the market can never take', async () => {
    const checkAmount = vi.fn((amount: bigint, currency: string) => { if (amount === 1760n) throw new Error(`never ${amount} ${currency}`) })
    const config = { ...deps(), payments: [{ provider: 'other', checkAmount: () => { throw new Error('not asked') } }, { provider: 'fixture', checkAmount }] }
    await expect(prepare(config)).rejects.toMatchObject({ code: 'PURCHASE_UNAVAILABLE', field: 'externalMinor', message: 'never 1760 USD' })
    expect(await db.select().from(order)).toEqual([])
    expect(await db.select().from(purchaseSession)).toEqual([])
    expect(await db.select().from(stockReservation)).toEqual([])
    // Store credit pays a part, so the provider takes another amount.
    const { accountId } = await credit()
    expect((await prepare(config, { ...request(), credit: { accountId, amountMinor: 60n } })).externalMinor).toBe(1700n)
    expect(checkAmount).toHaveBeenLastCalledWith(1700n, 'USD')
  })

  it('accepts a payment whose provider reports the time in whole seconds, but not one from before the commit', async () => {
    const view = await prepare()
    await claim(view)
    const [session] = await db.select().from(purchaseSession).where(eq(purchaseSession.id, view.id))
    const second = Math.floor(session!.committedAt!.getTime() / 1000) * 1000
    const paidAt = (ms: number) => db.transaction(tx => recordPurchaseOutcome(tx, deps(), view.id,
      { kind: 'paid', evidence: { ...proof(view), settledAt: new Date(ms) } as OrderPaymentEvidence }))
    await expect(paidAt(second - 1000)).rejects.toMatchObject({ code: 'PURCHASE_CONFLICT' })
    const paid = await paidAt(second)
    expect(paid).toMatchObject({ state: 'paid', paidAt: session!.committedAt })
    expect(await paidAt(second)).toEqual(paid)
  })

  it('keeps the same operation name distinct across actual buyers and supports caller transaction visibility', async () => {
    const input = request('shared-label'), first = await prepare(deps(), input)
    const second = await db.transaction(async tx => {
      const created = await preparePurchase(tx, deps(), { userId: OTHER, capabilities: [] }, input, attribution)
      expect(await getBuyerPurchaseByOperation(tx, { userId: OTHER, capabilities: [] }, input.operationId)).toEqual(created)
      expect(await getBuyerPurchaseByOperation(tx, actor, input.operationId)).toEqual(first)
      return created
    })
    expect(second.id).not.toBe(first.id)
    expect(await getBuyerPurchaseByOperation(db, { userId: OTHER, capabilities: [] }, input.operationId)).toEqual(second)
    expect(await db.select().from(purchaseSession)).toHaveLength(2)
    expect(await db.select().from(outboxTable)).toHaveLength(0)
  })

  it('rejects malformed original-operation recovery input and copies owner identity before awaiting', async () => {
    const input = request('copied-owner'), view = await prepare(deps(), input)
    for (const key of ['', ' ', 'key:other', '../key', 'x'.repeat(129)]) {
      await expect(getBuyerPurchaseByOperation(db, actor, key)).rejects.toMatchObject({ code: 'PURCHASE_INVALID_INPUT' })
    }
    await expect(getBuyerPurchaseByOperation(db, { userId: 'not-a-user', capabilities: [] }, input.operationId)).rejects.toMatchObject({ code: 'PURCHASE_INVALID_INPUT' })
    const identity: { userId: string; capabilities: string[] } = { userId: BUYER, capabilities: [] }
    const pending = getBuyerPurchaseByOperation(db, identity, input.operationId)
    identity.userId = OTHER; identity.capabilities = ['orders.manage']
    expect(await pending).toEqual(view)
  })

  it('prepares one authoritative two-seller financed order from real prices, shipping, tax and stock', async () => {
    const view = await prepare()
    expect(view).toMatchObject({ buyerUserId: BUYER, state: 'ready', currency: 'USD', market: 'default', marketVersion: 'market-v1',
      totalMinor: 1760n, externalMinor: 1760n, creditMinor: 0n, paidAt: null, providerRef: null })
    expect(view.order).toMatchObject({ status: 'pending', subtotal: 1500n, shipping: 100n, tax: 160n, discount: 0n, total: 1760n })
    expect(view.order.splits).toEqual([{ id: view.orderId, orderId: view.orderId, vendorId: null, amount: 1760n, funder: 'platform' }])
    expect(view.lines.map(line => line.variantId)).toEqual([SKU_A, SKU_B])
    expect(await db.select().from(order)).toHaveLength(1)
    expect(await db.select().from(stockReservation)).toHaveLength(2)
    expect((await db.select().from(order))[0]?.financeManaged).toBe(true)
    expect(await db.select().from(ledgerEntries)).toHaveLength(0)
  })

  it('replays the original price and identity despite changed catalog, market configuration and visitor cookie', async () => {
    const config = deps(), input = request()
    const first = await prepare(config, input)
    await db.update(variantPrice).set({ amount: 99999n }).where(eq(variantPrice.variantId, SKU_A))
    await db.update(product).set({ status: 'archived' }).where(eq(product.id, PRODUCT_A))
    config.markets = []
    expect(await prepare(config, input, { visitorRef: 'another_authenticated_visitor_entropy_001', receipts: [] })).toEqual(first)
    await expect(prepare(deps(), { ...input, lines: [{ variantId: SKU_A, qty: 2 }, input.lines[1]!] }))
      .rejects.toMatchObject({ code: 'PURCHASE_CONFLICT' })
    expect(await db.select().from(stockReservation)).toHaveLength(2)
  })

  it('copies nested request and market data before awaiting identity reads', async () => {
    const config = deps(), input = request()
    const original = structuredClone(input)
    const view = await db.transaction(tx => {
      const pending = preparePurchase(tx, config, actor, input, attribution)
      input.lines[0]!.qty = 8
      input.address!.line1 = 'Mutated address'
      config.markets[0]!.provider = 'wrong-provider'
      config.markets[0]!.holdSeconds = 1
      return pending
    })
    expect(view.totalMinor).toBe(1760n)
    expect(await prepare(deps(), original)).toEqual(view)
    expect((await claim(view))?.provider).toBe('fixture')
  })

  it('cannot read, claim or cancel another customer purchase, including an administrator trying to claim it', async () => {
    const view = await prepare()
    expect(await getPurchase(db, { userId: OTHER, capabilities: [] }, view.id)).toBeNull()
    expect(await getPurchase(db, { userId: OTHER, capabilities: ['orders.manage', 'vendors.manage', 'affiliate.manage'] }, view.id)).toEqual(view)
    await expect(db.transaction(tx => claimPurchaseCharge(tx, deps(), { userId: OTHER, capabilities: ['orders.manage', 'vendors.manage', 'affiliate.manage'] }, view.id)))
      .rejects.toMatchObject({ code: 'PURCHASE_NOT_FOUND' })
    await expect(db.transaction(tx => cancelReadyPurchase(tx, deps(), { userId: OTHER, capabilities: ['vendors.manage'] }, view.id)))
      .rejects.toMatchObject({ code: 'PURCHASE_NOT_FOUND' })
    expect((await listBuyerPurchases(db, { userId: OTHER, capabilities: [] }, { limit: 10 })).items).toEqual([])
  })

  it('refuses changed stored original item data before issuing any charge', async () => {
    const view = await prepare()
    await db.update(purchaseLine).set({ quantity: 2 }).where(and(eq(purchaseLine.purchaseId, view.id), eq(purchaseLine.variantId, SKU_A)))
    await expect(claim(view)).rejects.toMatchObject({ code: 'PURCHASE_INTEGRITY' })
    expect((await db.select().from(order).where(eq(order.id, view.orderId)))[0]?.status).toBe('pending')
    expect((await db.select().from(stockReservation)).every(item => item.committedAt === null)).toBe(true)
    expect(await db.select().from(outboxTable)).toHaveLength(0)
  })

  it('validates markets, services, address, sparse inputs and monetary ownership before effects', async () => {
    const bad = [
      { ...request(), market: 'missing' }, { ...request(), destinationCountry: 'DE' },
      { ...request(), address: null }, { ...request(), lines: new Array(1) },
      { ...request(), deliveries: [{ vendorId: VENDOR_A, serviceId: 'missing' }, request().deliveries[1]!] },
      { ...request(), deliveries: [{ vendorId: VENDOR_A, serviceId: 'standard' }] },
    ]
    for (const input of bad) await expect(prepare(deps(), input)).rejects.toBeDefined()
    expect(await db.select().from(purchaseSession)).toHaveLength(0)
    expect(await db.select().from(order)).toHaveLength(0)
    expect(await db.select().from(stockReservation)).toHaveLength(0)
  })

  it('rejects unpublished, wrong-mode and foreign-stock items and rolls back any promotion claim', async () => {
    const promo = await campaign()
    const input = { ...request(), promotion: { code: promo.promotion.code, vendorId: null } }
    await db.update(variant).set({ status: 'archived' }).where(eq(variant.id, SKU_A))
    await expect(prepare(deps(), input)).rejects.toBeDefined()
    await db.update(variant).set({ status: 'active' }).where(eq(variant.id, SKU_A))
    await db.update(variantPrice).set({ priceMode: 'inclusive' }).where(eq(variantPrice.variantId, SKU_A))
    await expect(prepare(deps(), input)).rejects.toBeDefined()
    await db.update(variantPrice).set({ priceMode: 'exclusive' }).where(eq(variantPrice.variantId, SKU_A))
    await db.update(inventoryItem).set({ vendorId: VENDOR_B }).where(eq(inventoryItem.variantId, SKU_A))
    await expect(prepare(deps(), input)).rejects.toBeDefined()
    expect(await db.select().from(promoReservation)).toHaveLength(0)
    expect(await db.select().from(order)).toHaveLength(0)
  })

  it('does not oversell or silently treat missing stock as unlimited', async () => {
    await db.update(inventoryItem).set({ quantityTotal: 1 }).where(eq(inventoryItem.variantId, SKU_A))
    await prepare()
    await expect(prepare(deps(), request('second'))).rejects.toBeDefined()
    expect(await db.select().from(order)).toHaveLength(1)
    await db.delete(inventoryItem).where(eq(inventoryItem.variantId, SKU_B))
    await expect(db.transaction(tx => preparePurchase(tx, deps(), { userId: OTHER, capabilities: [] }, request('other'), attribution))).rejects.toBeDefined()
    expect(await db.select().from(order)).toHaveLength(1)
  })

  it('preserves platform-funded versus seller-funded discounts and refuses an unfunded platform promise', async () => {
    const platform = await campaign(null, 1000)
    const input = { ...request(), promotion: { code: platform.promotion.code, vendorId: null } }
    const quoted = await prepare(deps(), input)
    expect(quoted.totalMinor).toBe(1595n)
    const finance = await getOrderFinance(db, system, quoted.orderId)
    expect(finance!.items.filter(item => item.orderLineId !== null).map(item => item.vendorShareMinor)).toEqual([800n, 400n])
    // Each line keeps what the buyer paid for it, so that a refund of all of it counts as one in full.
    const paid = await db.select().from(orderLine).where(eq(orderLine.orderId, quoted.orderId))
    const paidFor = new Map(finance!.items.map(item => [item.orderLineId, [item.originalNetMinor - item.discountNetMinor + item.taxMinor, item.taxMinor]]))
    for (const line of paid) expect([line.paidMinor, line.taxMinor]).toEqual(paidFor.get(line.id))
    await db.transaction(tx => cancelReadyPurchase(tx, deps(), actor, quoted.id))
    const own = await campaign(VENDOR_A, 1000)
    const sellerQuote = await prepare(deps(), { ...request('seller-discount'), promotion: { code: own.promotion.code, vendorId: VENDOR_A } })
    expect((await getOrderFinance(db, system, sellerQuote.orderId))!.items.find(item => item.orderLineId === sellerQuote.lines[0]!.orderLineId)?.vendorShareMinor).toBe(720n)
    // The timer for purchases that nobody pays.
    await db.transaction(tx => cancelReadyPurchase(tx, deps(), system, sellerQuote.id))
    const oversized = await db.transaction(tx => createPromotion(tx, { vendorId: null }, { operationId: 'unfunded',
      definition: { code: 'UNFUNDED', kind: 'percentage', percent: 90, scope: { kind: 'all' }, eligibility: {}, active: true }, recipientUserIds: [] }))
    await expect(prepare(deps(), { ...request('unfunded'), promotion: { code: oversized.promotion.code, vendorId: null } }))
      .rejects.toMatchObject({ code: 'PURCHASE_UNAVAILABLE' })
    expect((await db.select().from(promo).where(eq(promo.id, oversized.promotion.id)))[0]?.uses).toBe(0)
  })

  it('reserves real buyer credit once and forbids foreign or nonspendable account purposes', async () => {
    const owned = await credit()
    const input = { ...request(), credit: { accountId: owned.accountId, amountMinor: 600n } }
    const view = await prepare(deps(), input)
    expect(view).toMatchObject({ totalMinor: 1760n, creditMinor: 600n, externalMinor: 1160n })
    expect((await getAccountBalance(db, owned)).maturedMinor).toBe(2400n)
    expect(await prepare(deps(), input)).toEqual(view)
    const foreign = await credit(3000n, OTHER)
    await expect(prepare(deps(), { ...request('foreign'), credit: { accountId: foreign.accountId, amountMinor: 100n } })).rejects.toBeDefined()
    const sellerAccount = await credit(3000n, BUYER, 'seller-payables')
    await expect(prepare(deps(), { ...request('purpose'), credit: { accountId: sellerAccount.accountId, amountMinor: 100n } })).rejects.toBeDefined()
    expect((await getAccountBalance(db, owned)).maturedMinor).toBe(2400n)
  })

  it('claims payment once, commits original stock and prevents caller cancellation of an unknown outcome', async () => {
    const view = await prepare()
    const dispatch = await claim(view)
    expect(dispatch).toMatchObject({ orderId: view.orderId, provider: 'fixture', request: { amount: 1760n, currency: 'USD' } })
    expect(await claim(view)).toBeNull()
    expect((await db.select().from(stockReservation)).every(row => row.committedAt !== null)).toBe(true)
    const pending = await db.transaction(tx => recordPurchaseOutcome(tx, deps(), view.id, { kind: 'unknown' }))
    expect(pending.state).toBe('unknown')
    await expect(db.transaction(tx => cancelReadyPurchase(tx, deps(), actor, view.id))).rejects.toMatchObject({ code: 'PURCHASE_INVALID_STATE' })
    expect((await db.select().from(stockReservation)).every(row => row.releasedAt === null)).toBe(true)
    expect(await claim(view)).toBeNull()
  })

  it('does not expire committed stock or promotion while provider outcome is unknown', async () => {
    const config = deps(); config.markets[0]!.holdSeconds = 1
    const selected = await campaign()
    const view = await prepare(config, { ...request(), promotion: { code: selected.promotion.code, vendorId: null } })
    await claim(view, config)
    await db.transaction(tx => recordPurchaseOutcome(tx, config, view.id, { kind: 'unknown' }))
    await new Promise(resolve => setTimeout(resolve, 1100))
    await db.transaction(tx => sweepStaleReservations(tx, new Date()))
    expect((await db.select().from(stockReservation)).every(row => row.releasedAt === null && row.committedAt !== null)).toBe(true)
    expect((await db.select().from(promo).where(eq(promo.id, selected.promotion.id)))[0]?.uses).toBe(1)
    const result = await db.transaction(tx => recordPurchaseOutcome(tx, config, view.id, { kind: 'paid', evidence: proof(view) }))
    expect(result.state).toBe('paid')
  })

  it('rechecks seller and product eligibility before first commitment without repricing', async () => {
    const view = await prepare()
    await db.update(seller).set({ status: 'suspended' }).where(eq(seller.id, VENDOR_A))
    await expect(claim(view)).rejects.toMatchObject({ code: 'PURCHASE_UNAVAILABLE' })
    expect((await db.select().from(order))[0]?.status).toBe('pending')
    await db.update(seller).set({ status: 'approved' }).where(eq(seller.id, VENDOR_A))
    await db.update(variant).set({ status: 'archived' }).where(eq(variant.id, SKU_A))
    await expect(claim(view)).rejects.toMatchObject({ code: 'PURCHASE_UNAVAILABLE' })
    expect((await db.select().from(stockReservation)).every(row => row.committedAt === null)).toBe(true)
  })

  it('settles original committed terms after catalog and account status change, with one shipment per seller', async () => {
    const view = await prepare()
    await claim(view)
    await db.update(seller).set({ status: 'suspended' })
    await db.update(customer).set({ status: 'closed' }).where(eq(customer.id, BUYER))
    await db.update(product).set({ title: 'changed', status: 'archived' })
    await db.update(variantPrice).set({ amount: 999999n })
    const evidence = proof(view)
    const paid = await db.transaction(tx => recordPurchaseOutcome(tx, deps(), view.id, { kind: 'paid', evidence }))
    expect(paid).toMatchObject({ state: 'paid', totalMinor: 1760n, order: { status: 'paid' } })
    expect(paid.lines[0]?.title).toBe(view.lines[0]?.title)
    expect(paid.shipments).toHaveLength(2)
    expect(await db.select().from(shipment)).toHaveLength(2)
    expect((await db.select().from(inventoryItem)).every(row => row.quantitySold === 1)).toBe(true)
    expect(await db.select().from(outboxTable)).toHaveLength(1)
    expect(await db.transaction(tx => recordPurchaseOutcome(tx, deps(), view.id, { kind: 'paid', evidence }))).toEqual(paid)
    expect(await db.select().from(shipment)).toHaveLength(2)
    expect(await db.select().from(outboxTable)).toHaveLength(1)
  })

  it('requires exact payment and pending evidence and rejects contradictory terminal outcomes', async () => {
    const view = await prepare(); await claim(view)
    const evidence = proof(view)
    if (evidence.kind !== 'provider') throw new Error('Expected provider fixture')
    await expect(db.transaction(tx => recordPurchaseOutcome(tx, deps(), view.id, { kind: 'paid', evidence: { ...evidence, amountMinor: 1n } }))).rejects.toBeDefined()
    await expect(db.transaction(tx => recordPurchaseOutcome(tx, deps(), view.id, { kind: 'pending', provider: 'other', providerRef: 'pending', amountMinor: view.externalMinor, currency: 'USD' }))).rejects.toMatchObject({ code: 'PURCHASE_CONFLICT' })
    const pending = await db.transaction(tx => recordPurchaseOutcome(tx, deps(), view.id, { kind: 'pending', provider: 'fixture', providerRef: evidence.providerRef, amountMinor: view.externalMinor, currency: 'USD' }))
    expect(pending.state).toBe('committed')
    const paid = await db.transaction(tx => recordPurchaseOutcome(tx, deps(), view.id, { kind: 'paid', evidence }))
    expect(await db.transaction(tx => recordPurchaseOutcome(tx, deps(), view.id, { kind: 'unknown' }))).toEqual(paid)
    await expect(db.transaction(tx => recordPurchaseOutcome(tx, deps(), view.id, { kind: 'cancelled', source: 'provider', provider: 'fixture', code: 'CANCELLED' }))).rejects.toMatchObject({ code: 'PURCHASE_CONFLICT' })
  })

  it('cancels a ready or definitively failed committed purchase by releasing the original holds exactly once', async () => {
    const owned = await credit(), promotion = await campaign()
    const input = { ...request(), credit: { accountId: owned.accountId, amountMinor: 600n }, promotion: { code: promotion.promotion.code, vendorId: null } }
    const view = await prepare(deps(), input)
    const cancelled = await db.transaction(tx => cancelReadyPurchase(tx, deps(), actor, view.id))
    expect(cancelled).toMatchObject({ state: 'cancelled', order: { status: 'failed' } })
    expect((await getAccountBalance(db, owned)).maturedMinor).toBe(3000n)
    expect((await db.select().from(promo))[0]?.uses).toBe(0)
    expect((await db.select().from(stockReservation)).every(row => row.releasedAt !== null)).toBe(true)
    expect(await db.transaction(tx => cancelReadyPurchase(tx, deps(), actor, view.id))).toEqual(cancelled)
    const second = await prepare(deps(), { ...input, operationId: 'second' }); await claim(second)
    const outcome: PurchaseOutcome = { kind: 'cancelled', source: 'provider', provider: 'fixture', code: 'DECLINED' }
    const failed = await db.transaction(tx => recordPurchaseOutcome(tx, deps(), second.id, outcome))
    expect(failed.state).toBe('cancelled')
    expect(await db.transaction(tx => recordPurchaseOutcome(tx, deps(), second.id, outcome))).toEqual(failed)
    expect((await getAccountBalance(db, owned)).maturedMinor).toBe(3000n)
    await expect(db.transaction(tx => recordPurchaseOutcome(tx, deps(), second.id, { kind: 'paid', evidence: proof(second) }))).rejects.toMatchObject({ code: 'PURCHASE_CONFLICT' })
  })

  it('rejects an expired ready commitment and permits explicit cancellation without provider work', async () => {
    const config = deps(); config.markets[0]!.holdSeconds = 1
    const view = await prepare(config)
    await new Promise(resolve => setTimeout(resolve, 1100))
    await expect(claim(view, config)).rejects.toMatchObject({ code: 'PURCHASE_EXPIRED' })
    expect((await db.transaction(tx => cancelReadyPurchase(tx, config, actor, view.id))).state).toBe('cancelled')
  })

  it('supports a fully credit-funded payment without a zero cash journal', async () => {
    const owned = await credit()
    const view = await prepare(deps(), { ...request(), credit: { accountId: owned.accountId, amountMinor: 1760n } })
    expect((await claim(view))?.request).toBeNull()
    const paid = await db.transaction(tx => recordPurchaseOutcome(tx, deps(), view.id, { kind: 'paid', evidence: { kind: 'account', currency: 'USD' } }))
    expect(paid.state).toBe('paid')
    expect((await getAccountBalance(db, owned)).maturedMinor).toBe(1240n)
    expect((await db.select().from(ledgerEntries)).some(entry => entry.delta === 0n)).toBe(false)
  })

  it('cancels committed internal-account funding without accepting a fabricated provider outcome', async () => {
    const account = await credit()
    const view = await prepare(deps(), { ...request(), credit: { accountId: account.accountId, amountMinor: 1760n } })
    await claim(view)
    await expect(db.transaction(tx => recordPurchaseOutcome(tx, deps(), view.id,
      { kind: 'cancelled', source: 'provider', provider: 'fixture', code: 'NOT_A_PROVIDER_CHARGE' }))).rejects.toMatchObject({ code: 'PURCHASE_CONFLICT' })
    const outcome = { kind: 'cancelled' as const, source: 'account' as const, code: 'INTERNAL_CANCELLED' }
    expect((await db.transaction(tx => recordPurchaseOutcome(tx, deps(), view.id, outcome))).state).toBe('cancelled')
    await db.transaction(tx => recordPurchaseOutcome(tx, deps(), view.id, outcome))
    expect((await getAccountBalance(db, account)).maturedMinor).toBe(3000n)
    expect((await getAccountBalance(db, account)).lifetimeEarnedMinor).toBe(3000n)
  })

  it('creates real pickup shipments using seller-origin addresses and keeps customer addresses private', async () => {
    const input = { ...request(), address: null, deliveries: [{ vendorId: VENDOR_A, serviceId: 'pickup' }, { vendorId: VENDOR_B, serviceId: 'pickup' }] }
    const view = await prepare(deps(), input)
    expect(view.totalMinor).toBe(1650n)
    const { result } = await pay(view)
    expect(result.shipments.every(item => item.method === 'pickup')).toBe(true)
    const stored = await db.select().from(shipment)
    expect(stored).toHaveLength(2)
    for (const item of stored) expect(item.address).toMatchObject({ name: 'Seller Origin' })
    expect(await getPurchase(db, { userId: OWNER_A, capabilities: [] }, view.id)).toBeNull()
  })

  it('keeps first-purchase promotion capacity tied to actual other committed orders', async () => {
    const promotion = await campaign(null, 1000, true)
    const discounted = await prepare(deps(), { ...request(), promotion: { code: promotion.promotion.code, vendorId: null } })
    const first = await prepare(deps(), request('other-purchase')); await claim(first)
    await expect(claim(discounted)).rejects.toBeDefined()
    expect((await db.select().from(order).where(eq(order.id, discounted.orderId)))[0]?.status).toBe('pending')
    expect((await db.select().from(promoReservation))[0]?.state).toBe('consumed')
  })

  it('gives the buyer their code back once their unpaid purchase has expired, before a timer cancels it', async () => {
    const { promotion } = await campaign(null, 1000, true)
    const withCode = (operationId: string) => ({ ...request(operationId), promotion: { code: promotion.code, vendorId: null } })
    const uses = async () => (await db.select().from(promo))[0]?.uses
    const short = deps(); short.markets[0]!.holdSeconds = 1
    const left = await prepare(short, withCode('left-open'))
    await new Promise(resolve => setTimeout(resolve, 1100))
    const again = await prepare(deps(), withCode('again'))
    expect([again.totalMinor, await uses()]).toEqual([left.totalMinor, 1])
    // This one can still be paid, so it keeps the code.
    await expect(prepare(deps(), withCode('one-more'))).rejects.toMatchObject({ code: 'PURCHASE_UNAVAILABLE', field: 'promotion' })
    expect((await db.transaction(tx => cancelReadyPurchase(tx, short, actor, left.id))).state).toBe('cancelled')
    expect(await uses()).toBe(1)
    expect((await pay(again)).result.state).toBe('paid')
  })

  it('leaves the code with a purchase that is being paid, also when the money comes after its time', async () => {
    const { promotion } = await campaign()
    const withCode = (operationId: string) => ({ ...request(operationId), promotion: { code: promotion.code, vendorId: null } })
    const short = deps(); short.markets[0]!.holdSeconds = 3
    const slow = await prepare(short, withCode('slow-payment'))
    expect((await claim(slow, short))?.request).toBeTruthy()
    await new Promise(resolve => setTimeout(resolve, 3100))
    await expect(prepare(deps(), withCode('again'))).rejects.toMatchObject({ code: 'PURCHASE_UNAVAILABLE', field: 'promotion' })
    const paid = await db.transaction(tx => recordPurchaseOutcome(tx, short, slow.id, { kind: 'paid', evidence: proof(slow) }))
    expect(paid).toMatchObject({ state: 'paid', totalMinor: slow.totalMinor })
    expect((await db.select().from(promo))[0]?.uses).toBe(1)
  })

  it('rejects an underfunded item reward even when other items make the aggregate budget sufficient', async () => {
    const { config, proof: evidence } = await partners()
    const readVendors = config.vendors.lockVendors
    config.vendors = { async lockVendors(tx, ids) {
      return (await readVendors(tx, ids)).map(item => ({ ...item, merchandiseFeeBasisPoints: item.vendorId === VENDOR_A ? 1 : 2000 }))
    } }
    await expect(prepare(config, request(), evidence)).rejects.toMatchObject({ code: 'CONVERSION_POLICY_INVALID' })
    expect(await db.select().from(order)).toHaveLength(0)
    expect(await db.select().from(stockReservation)).toHaveLength(0)
    expect(await db.select().from(ledgerEntries)).toHaveLength(0)
    expect(await db.select().from(programConversion)).toHaveLength(0)
  })

  it('publishes one verified source event and processes real program earnings through the existing outbox', async () => {
    const { config, proof: evidence } = await partners()
    const view = await prepare(config, request(), evidence)
    expect(await db.select().from(programConversion)).toHaveLength(1)
    expect(await db.select().from(ledgerEntries)).toHaveLength(0)
    const { result } = await pay(view, config)
    const eventId = await db.transaction(tx => queuePurchaseReconciliation(tx, config, result.id, { kind: 'paid' }))
    const events = await db.select().from(outboxTable)
    expect(events).toHaveLength(1); expect(events[0]?.id).toBe(eventId)
    expect(events[0]?.payload).toEqual({ purchaseId: view.id, orderId: view.orderId, event: { kind: 'paid' } })
    await pushJobs(db)
    const jobs = createJobs({ db, outbox: true, handlers: { [PURCHASE_CHANGED_EVENT]: { schema: purchaseChangedEventSchema,
      run: async (payload) => { await db.transaction(tx => reconcilePurchasePrograms(tx, config, payload.purchaseId)) } } } })
    expect(await jobs.run()).toEqual({ done: 1, failed: 0 })
    expect(await jobs.run()).toEqual({ done: 0, failed: 0 })
    const resultViews = await getPurchaseProgramResults(db, system, view.id)
    const [shown] = (await getPurchaseProgramResults(db, actor, view.id))!.conversions
    expect(shown).toMatchObject({ state: 'credited', programKey: 'partners' })
    for (const key of ['beneficiaryUserId', 'nominalMinor', 'creditedMinor', 'reversedMinor', 'accountId', 'creditId']) expect(shown).not.toHaveProperty(key)
    expect(resultViews?.conversions[0]).toMatchObject({ state: 'credited', creditedMinor: 30n, withdrawableAt: null })
    const accountId = resultViews!.conversions[0]!.accountId!
    expect((await getAccountBalance(db, { accountId, ownerRef: REFERRER })).maturedMinor).toBe(30n)
    expect((await db.select().from(ledgerEntries)).filter(entry => entry.delta === 30n)).toHaveLength(1)
    expect(await getPurchaseProgramResults(db, { userId: OTHER, capabilities: [] }, view.id)).toBeNull()
  })

  it('derives original program refund and buyer confirmation facts without using delivery as withdrawal proof', async () => {
    const { config, proof: evidence } = await partners()
    const view = await prepare(config, request(), evidence)
    const { result } = await pay(view, config)
    let rewards = await db.transaction(tx => reconcilePurchasePrograms(tx, config, view.id))
    const original = rewards.conversions[0]!
    for (const item of result.shipments) {
      const own = { userId: item.vendorId === VENDOR_A ? OWNER_A : OWNER_B, capabilities: [], vendorId: item.vendorId }
      await db.transaction(tx => advancePurchaseShipment(tx, config, own, { purchaseId: view.id, shipmentId: item.shipmentId, operationId: 'dispatch', command: { kind: 'dispatch' } }))
      await db.transaction(tx => advancePurchaseShipment(tx, config, own, { purchaseId: view.id, shipmentId: item.shipmentId, operationId: 'reported', command: { kind: 'delivery-reported' } }))
    }
    rewards = await db.transaction(tx => reconcilePurchasePrograms(tx, config, view.id))
    expect(rewards.conversions[0]?.withdrawableAt).toBeNull()
    for (const item of result.shipments) {
      await db.transaction(async tx => {
        await advancePurchaseShipment(tx, config, actor, { purchaseId: view.id, shipmentId: item.shipmentId, operationId: 'received', command: { kind: 'confirm-receipt' } })
        await queuePurchaseReconciliation(tx, config, view.id, { kind: 'shipment', shipmentId: item.shipmentId, operationId: 'received' })
      })
    }
    rewards = await db.transaction(tx => reconcilePurchasePrograms(tx, config, view.id))
    expect(rewards.conversions[0]?.withdrawableAt).toBeInstanceOf(Date)
    const finance = (await getOrderFinance(db, system, view.orderId))!
    const selected = finance.items.find(item => item.orderLineId === view.lines[0]!.orderLineId)!
    const refund = await db.transaction(tx => requestOrderRefund(tx, system, { orderId: view.orderId, operationId: 'return-a', items: [{ itemId: selected.id, amountMinor: selected.totalMinor }] }))
    await db.transaction(tx => claimOrderRefundDispatch(tx, refund.id))
    await db.transaction(async tx => {
      await recordPurchaseRefundOutcome(tx, config, view.id, refund.id, { kind: 'refunded', provider: 'fixture', providerRef: 'return-a-proof', amountMinor: refund.externalMinor, currency: 'USD' })
      await queuePurchaseReconciliation(tx, config, view.id, { kind: 'refund', refundId: refund.id })
    })
    rewards = await db.transaction(tx => reconcilePurchasePrograms(tx, config, view.id))
    expect(rewards.conversions[0]).toMatchObject({ id: original.id, creditedMinor: 30n, reversedMinor: 20n })
    expect((await getAccountBalance(db, { accountId: original.accountId!, ownerRef: REFERRER })).maturedMinor).toBe(10n)
    expect((await db.select().from(inventoryItem).where(eq(inventoryItem.variantId, SKU_A)))[0]?.quantitySold).toBe(1)
  })

  it('uses the original signup promise without a current cookie and limits the resulting credit to the first purchase', async () => {
    const config = deps()
    config.markets[0]!.programKeys = ['friends']
    const oldPolicy = { programKey: 'friends', version: 'promised-v1', kind: 'referral' as const, currency: 'USD',
      attributionModel: 'last-click' as const, firstPurchaseOnly: true, maxOrdersPerBuyer: 1, earningWindowSeconds: 604800,
      accountPurpose: 'referral-credit', accountKind: 'credit' as const, maturityAnchor: 'paid' as const, holdSeconds: 0,
      withdrawalAnchor: 'never' as const, withdrawalDelaySeconds: 0 }
    config.programs = [{ programKey: 'friends', source: 'signup', budgetBasisPoints: 5000, policy: { ...oldPolicy, version: 'current-v2' } }]
    const resolve = vi.fn<PurchaseComposition<PurchaseFixtureSchema>['commission']['resolve']>(input => {
      expect(input.context).toMatchObject({ programKey: 'friends', policyVersion: 'promised-v1' })
      return input.amountPaidMinor / 50n
    })
    config.commission = { resolve }
    const link = await db.transaction(tx => createProgramLink(tx, { userId: REFERRER, capabilities: [] }, { operationId: 'signup-link', programKey: 'friends', kind: 'referral', targetPath: '/join' }))
    const captured = await db.transaction(tx => recordProgramClick(tx, { code: link.code, operationId: 'signup-click', visitorRef: attribution.visitorRef, windowSeconds: 86400,
      security: { ipHash: 'abcdef0123456789', refererUrl: 'https://publisher.example/friends', userAgent: 'FixtureBrowser', country: 'US',
        secFetch: { secFetchMode: 'navigate', secFetchDest: 'document', secFetchSite: 'cross-site' },
        settings: { allowedCountries: ['US'], brandKeywordBlocklist: [], disallowedRefererHosts: [], couponDomains: [] } } }))
    if (!captured.accepted) throw new Error('Expected genuine signup click')
    const newcomer = { userId: crypto.randomUUID(), capabilities: [] }
    const grant = await db.transaction(async tx => {
      await tx.insert(customer).values({ id: newcomer.userId, status: 'active', member: false,
        phone: `verified-${newcomer.userId}`, canonicalEmail: `canonical-${newcomer.userId}`, visitor: `newcomer-${newcomer.userId}` })
      await tx.insert(signupRecord).values({ userId: newcomer.userId, eventId: `signup-${newcomer.userId}`, receiptId: captured.receiptId,
        visitorRef: attribution.visitorRef, email: `${newcomer.userId}@example.com`, phone: null, botScore: 99 })
      return issueReferralWelcome<PurchaseFixtureSchema>(tx, { source: signupReader, fraudHost: config.fraudHost!, fraudConfig: config.fraudConfig! }, newcomer, {
        userId: newcomer.userId, policy: { programKey: 'friends', version: 'welcome-v1', currency: 'USD', amountMinor: 100n,
          validForSeconds: 86400, signupWindowSeconds: 3600, attributionModel: 'last-click', reward: oldPolicy } })
    })
    expect(grant.bindingState).toBe('accepted')
    const absentCookie = { visitorRef: 'different_browser_after_signup_entropy_001', receipts: [] }
    await db.execute(sql`CREATE FUNCTION skip_signup_policy() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.policy <> OLD.policy THEN RETURN NULL; END IF; RETURN NEW; END $$`)
    await db.execute(sql`CREATE TRIGGER skip_signup_policy BEFORE UPDATE ON purchase_program FOR EACH ROW EXECUTE FUNCTION skip_signup_policy()`)
    try {
      await expect(db.transaction(tx => preparePurchase(tx, config, newcomer, request(), absentCookie)))
        .rejects.toMatchObject({ code: 'PURCHASE_INTEGRITY' })
      expect(await db.select().from(purchaseSession)).toHaveLength(0)
      expect(await db.select().from(order)).toHaveLength(0)
      expect(await db.select().from(stockReservation)).toHaveLength(0)
      expect(resolve).not.toHaveBeenCalled()
    } finally {
      await db.execute(sql`DROP TRIGGER skip_signup_policy ON purchase_program`)
      await db.execute(sql`DROP FUNCTION skip_signup_policy()`)
    }
    const view = await db.transaction(tx => preparePurchase(tx, config, newcomer, request(), absentCookie))
    const [frozen] = await db.select().from(programConversion).where(eq(programConversion.checkoutId, view.orderId))
    expect(frozen).toMatchObject({ signupGrantId: grant.id, beneficiaryUserId: REFERRER, nominalMinor: 30n })
    expect(resolve).toHaveBeenCalledTimes(2)
    await db.transaction(tx => claimPurchaseCharge(tx, config, newcomer, view.id))
    await db.transaction(tx => recordPurchaseOutcome(tx, config, view.id, { kind: 'paid', evidence: proof(view) }))
    const earned = (await db.transaction(tx => reconcilePurchasePrograms(tx, config, view.id))).conversions[0]!
    expect(earned).toMatchObject({ state: 'credited', creditedMinor: 30n, withdrawableAt: null })
    expect((await getAccountBalance(db, { accountId: earned.accountId!, ownerRef: REFERRER })).account.kind).toBe('credit')
    const second = await db.transaction(tx => preparePurchase(tx, config, newcomer, request('second-purchase'), absentCookie))
    await db.transaction(tx => claimPurchaseCharge(tx, config, newcomer, second.id))
    await db.transaction(tx => recordPurchaseOutcome(tx, config, second.id, { kind: 'paid', evidence: proof(second) }))
    expect((await db.transaction(tx => reconcilePurchasePrograms(tx, config, second.id))).conversions[0]).toMatchObject({ state: 'excluded', reason: 'NOT_FIRST_PURCHASE', creditedMinor: 0n })
    expect((await getAccountBalance(db, { accountId: earned.accountId!, ownerRef: REFERRER })).lifetimeEarnedMinor).toBe(30n)
  })

  it('does not publish forged refund/shipment events or roll back paid state on a later held fraud reward', async () => {
    const { config, proof: evidence } = await partners()
    const view = await prepare(config, request(), evidence)
    await pay(view, config)
    await expect(db.transaction(tx => queuePurchaseReconciliation(tx, config, view.id, { kind: 'refund', refundId: crypto.randomUUID() }))).rejects.toBeDefined()
    await expect(db.transaction(tx => queuePurchaseReconciliation(tx, config, view.id, { kind: 'shipment', shipmentId: crypto.randomUUID(), operationId: 'invented' }))).rejects.toBeDefined()
    // Real ones, but of another purchase, and a step that this parcel never took.
    const { result: other } = await pay(await prepare(deps(), request('other')))
    const [item] = (await getOrderFinance(db, system, other.orderId))!.items
    const refund = await db.transaction(tx => requestOrderRefund(tx, system, { orderId: other.orderId, operationId: 'other-refund', items: [{ itemId: item!.id, amountMinor: item!.totalMinor }] }))
    await db.transaction(tx => claimOrderRefundDispatch(tx, refund.id))
    await db.transaction(tx => recordPurchaseRefundOutcome(tx, deps(), other.id, refund.id, { kind: 'refunded', provider: 'fixture', providerRef: 'other-refund-proof', amountMinor: refund.externalMinor, currency: 'USD' }))
    const [own] = (await getPurchase(db, actor, view.id))!.shipments
    const published = (await db.select().from(outboxTable)).length
    for (const event of [
      { kind: 'refund' as const, refundId: refund.id },
      { kind: 'shipment' as const, shipmentId: other.shipments[0]!.shipmentId, operationId: 'created' },
      { kind: 'shipment' as const, shipmentId: own!.shipmentId, operationId: 'invented' },
    ]) await expect(db.transaction(tx => queuePurchaseReconciliation(tx, config, view.id, event))).rejects.toMatchObject({ code: 'PURCHASE_NOT_FOUND' })
    expect(await db.select().from(outboxTable)).toHaveLength(published)
    await db.update(customer).set({ phone: null }).where(eq(customer.id, BUYER))
    expect((await db.transaction(tx => reconcilePurchasePrograms(tx, config, view.id))).conversions[0]?.state).toBe('held')
    expect((await getPurchase(db, actor, view.id))?.state).toBe('paid')
    expect(await db.select().from(shipment)).toHaveLength(4)
  })

  it('rolls back all settlement/stock/shipments when durable publication fails and retries once safely', async () => {
    const view = await prepare(); await claim(view)
    const evidence = proof(view)
    await db.execute(sql`CREATE FUNCTION fail_purchase_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'private event failure'; END $$`)
    await db.execute(sql`CREATE TRIGGER fail_purchase_event BEFORE INSERT ON outbox FOR EACH ROW EXECUTE FUNCTION fail_purchase_event()`)
    try {
      await expect(db.transaction(tx => recordPurchaseOutcome(tx, deps(), view.id, { kind: 'paid', evidence }))).rejects.toBeDefined()
      expect((await db.select().from(order))[0]?.status).toBe('charging')
      expect((await db.select().from(stockReservation)).every(row => row.consumedAt === null)).toBe(true)
      expect(await db.select().from(shipment)).toHaveLength(0)
      expect(await db.select().from(outboxTable)).toHaveLength(0)
    } finally {
      await db.execute(sql`DROP TRIGGER fail_purchase_event ON outbox`)
      await db.execute(sql`DROP FUNCTION fail_purchase_event()`)
    }
    expect((await db.transaction(tx => recordPurchaseOutcome(tx, deps(), view.id, { kind: 'paid', evidence }))).state).toBe('paid')
    expect(await db.select().from(outboxTable)).toHaveLength(1)
  })

  it('rolls back a verified refund when its durable source event cannot be published', async () => {
    const account = await credit()
    const view = await prepare(deps(), { ...request(), credit: { accountId: account.accountId, amountMinor: 600n } })
    await pay(view)
    const finance = (await getOrderFinance(db, system, view.orderId))!
    const item = finance.items.find(item => item.orderLineId === view.lines[0]!.orderLineId)!
    const refund = await db.transaction(tx => requestOrderRefund(tx, system, { orderId: view.orderId, operationId: 'atomic-refund', items: [{ itemId: item.id, amountMinor: item.totalMinor }] }))
    expect(refund).toMatchObject({ externalMinor: 725n, creditMinor: 375n })
    await db.transaction(tx => claimOrderRefundDispatch(tx, refund.id))
    const evidence = { kind: 'refunded' as const, provider: 'fixture', providerRef: 'atomic-refund-proof', amountMinor: 725n, currency: 'USD' }
    await db.execute(sql`CREATE FUNCTION fail_refund_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'private refund event'; END $$`)
    await db.execute(sql`CREATE TRIGGER fail_refund_event BEFORE INSERT ON outbox FOR EACH ROW EXECUTE FUNCTION fail_refund_event()`)
    try {
      await expect(db.transaction(tx => recordPurchaseRefundOutcome(tx, deps(), view.id, refund.id, evidence))).rejects.toBeDefined()
      expect((await getAccountBalance(db, account)).maturedMinor).toBe(2400n)
      expect((await db.select().from(order).where(eq(order.id, view.orderId)))[0]?.status).toBe('paid')
      expect((await getOrderFinance(db, system, view.orderId))!.items.every(item => item.refundedMinor === 0n)).toBe(true)
      expect(await db.select().from(outboxTable)).toHaveLength(1)
    } finally {
      await db.execute(sql`DROP TRIGGER fail_refund_event ON outbox`)
      await db.execute(sql`DROP FUNCTION fail_refund_event()`)
    }
    await db.transaction(tx => recordPurchaseRefundOutcome(tx, deps(), view.id, refund.id, evidence))
    await db.transaction(tx => recordPurchaseRefundOutcome(tx, deps(), view.id, refund.id, evidence))
    expect((await getAccountBalance(db, account)).maturedMinor).toBe(2775n)
    expect((await getAccountBalance(db, account)).lifetimeEarnedMinor).toBe(3000n)
    expect(await db.select().from(outboxTable)).toHaveLength(2)
  })

  it('checks shipment ownership before disclosing an unrelated purchase state', async () => {
    const first = await prepare()
    const { result } = await pay(first)
    const parcel = result.shipments[0]!
    const ready = await prepare(deps(), request('other-ready'))
    const input = { purchaseId: ready.id, shipmentId: parcel.shipmentId, operationId: 'state-oracle', command: { kind: 'dispatch' as const } }
    for (const caller of [{ userId: OTHER, capabilities: [] }, { userId: OWNER_A, capabilities: [], vendorId: VENDOR_A }]) {
      await expect(db.transaction(tx => advancePurchaseShipment(tx, deps(), caller, input)))
        .rejects.toMatchObject({ code: 'PURCHASE_NOT_FOUND' })
    }
    await expect(db.transaction(tx => advancePurchaseShipment(tx, deps(), { userId: OTHER, capabilities: [] }, { ...input, purchaseId: first.id })))
      .rejects.toMatchObject({ code: 'PURCHASE_NOT_FOUND' })
    await expect(db.transaction(tx => advancePurchaseShipment(tx, deps(), actor, { ...input, shipmentId: crypto.randomUUID() })))
      .rejects.toMatchObject({ code: 'PURCHASE_NOT_FOUND' })
    expect((await db.select().from(shipment).where(eq(shipment.id, parcel.shipmentId)))[0]?.status).toBe('pending')
    expect(await db.select().from(manualShipmentEvent).where(eq(manualShipmentEvent.operationId, 'state-oracle'))).toHaveLength(0)
    expect(await db.select().from(outboxTable)).toHaveLength(1)
  })

  it('rolls back shipment advancement when the coordinated source event fails', async () => {
    const view = await prepare()
    const { result } = await pay(view)
    const parcel = result.shipments.find(item => item.vendorId === VENDOR_A)!
    const input = { purchaseId: view.id, shipmentId: parcel.shipmentId, operationId: 'atomic-dispatch', command: { kind: 'dispatch' as const } }
    const sellerActor = { userId: OWNER_A, capabilities: [], vendorId: VENDOR_A }
    await db.execute(sql`CREATE FUNCTION fail_shipment_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'private shipment event'; END $$`)
    await db.execute(sql`CREATE TRIGGER fail_shipment_event BEFORE INSERT ON outbox FOR EACH ROW EXECUTE FUNCTION fail_shipment_event()`)
    try {
      await expect(db.transaction(tx => advancePurchaseShipment(tx, deps(), sellerActor, input))).rejects.toBeDefined()
      expect((await db.select().from(shipment).where(eq(shipment.id, parcel.shipmentId)))[0]?.status).toBe('pending')
      expect(await db.select().from(manualShipmentEvent).where(eq(manualShipmentEvent.operationId, 'atomic-dispatch'))).toHaveLength(0)
    } finally {
      await db.execute(sql`DROP TRIGGER fail_shipment_event ON outbox`)
      await db.execute(sql`DROP FUNCTION fail_shipment_event()`)
    }
    expect((await db.transaction(tx => advancePurchaseShipment(tx, deps(), sellerActor, input))).shipment.status).toBe('in_transit')
    expect(await db.select().from(outboxTable)).toHaveLength(2)
  })

  it('paginates actual buyer and unresolved purchase identities without guessing stored source fields', async () => {
    const first = await prepare(), second = await prepare(deps(), request('second'))
    const page = await listBuyerPurchases(db, actor, { limit: 1 })
    expect(page.items).toHaveLength(1)
    const next = await listBuyerPurchases(db, actor, { limit: 1, cursor: page.nextCursor! })
    expect(new Set([...page.items, ...next.items].map(item => item.id))).toEqual(new Set([first.id, second.id]))
    expect(next.nextCursor).toBeNull()
    const work = await listPurchasesForReconciliation(db, { limit: 1 })
    expect(work.items).toHaveLength(1)
    expect(Object.keys(work.items[0]!).sort()).toEqual(['orderId', 'purchaseId', 'state'])
    const before = await getPurchase(db, actor, first.id)
    await pushPurchaseSchema(db)
    expect(await getPurchase(db, actor, first.id)).toEqual(before)
  })

  it('validates event envelopes and transaction identity without accepting a forged amount/status', async () => {
    const valid = { purchaseId: crypto.randomUUID(), orderId: crypto.randomUUID(), event: { kind: 'paid' as const } }
    expect(await purchaseChangedEventSchema['~standard'].validate(valid)).toEqual({ value: valid })
    expect(await purchaseChangedEventSchema['~standard'].validate({ ...valid, event: { kind: 'refund', refundId: 'invalid' } })).toHaveProperty('issues')
    await expect(preparePurchase(db as unknown as PostgresTransaction<PurchaseFixtureSchema>, deps(), actor, request(), attribution)).rejects.toSatisfy(isTransactionCapabilityError)
    const error = new PurchaseError('PURCHASE_INVALID_INPUT', 'input')
    expect(isPurchaseError(error)).toBe(true)
    expect(isPurchaseError({ name: error.name, code: error.code, httpStatus: error.httpStatus, message: error.message })).toBe(true)
    expect(isPurchaseError({ name: error.name, code: 'OTHER', httpStatus: 422, message: '' })).toBe(false)
    expect(isPurchaseError(null)).toBe(false)
  })
})
