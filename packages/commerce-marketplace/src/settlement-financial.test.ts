import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { and, eq, sql } from 'drizzle-orm'
import { createPgliteClient } from '@openprim/db/pglite'
import { system } from '@openprim/util/actor'
import { isTransactionCapabilityError, type PostgresTransaction } from '@openprim/db'
import { ledgerEntries } from '@openprim/ledger'
import { getAccountBalance, reserveAccountFunds, consumeAccountReservation, setAccountStatus, accountCredits, accountReversals } from '@openprim/ledger/accounts'
import { affiliateEnrollmentsTable, affiliatePayoutsTable, affiliatePayoutTransfersTable } from '@openprim/affiliate/schema'
import type { OrderActor } from '@openprim/commerce-orders'
import type { PayoutProvider, PayoutOutcome } from '@openprim/billing/payouts'
import { advancePurchaseShipment, recordPurchaseOutcome, recordPurchaseRefundOutcome } from './purchase.js'
import { vendor } from './schema.js'
import {
  marketplaceSettlementSchema, reconcileMarketplaceEarnings, getSellerBalances, listSellerEarnings, matureSellerAccount,
  recordVerifiedSellerDestination, getSellerDestinations, requestSellerPayout, getSellerPayout, listSellerPayouts,
  cancelSellerPayout, sendSellerPayout, reconcileSellerPayout, getSellerPayoutForReview, listSellerPayoutsForReview, configureSellerTerms, reviewSeller, getSellerProfile,
  sellerEarning, sellerEarningItem, sellerDestination, sellerPayout, sellerTermRule, pushMarketplaceSettlementSchema,
  type MarketplaceSettlementSchema, type SellerEarning, type SellerPayout, type VerifiedSellerDestination,
} from './settlement.js'
import { setup, reset, listing, prepare, pay, confirm, refund, customer, terms, admin, composition,
  type FixtureListing, type FixturePurchase } from '../tools/settlement-fixture.mjs'

let db: ReturnType<typeof createPgliteClient<MarketplaceSettlementSchema>>
beforeAll(async () => { db = createPgliteClient({ schema: marketplaceSettlementSchema }); await setup(db) })
beforeEach(async () => { await reset(db) })
afterAll(async () => { await db?.$client.close() })
const reconcile = (context: FixturePurchase) => db.transaction(tx => reconcileMarketplaceEarnings(tx, context.config, context.purchase.id))
async function sold(rule: Parameters<typeof listing>[1] = {}) {
  const seller = await listing(db, rule)
  const purchase = await pay(db, await prepare(db, [seller]))
  return { seller, purchase }
}
const account = (earning: SellerEarning) => ({ accountId: earning.accountId, ownerRef: earning.ownerUserId })
function destination(seller: FixtureListing, operationId = 'verified-v1', recipientId = 'verified_destination'): VerifiedSellerDestination {
  return { vendorId: seller.vendorId, operationId, provider: 'fixture-payout', currency: 'EUR',
    recipient: { kind: 'account', id: recipientId }, verifiedOwnerUserId: seller.actor.userId,
    verificationRef: `provider-evidence-${operationId}`, verifiedAt: new Date('2026-01-01T00:00:00.000Z') }
}
async function readyPayout(amountMinor = 500n) {
  const { seller, purchase } = await sold()
  const earning = (await reconcile(purchase)).items[0]!
  await confirm(db, purchase)
  await reconcile(purchase)
  const verified = await db.transaction(tx => recordVerifiedSellerDestination(tx, destination(seller)))
  const payout = await db.transaction(tx => requestSellerPayout(tx, seller.actor, { operationId: 'request-v1', currency: 'EUR', amountMinor }))
  return { seller, purchase, earning, verified, payout }
}
function provider(outcome: PayoutOutcome = { status: 'paid', providerRef: 'transfer_one' }) {
  const submit = vi.fn(async (_input: Parameters<PayoutProvider['submitPayout']>[0]) => outcome)
  const read = vi.fn(async (_input: Parameters<PayoutProvider['readPayout']>[0], ref: string): Promise<PayoutOutcome> => ({ status: 'paid', providerRef: ref }))
  return { rail: { provider: 'fixture-payout', submitPayout: submit, readPayout: read } satisfies PayoutProvider, submit, read }
}

describe('seller original earnings and reviewed payouts', () => {
  it('runs captured host policy within the original claim and rolls back before any external submission on refusal', async () => {
    const { seller, payout, earning } = await readyPayout()
    const rail = provider(), observed: string[] = []
    const guard = { async check(tx: PostgresTransaction<MarketplaceSettlementSchema>, original: import('@openprim/affiliate/payouts').ReviewedPayout) {
      observed.push(original.payoutId)
      expect(original.state).toBe('ready')
      const [source] = await tx.select().from(affiliatePayoutTransfersTable).where(eq(affiliatePayoutTransfersTable.payoutId, payout.payoutId))
      expect(source?.state).toBe('ready')
      throw new Error('local policy refusal')
    } }
    await expect(sendSellerPayout(db, rail.rail, admin, payout.payoutId, guard)).rejects.toBeDefined()
    expect(observed).toEqual([payout.payoutId]); expect(rail.submit).not.toHaveBeenCalled()
    expect((await getSellerPayout(db, seller.actor, payout.payoutId))?.state).toBe('ready')
    expect((await getAccountBalance(db, account(earning))).maturedMinor).toBe(400n)
    const check = vi.fn(async (_tx: PostgresTransaction<MarketplaceSettlementSchema>, original: import('@openprim/affiliate/payouts').ReviewedPayout) => { expect(original.payoutId).toBe(payout.payoutId) })
    const sent = await sendSellerPayout(db, rail.rail, admin, payout.payoutId, { check })
    expect(sent.state).toBe('paid'); expect(check).toHaveBeenCalledTimes(1); expect(rail.submit).toHaveBeenCalledTimes(1)
    expect(await sendSellerPayout(db, rail.rail, admin, payout.payoutId, { check })).toEqual(sent)
    expect(check).toHaveBeenCalledTimes(1); expect(rail.submit).toHaveBeenCalledTimes(1)
  })

  it('validates and captures the host callback before awaiting without bypassing the native seller check', async () => {
    const { payout } = await readyPayout(), rail = provider()
    for (const value of [null, {}, { check: 'not-callable' }]) {
      await expect(sendSellerPayout(db, rail.rail, admin, payout.payoutId, value as unknown as import('@openprim/affiliate/payouts').ReviewedPayoutPreflight<MarketplaceSettlementSchema>))
        .rejects.toMatchObject({ code: 'PAYOUT_INVALID_INPUT' })
    }
    expect(rail.submit).not.toHaveBeenCalled()
    const first = vi.fn(async () => undefined), changed = vi.fn(async () => { throw new Error('changed callback') })
    const input = { check: first }, pending = sendSellerPayout(db, rail.rail, admin, payout.payoutId, input)
    input.check = changed
    expect((await pending).state).toBe('paid')
    expect(first).toHaveBeenCalledTimes(1); expect(changed).not.toHaveBeenCalled()
    const next = await readyPayout()
    await db.transaction(tx => reviewSeller(tx, admin, { vendorId: next.seller.vendorId, operationId: 'disable-source', action: 'suspend', reason: 'native policy' }))
    const afterNative = vi.fn(async () => undefined)
    await expect(sendSellerPayout(db, rail.rail, admin, next.payout.payoutId, { check: afterNative })).rejects.toBeDefined()
    expect(afterNative).not.toHaveBeenCalled(); expect(rail.submit).toHaveBeenCalledTimes(1)
  })

  it('permits explicit administrator original payout reads without weakening owner-only reads or creating effects', async () => {
    const first = await readyPayout(), other = await listing(db)
    expect(await getSellerPayoutForReview(db, admin, first.payout.payoutId)).toEqual(first.payout)
    expect(await getSellerPayoutForReview(db, admin, crypto.randomUUID())).toBeNull()
    expect(await getSellerPayout(db, other.actor, first.payout.payoutId)).toBeNull()
    await expect(getSellerPayoutForReview(db, other.actor, first.payout.payoutId)).rejects.toMatchObject({code:'SELLER_FORBIDDEN'})
    await expect(getSellerPayoutForReview(db, admin, 'bad-id')).rejects.toMatchObject({code:'SELLER_INVALID_INPUT'})
    expect(await db.select().from(affiliatePayoutsTable)).toHaveLength(1)
    expect((await getAccountBalance(db, account(first.earning))).withdrawableMinor).toBe(400n)
  })

  it('reviews exact original filtered pages with stable source identity and validates before any broad read', async () => {
    const a = await readyPayout(), b = await readyPayout()
    const first = await listSellerPayoutsForReview(db, admin, {limit:1})
    expect(first.items).toHaveLength(1); expect(first.nextCursor).not.toBeNull()
    const next = await listSellerPayoutsForReview(db, admin, {limit:1,cursor:first.nextCursor!})
    expect(next.items).toHaveLength(1); expect(next.nextCursor).toBeNull()
    expect(new Set([...first.items,...next.items].map(row=>row.payoutId))).toEqual(new Set([a.payout.payoutId,b.payout.payoutId]))
    expect((await listSellerPayoutsForReview(db, admin, {limit:10,vendorId:a.seller.vendorId,state:'ready'})).items).toEqual([a.payout])
    expect((await listSellerPayoutsForReview(db, admin, {limit:10,state:'paid'})).items).toEqual([])
    await expect(listSellerPayoutsForReview(db, a.seller.actor, {limit:1})).rejects.toMatchObject({code:'SELLER_FORBIDDEN'})
    for(const input of [{limit:0},{limit:101},{limit:1,state:'invented'},{limit:1,vendorId:'invalid'}]) {
      await expect(listSellerPayoutsForReview(db,admin,input as Parameters<typeof listSellerPayoutsForReview>[2])).rejects.toMatchObject({code:'SELLER_INVALID_INPUT'})
    }
    expect(await db.select().from(affiliatePayoutsTable)).toHaveLength(2)
  })

  it('does not disguise a corrupt original payout as an empty operator page', async () => {
    const { payout } = await readyPayout()
    await db.delete(affiliatePayoutTransfersTable).where(eq(affiliatePayoutTransfersTable.payoutId,payout.payoutId))
    await expect(getSellerPayoutForReview(db,admin,payout.payoutId)).rejects.toThrow()
    await expect(listSellerPayoutsForReview(db,admin,{limit:10})).rejects.toThrow()
    await expect(listSellerPayoutsForReview(db,admin,{limit:10,state:'ready'})).rejects.toThrow()
  })

  it('creates no account or earning for unpaid source and credits exact original seller components after paid evidence', async () => {
    const a = await listing(db), b = await listing(db)
    const draft = await prepare(db, [a, b])
    expect(await reconcile(draft)).toEqual({ purchaseId: draft.purchase.id, items: [] })
    expect(await getSellerBalances(db, a.actor)).toEqual([])
    const paid = await pay(db, draft)
    const result = await reconcile(paid)
    expect(result.items).toHaveLength(2)
    for (const earning of result.items) {
      expect(earning).toMatchObject({ orderId: paid.purchase.orderId, currency: 'EUR', originalMinor: 900n, reversedMinor: 0n, withdrawableAt: null })
      expect(earning.creditId).toBeTruthy()
      expect((await getAccountBalance(db, account(earning))).maturedMinor).toBe(900n)
      expect((await getAccountBalance(db, account(earning))).withdrawableMinor).toBe(0n)
    }
    expect(await reconcile(paid)).toEqual(result)
    expect(await db.select().from(accountCredits)).toHaveLength(2)
    expect(await db.select().from(affiliateEnrollmentsTable)).toHaveLength(0)
  })

  it('uses the original terms even when administrators configure a different current policy before reconciliation', async () => {
    const { seller, purchase } = await sold({ holdSeconds: 3600 })
    const replacement = terms(seller.vendorId, 'future-v2', { holdSeconds: 0, withdrawalAnchor: 'paid' })
    replacement.merchandiseFeeBasisPoints = 4000
    await db.transaction(tx => configureSellerTerms(tx, admin, replacement))
    const earning = (await reconcile(purchase)).items[0]!
    expect(earning.originalMinor).toBe(900n)
    expect(earning.settlementPolicyRef).toBe(seller.version.id)
    expect(earning.matureAt.getTime()).toBe(earning.paidAt.getTime() + 3600000)
    expect(earning.withdrawableAt).toBeNull()
    expect((await getAccountBalance(db, account(earning))).pendingMinor).toBe(900n)
  })

  it('refuses a genuinely uncaptured policy rather than applying current seller terms retroactively', async () => {
    const seller = await listing(db), config = composition(), actual = config.vendors
    config.vendors = { async lockVendors(tx, ids) {
      return (await actual.lockVendors(tx, ids)).map(({ settlementPolicyRef: _ignored, ...facts }) => facts)
    } }
    const purchase = await pay(db, await prepare(db, [seller], undefined, config))
    await expect(reconcile(purchase)).rejects.toMatchObject({ code: 'SELLER_UNCONFIGURED' })
    expect(await db.select().from(sellerEarning)).toHaveLength(0)
    expect(await db.select().from(accountCredits)).toHaveLength(0)
  })

  it('detects validly shaped tampering in immutable original terms before creating a credit', async () => {
    const { seller, purchase } = await sold()
    await db.update(sellerTermRule).set({ holdSeconds: 7200 }).where(eq(sellerTermRule.termsId, seller.version.id))
    await expect(reconcile(purchase)).rejects.toMatchObject({ code: 'SELLER_INTEGRITY' })
    await expect(getSellerProfile(db, seller.actor)).rejects.toMatchObject({ code: 'SELLER_INTEGRITY' })
    expect(await db.select().from(accountCredits)).toHaveLength(0)
  })

  it('requires this seller buyer confirmation and never promotes a seller delivery report into withdrawal authority', async () => {
    const a = await listing(db), b = await listing(db), purchase = await pay(db, await prepare(db, [a, b]))
    const original = await reconcile(purchase)
    const parcel = purchase.purchase.shipments.find(item => item.vendorId === a.vendorId)!
    const sellerActor = { ...a.actor, vendorId: a.vendorId }
    for (const command of [{ kind: 'dispatch' as const }, { kind: 'delivery-reported' as const }]) {
      await db.transaction(tx => advancePurchaseShipment(tx, purchase.config, sellerActor, { purchaseId: purchase.purchase.id,
        shipmentId: parcel.shipmentId, operationId: command.kind, command }))
    }
    expect((await reconcile(purchase)).items.every(item => item.withdrawableAt === null)).toBe(true)
    await db.transaction(tx => advancePurchaseShipment(tx, purchase.config, purchase.buyer, { purchaseId: purchase.purchase.id,
      shipmentId: parcel.shipmentId, operationId: 'received', command: { kind: 'confirm-receipt' } }))
    const confirmed = await reconcile(purchase)
    const one = confirmed.items.find(item => item.vendorId === a.vendorId)!, two = confirmed.items.find(item => item.vendorId === b.vendorId)!
    expect(one.withdrawableAt).toBeInstanceOf(Date)
    expect(one.confirmationRef).toBeTruthy()
    expect(two.withdrawableAt).toBeNull()
    expect((await getAccountBalance(db, account(one))).withdrawableMinor).toBe(900n)
    expect((await getAccountBalance(db, account(two))).withdrawableMinor).toBe(0n)
    expect(confirmed.items.map(item => item.creditId).sort()).toEqual(original.items.map(item => item.creditId).sort())
  })

  it('projects cumulative partial refunds from the original finance allocation and records original credit even if refunded before processing', async () => {
    const { seller, purchase } = await sold()
    await refund(db, purchase, seller.vendorId, 'penny', 1n)
    const original = (await reconcile(purchase)).items[0]!
    expect(original.originalMinor).toBe(900n)
    expect(original.reversedMinor).toBe(0n)
    await refund(db, purchase, seller.vendorId, 'more', 2n)
    expect((await reconcile(purchase)).items[0]?.reversedMinor).toBe(2n)
    await refund(db, purchase, seller.vendorId, 'rest')
    const reversed = (await reconcile(purchase)).items[0]!
    expect(reversed).toMatchObject({ id: original.id, originalMinor: 900n, reversedMinor: 900n })
    expect((await getAccountBalance(db, account(reversed))).maturedMinor).toBe(0n)
    expect((await getAccountBalance(db, account(reversed))).lifetimeEarnedMinor).toBe(900n)
    expect((await reconcile(purchase)).items[0]).toEqual(reversed)
    const second = await sold()
    await refund(db, second.purchase, second.seller.vendorId)
    const late = (await reconcile(second.purchase)).items[0]!
    expect(late).toMatchObject({ originalMinor: 900n, reversedMinor: 900n })
    expect((await getAccountBalance(db, account(late))).maturedMinor).toBe(0n)
    expect((await getAccountBalance(db, account(late))).lifetimeEarnedMinor).toBe(900n)
  })

  it('corrects spent principal as existing debt after suspension without blocking a genuine obligation', async () => {
    const { seller, purchase } = await sold({ withdrawalAnchor: 'paid' })
    const earning = (await reconcile(purchase)).items[0]!
    const owned = account(earning)
    const reserved = await db.transaction(tx => reserveAccountFunds(tx, { ...owned, operationId: 'spent-original', amountMinor: 900n, currency: 'EUR', use: 'payout' }))
    await db.transaction(tx => consumeAccountReservation(tx, owned, reserved.id))
    await db.transaction(tx => reviewSeller(tx, admin, { vendorId: seller.vendorId, operationId: 'suspended', action: 'suspend', reason: 'Source review' }))
    await refund(db, purchase, seller.vendorId)
    expect((await reconcile(purchase)).items[0]?.reversedMinor).toBe(900n)
    const balance = await getAccountBalance(db, owned)
    expect(balance.account.status).toBe('frozen')
    expect(balance.carriedDebtMinor).toBe(900n)
    expect(balance.lifetimeEarnedMinor).toBe(900n)
  })

  it('creates any late genuine account already frozen when the seller was suspended before processing', async () => {
    const { seller, purchase } = await sold()
    await db.transaction(tx => reviewSeller(tx, admin, { vendorId: seller.vendorId, operationId: 'suspend-before-earn', action: 'suspend', reason: 'Review' }))
    const earning = (await reconcile(purchase)).items[0]!
    const balance = await getAccountBalance(db, account(earning))
    expect(balance.maturedMinor).toBe(900n)
    expect(balance.account.status).toBe('frozen')
    await expect(db.transaction(tx => requestSellerPayout(tx, seller.actor, { operationId: 'not-now', amountMinor: 100n, currency: 'EUR' })))
      .rejects.toMatchObject({ code: 'SELLER_INVALID_STATE' })
  })

  it('rolls back original earning, account and item projections if an owned metadata write fails', async () => {
    const { purchase } = await sold()
    await db.execute(sql`CREATE FUNCTION fail_seller_items() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'private source failure'; END $$`)
    await db.execute(sql`CREATE TRIGGER fail_seller_items BEFORE INSERT ON seller_earning_item FOR EACH ROW EXECUTE FUNCTION fail_seller_items()`)
    try {
      await expect(reconcile(purchase)).rejects.toMatchObject({ code: 'SELLER_INTEGRITY', message: 'SELLER_INTEGRITY' })
      expect(await db.select().from(sellerEarning)).toHaveLength(0)
      expect(await db.select().from(accountCredits)).toHaveLength(0)
      expect((await db.select().from(ledgerEntries)).filter(item => item.reason === 'account_credit')).toHaveLength(0)
    } finally {
      await db.execute(sql`DROP TRIGGER fail_seller_items ON seller_earning_item`)
      await db.execute(sql`DROP FUNCTION fail_seller_items()`)
    }
    expect((await reconcile(purchase)).items[0]?.originalMinor).toBe(900n)
  })

  it('scopes balances, maturity and stable earning pages by actual owner rather than injected vendorId', async () => {
    const a = await sold(), b = await sold()
    const originalA = (await reconcile(a.purchase)).items[0]!, originalB = (await reconcile(b.purchase)).items[0]!
    const second = await pay(db, await prepare(db, [a.seller]))
    const again = (await reconcile(second)).items[0]!
    expect((await getSellerBalances(db, { ...a.seller.actor, vendorId: b.seller.vendorId } as OrderActor)).map(item => item.account.id)).toEqual([originalA.accountId])
    const page = await listSellerEarnings(db, a.seller.actor, { limit: 1 })
    const next = await listSellerEarnings(db, a.seller.actor, { limit: 1, cursor: page.nextCursor! })
    expect(new Set([...page.items, ...next.items].map(item => item.id))).toEqual(new Set([originalA.id, again.id]))
    expect(next.nextCursor).toBeNull()
    expect(page.items.every(item => item.id !== originalB.id)).toBe(true)
    expect(await db.transaction(tx => matureSellerAccount(tx, a.seller.actor, 'EUR', 10))).toEqual({ processed: 0, remainingDue: false })
    const stranger = await customer(db)
    expect(await getSellerBalances(db, stranger)).toEqual([])
  })

  it('persists verified destination versions and never rewinds the active pointer on an old replay', async () => {
    const seller = await listing(db)
    const original = destination(seller), changed = destination(seller, 'verified-v2', 'another_destination')
    const one = await db.transaction(tx => recordVerifiedSellerDestination(tx, original))
    const two = await db.transaction(tx => recordVerifiedSellerDestination(tx, changed))
    expect(await db.transaction(tx => recordVerifiedSellerDestination(tx, original))).toEqual(one)
    expect(await getSellerDestinations(db, seller.actor)).toEqual([two])
    await expect(db.transaction(tx => recordVerifiedSellerDestination(tx, { ...original, recipient: { kind: 'account', id: 'mutated' } })))
      .rejects.toMatchObject({ code: 'SELLER_CONFLICT' })
    await expect(db.transaction(tx => recordVerifiedSellerDestination(tx, { ...changed, operationId: 'wrong-owner', verifiedOwnerUserId: admin.userId })))
      .rejects.toMatchObject({ code: 'SELLER_NOT_FOUND' })
    await expect(db.transaction(tx => recordVerifiedSellerDestination(tx, { ...changed, operationId: 'currency', currency: 'USD' })))
      .rejects.toMatchObject({ code: 'SELLER_UNCONFIGURED' })
    expect(await db.select().from(sellerDestination)).toHaveLength(2)
  })

  it('keeps the newest verified destination when older evidence arrives late', async () => {
    const seller = await listing(db)
    const late = destination(seller)
    const newer = { ...destination(seller, 'verified-v2', 'another_destination'), verifiedAt: new Date(late.verifiedAt.getTime() + 60_000) }
    const current = await db.transaction(tx => recordVerifiedSellerDestination(tx, newer))
    const recorded = await db.transaction(tx => recordVerifiedSellerDestination(tx, late))
    expect(recorded.recipient.id).toBe('verified_destination')
    expect(await getSellerDestinations(db, seller.actor)).toEqual([current])
    expect(await db.select().from(sellerDestination)).toHaveLength(2)
  })

  it('reserves one real seller payout under original minimum and destination with no affiliate identity', async () => {
    const { seller, earning, payout, verified } = await readyPayout()
    expect(payout).toMatchObject({ vendorId: seller.vendorId, destinationId: verified.id, state: 'ready', amountMinor: 500n, currency: 'EUR',
      funding: { kind: 'account', accountId: earning.accountId, ownerRef: seller.actor.userId }, recipient: { kind: 'account', id: 'verified_destination' } })
    expect(await db.transaction(tx => requestSellerPayout(tx, seller.actor, { operationId: 'request-v1', amountMinor: 500n, currency: 'EUR' }))).toEqual(payout)
    expect((await getAccountBalance(db, account(earning))).maturedMinor).toBe(400n)
    expect(await db.select().from(affiliateEnrollmentsTable)).toHaveLength(0)
    expect(await db.select().from(affiliatePayoutsTable)).toHaveLength(1)
    await expect(db.transaction(tx => requestSellerPayout(tx, seller.actor, { operationId: 'request-v1', amountMinor: 501n, currency: 'EUR' })))
      .rejects.toMatchObject({ code: 'SELLER_CONFLICT' })
    await expect(db.transaction(tx => requestSellerPayout(tx, seller.actor, { operationId: 'below', amountMinor: 1n, currency: 'EUR' }))).rejects.toBeDefined()
  })

  it('atomically rolls back the native payout reservation when seller request metadata cannot be stored', async () => {
    const { seller, purchase } = await sold({ withdrawalAnchor: 'paid' })
    const earning = (await reconcile(purchase)).items[0]!
    await db.transaction(tx => recordVerifiedSellerDestination(tx, destination(seller)))
    await db.execute(sql`CREATE FUNCTION fail_seller_payout() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'private payout linkage'; END $$`)
    await db.execute(sql`CREATE TRIGGER fail_seller_payout BEFORE INSERT ON seller_payout FOR EACH ROW EXECUTE FUNCTION fail_seller_payout()`)
    try {
      await expect(db.transaction(tx => requestSellerPayout(tx, seller.actor, { operationId: 'atomic', amountMinor: 500n, currency: 'EUR' })))
        .rejects.toMatchObject({ code: 'SELLER_INTEGRITY' })
      expect(await db.select().from(affiliatePayoutsTable)).toHaveLength(0)
      expect(await db.select().from(sellerPayout)).toHaveLength(0)
      expect((await getAccountBalance(db, account(earning))).maturedMinor).toBe(900n)
    } finally {
      await db.execute(sql`DROP TRIGGER fail_seller_payout ON seller_payout`)
      await db.execute(sql`DROP FUNCTION fail_seller_payout()`)
    }
  })

  it('keeps original destination after a new verification and permits only actual admin sending', async () => {
    const { seller, payout, earning } = await readyPayout()
    await db.transaction(tx => recordVerifiedSellerDestination(tx, destination(seller, 'replacement', 'new_destination')))
    const rail = provider()
    await expect(sendSellerPayout(db, rail.rail, seller.actor, payout.payoutId)).rejects.toMatchObject({ code: 'SELLER_FORBIDDEN' })
    expect(rail.submit).not.toHaveBeenCalled()
    const sent = await sendSellerPayout(db, rail.rail, admin, payout.payoutId)
    expect(sent.state).toBe('paid')
    expect(rail.submit).toHaveBeenCalledTimes(1)
    expect(rail.submit.mock.calls[0]?.[0]).toEqual({ payoutId: payout.payoutId, amountMinor: 500n, currency: 'EUR', recipient: { kind: 'account', id: 'verified_destination' } })
    expect(await sendSellerPayout(db, rail.rail, admin, payout.payoutId)).toEqual(sent)
    expect(rail.submit).toHaveBeenCalledTimes(1)
    expect((await getAccountBalance(db, account(earning))).maturedMinor).toBe(400n)
  })

  it('blocks a committed unapplied original refund before provider submission even with a still-positive stored balance', async () => {
    const { seller, purchase, payout, earning } = await readyPayout(100n)
    await refund(db, purchase, seller.vendorId, 'unapplied', 119n)
    const rail = provider()
    expect((await getAccountBalance(db, account(earning))).withdrawableMinor).toBe(800n)
    await expect(sendSellerPayout(db, rail.rail, admin, payout.payoutId)).rejects.toMatchObject({ code: 'PAYOUT_FUNDS_CHANGED' })
    expect(rail.submit).not.toHaveBeenCalled()
    expect((await getSellerPayout(db, seller.actor, payout.payoutId))?.state).toBe('ready')
    await reconcile(purchase)
    expect((await sendSellerPayout(db, rail.rail, admin, payout.payoutId)).state).toBe('paid')
    expect(rail.submit).toHaveBeenCalledTimes(1)
  })

  it('keeps the share of a refund that the bank sent back, takes it once, and still pays out the rest', async () => {
    const { seller, purchase, payout } = await readyPayout(100n)
    const made = await refund(db, purchase, seller.vendorId, 'sent-back', 119n)
    const before = (await reconcile(purchase)).items[0]!
    expect(before.reversedMinor).toBeGreaterThan(0n)
    const failed = await db.transaction(tx => recordPurchaseRefundOutcome(tx, purchase.config, purchase.purchase.id, made.id,
      { kind: 'definite_failure', provider: 'fixture-rail', providerRef: made.providerRef!, code: 'SENT_BACK' }))
    expect(failed.state).toBe('failed')
    expect((await reconcile(purchase)).items[0]).toEqual(before)
    expect((await sendSellerPayout(db, provider().rail, admin, payout.payoutId)).state).toBe('paid')
    await refund(db, purchase, seller.vendorId, 'paid-again', 119n)
    expect((await reconcile(purchase)).items[0]).toEqual(before)
  })

  it('retains unknown submission and uses provider reads rather than sending again during recovery', async () => {
    const { seller, payout, earning } = await readyPayout()
    const rail = provider({ status: 'unknown', code: 'AMBIGUOUS' })
    expect((await sendSellerPayout(db, rail.rail, admin, payout.payoutId)).state).toBe('unknown')
    expect((await sendSellerPayout(db, rail.rail, admin, payout.payoutId)).state).toBe('unknown')
    expect(rail.submit).toHaveBeenCalledTimes(1)
    expect((await reconcileSellerPayout(db, rail.rail, admin, payout.payoutId)).state).toBe('unknown')
    expect(rail.read).not.toHaveBeenCalled()
    const recovered = await reconcileSellerPayout(db, rail.rail, admin, payout.payoutId, 'verified_transfer')
    expect(recovered.state).toBe('paid')
    expect(rail.read).toHaveBeenCalledTimes(1)
    expect(rail.submit).toHaveBeenCalledTimes(1)
    await expect(db.transaction(tx => cancelSellerPayout(tx, seller.actor, payout.payoutId))).rejects.toBeDefined()
    expect((await getAccountBalance(db, account(earning))).maturedMinor).toBe(400n)
  })

  it('cancels only the owner original ready reservation even after suspension and protects foreign reads', async () => {
    const { seller, payout, earning } = await readyPayout()
    const other = await listing(db)
    expect(await getSellerPayout(db, other.actor, payout.payoutId)).toBeNull()
    await expect(db.transaction(tx => cancelSellerPayout(tx, other.actor, payout.payoutId))).rejects.toMatchObject({ code: 'SELLER_NOT_FOUND' })
    await db.transaction(tx => reviewSeller(tx, admin, { vendorId: seller.vendorId, operationId: 'suspended', action: 'suspend', reason: 'Source review' }))
    const rail = provider()
    await expect(sendSellerPayout(db, rail.rail, admin, payout.payoutId)).rejects.toBeDefined()
    expect(rail.submit).not.toHaveBeenCalled()
    const cancelled = await db.transaction(tx => cancelSellerPayout(tx, seller.actor, payout.payoutId))
    expect(cancelled.state).toBe('cancelled')
    expect(await db.transaction(tx => cancelSellerPayout(tx, seller.actor, payout.payoutId))).toEqual(cancelled)
    expect((await getAccountBalance(db, account(earning))).maturedMinor).toBe(900n)
    expect((await listSellerPayouts(db, seller.actor, { limit: 1 })).items).toEqual([cancelled])
    expect((await listSellerPayouts(db, other.actor, { limit: 1 })).items).toEqual([])
  })

  it('preserves exact earnings, native payout and destination identities through repeated migration', async () => {
    const { seller, purchase, payout } = await readyPayout()
    const before = await reconcile(purchase)
    const destinations = await getSellerDestinations(db, seller.actor)
    await pushMarketplaceSettlementSchema(db); await pushMarketplaceSettlementSchema(db)
    expect(await reconcile(purchase)).toEqual(before)
    expect(await getSellerPayout(db, seller.actor, payout.payoutId)).toEqual(payout)
    expect(await getSellerDestinations(db, seller.actor)).toEqual(destinations)
    expect(await db.select().from(accountCredits)).toHaveLength(1)
  })

  it('authenticates real transactions and rejects malformed actor/provider facts before effects', async () => {
    const seller = await listing(db)
    await expect(recordVerifiedSellerDestination(db as unknown as PostgresTransaction<MarketplaceSettlementSchema>, destination(seller))).rejects.toSatisfy(isTransactionCapabilityError)
    await expect(db.transaction(tx => recordVerifiedSellerDestination(tx, { ...destination(seller), recipient: { kind: 'account', id: 'contains spaces' } }))).rejects.toBeDefined()
    await expect(getSellerBalances(db, system)).rejects.toMatchObject({ code: 'SELLER_INVALID_INPUT' })
    expect(await db.select().from(sellerDestination)).toHaveLength(0)
  })
})
