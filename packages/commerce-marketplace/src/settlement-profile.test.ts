import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { createPgliteClient } from '@openprim/db/pglite'
import { isTransactionCapabilityError, type PostgresTransaction } from '@openprim/db'
import { openAccount, creditAccount, getAccountBalance, pushAccountsSchema } from '@openprim/ledger/accounts'
import { quoteShipping } from '@openprim/commerce-fulfillment/shipping'
import type { OrderActor } from '@openprim/commerce-orders'
import { system } from '@openprim/util/actor'
import { applyAsVendor, isVendorTermsError, pushSchema, setVendorCommissionRate } from './index.js'
import { vendor } from './schema.js'
import {
  applySeller, getSellerProfile, getAdminSellerProfile, listSellerApplications, configureSellerShipping,
  configureSellerTerms, reviewSeller, createMarketplaceVendorReader, pushMarketplaceSettlementSchema,
  marketplaceSettlementSchema, sellerProfile, sellerTerms, sellerTermRule, sellerService, sellerReview, sellerAccountLink,
  SellerSettlementError, isSellerSettlementError, type SellerShippingInput, type ConfigureSellerTermsInput,
} from './settlement.js'

const OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const ADMIN = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const owner = { userId: OWNER, capabilities: [] }, admin = { userId: ADMIN, capabilities: ['orders.manage', 'vendors.manage', 'affiliate.manage'] }
let db: ReturnType<typeof createPgliteClient<typeof marketplaceSettlementSchema>>
const application = (operationId = 'application') => ({ operationId, name: 'Independent Seller' })
function shipping(): SellerShippingInput {
  return { origin: { name: 'Warehouse', line1: '10 Example Road', city: 'Example', postalCode: '12345', country: 'US' },
    services: [{ id: 'ship-us', method: 'delivery', currency: 'USD', priceMode: 'exclusive', amountMinor: 199n, freeThresholdMinor: 5000n, countries: ['US'] },
      { id: 'pickup-us', method: 'pickup', currency: 'USD', priceMode: 'exclusive', amountMinor: 0n, freeThresholdMinor: null, countries: ['US'], pickupLocationId: 'pickup-point' }] }
}
function terms(vendorId: string, operationId = 'terms-v1'): ConfigureSellerTermsInput {
  return { vendorId, operationId, merchandiseFeeBasisPoints: 2000, shippingFeeBasisPoints: 0,
    rules: [{ currency: 'USD', holdSeconds: 3600, withdrawalAnchor: 'confirmed', withdrawalDelaySeconds: 0, minimumPayoutMinor: 100n }] }
}
async function configured() {
  const profile = await db.transaction(tx => applySeller(tx, owner, application()))
  await db.transaction(tx => configureSellerShipping(tx, owner, shipping()))
  const policy = await db.transaction(tx => configureSellerTerms(tx, admin, terms(profile.vendorId)))
  return { profile, policy }
}
beforeAll(async () => { db = createPgliteClient({ schema: marketplaceSettlementSchema }); await pushSchema(db); await pushAccountsSchema(db); await pushMarketplaceSettlementSchema(db) })
beforeEach(async () => { await db.execute(sql`TRUNCATE seller_review, seller_service, seller_term_rule, seller_terms,
  seller_account_link, seller_profile, vendor, ledger_account, ledger_entries, wallet_balances, wallet_vesting, ledger_entry_vesting CASCADE`) })
afterAll(async () => { await db?.$client.close() })

describe('seller onboarding and immutable settlement policy', () => {
  it('creates one pending vendor for the actual actor and returns current state on application replay', async () => {
    const injected = { ...application(), ownerUserId: OTHER, status: 'approved', commissionBps: 0, vendorId: crypto.randomUUID() }
    const created = await db.transaction(tx => applySeller(tx, { ...owner, vendorId: crypto.randomUUID() } as OrderActor, injected))
    expect(created).toMatchObject({ ownerUserId: OWNER, name: application().name, status: 'pending', origin: null,
      shippingFeeBasisPoints: null, settlementPolicyRef: null, services: [] })
    expect(created.createdAt).toBeInstanceOf(Date)
    expect(created.vendorId).not.toBe(injected.vendorId)
    expect(await db.transaction(tx => applySeller(tx, owner, application()))).toEqual(created)
    await expect(db.transaction(tx => applySeller(tx, owner, { ...application(), name: 'Changed request' }))).rejects.toMatchObject({ code: 'SELLER_CONFLICT' })
    await expect(db.transaction(tx => applySeller(tx, owner, application('second-key')))).rejects.toMatchObject({ code: 'SELLER_CONFLICT' })
    expect(await db.select().from(vendor)).toHaveLength(1)
  })
  it('reads existing legacy vendors without fabricating an application history or retroactive terms', async () => {
    const legacy = await db.transaction(tx => applyAsVendor(tx, { ownerUserId: OWNER, name: 'Legacy Seller' }))
    expect(await getSellerProfile(db, owner)).toMatchObject({ vendorId: legacy.id, origin: null, settlementPolicyRef: null })
    await expect(db.transaction(tx => applySeller(tx, owner, application()))).rejects.toMatchObject({ code: 'SELLER_CONFLICT' })
    expect((await listSellerApplications(db, admin, { limit: 10 })).items).toEqual([])
    await db.transaction(tx => configureSellerTerms(tx, admin, terms(legacy.id)))
    expect((await getSellerProfile(db, owner))?.settlementPolicyRef).toBeTruthy()
    expect((await listSellerApplications(db, admin, { limit: 10 })).items).toEqual([])
  })
  it('scopes seller profile and admin listing using real user identity rather than vendor injection', async () => {
    const created = await db.transaction(tx => applySeller(tx, owner, application()))
    expect(await getSellerProfile(db, { userId: OTHER, capabilities: [], vendorId: created.vendorId } as OrderActor)).toBeNull()
    expect(await getAdminSellerProfile(db, admin, created.vendorId)).toEqual(created)
    await expect(getAdminSellerProfile(db, owner, created.vendorId)).rejects.toMatchObject({ code: 'SELLER_FORBIDDEN' })
    await expect(listSellerApplications(db, { userId: OWNER, capabilities: ['orders.manage', 'affiliate.manage'] }, { limit: 1 }))
      .rejects.toMatchObject({ code: 'SELLER_FORBIDDEN' })
    expect((await listSellerApplications(db, system, { limit: 1 })).items).toEqual([created])
    // Who decided is saved, so it has to be a person.
    await expect(db.transaction(tx => configureSellerTerms(tx, system, terms(created.vendorId)))).rejects.toMatchObject({ code: 'SELLER_INVALID_INPUT' })
    expect(await getAdminSellerProfile(db, admin, crypto.randomUUID())).toBeNull()
  })
  it('stores native shipping values with server-derived seller ownership and quote behavior', async () => {
    const created = await db.transaction(tx => applySeller(tx, owner, application()))
    const input = shipping()
    Object.assign(input.services[0]!, { vendorId: crypto.randomUUID() })
    const saved = await db.transaction(tx => configureSellerShipping(tx, owner, input))
    expect(saved.origin).toEqual(input.origin)
    expect(saved.services).toHaveLength(2)
    expect(saved.services.every(service => service.vendorId === created.vendorId)).toBe(true)
    expect(quoteShipping({ currency: 'USD', groups: [{ id: 'owned-shipping', vendorId: created.vendorId,
      selectedServiceId: 'ship-us', destinationCountry: 'US', qualifyingSubtotalMinor: 1000n,
      services: saved.services }] }).lines[0]?.amountMinor).toBe(199n)
    expect(saved.status).toBe('pending')
    expect(saved.settlementPolicyRef).toBeNull()
  })
  it('copies shipping and terms before awaited writes and rejects sparse or malformed values', async () => {
    const created = await db.transaction(tx => applySeller(tx, owner, application()))
    const input = shipping()
    const saved = await db.transaction(tx => {
      const pending = configureSellerShipping(tx, owner, input)
      input.origin.country = 'GB'; input.services[0]!.amountMinor = 9999n
      return pending
    })
    expect(saved.origin?.country).toBe('US')
    expect(saved.services.find(service => service.id === 'ship-us')?.amountMinor).toBe(199n)
    const policy = terms(created.vendorId)
    const termsResult = await db.transaction(tx => {
      const pending = configureSellerTerms(tx, admin, policy)
      policy.rules[0]!.minimumPayoutMinor = 9000n
      policy.merchandiseFeeBasisPoints = 0
      return pending
    })
    expect(termsResult.rules[0]?.minimumPayoutMinor).toBe(100n)
    for (const candidate of [{ ...shipping(), services: new Array(1) }, { ...shipping(), services: [] },
      { ...shipping(), services: [{ ...shipping().services[0]!, amountMinor: -1n }] }]) {
      await expect(db.transaction(tx => configureSellerShipping(tx, owner, candidate))).rejects.toBeDefined()
    }
    await expect(db.transaction(tx => configureSellerTerms(tx, admin, { ...terms(created.vendorId, 'bad'), rules: new Array(1) }))).rejects.toBeDefined()
    expect((await getSellerProfile(db, owner))?.services).toEqual(saved.services)
  })
  it('retains immutable terms and prevents a replay from rolling the current version backwards', async () => {
    const { profile, policy } = await configured()
    const nextInput = { ...terms(profile.vendorId, 'terms-v2'), merchandiseFeeBasisPoints: 1500 }
    const next = await db.transaction(tx => configureSellerTerms(tx, admin, nextInput))
    expect(next.id).not.toBe(policy.id)
    expect(await db.transaction(tx => configureSellerTerms(tx, admin, terms(profile.vendorId)))).toEqual(policy)
    expect((await getSellerProfile(db, owner))?.settlementPolicyRef).toBe(next.id)
    expect((await getSellerProfile(db, owner))?.merchandiseFeeBasisPoints).toBe(1500)
    await expect(db.transaction(tx => configureSellerTerms(tx, admin, { ...nextInput, shippingFeeBasisPoints: 1000 }))).rejects.toMatchObject({ code: 'SELLER_CONFLICT' })
    expect(await db.select().from(sellerTerms)).toHaveLength(2)
    expect(await db.select().from(sellerTermRule)).toHaveLength(2)
  })
  it('requires admin terms and fully configured services before approval', async () => {
    const created = await db.transaction(tx => applySeller(tx, owner, application()))
    const approval = { vendorId: created.vendorId, operationId: 'approve', action: 'approve' as const, reason: 'Verified fixture identity' }
    await expect(db.transaction(tx => reviewSeller(tx, admin, approval))).rejects.toMatchObject({ code: 'SELLER_UNCONFIGURED' })
    await db.transaction(tx => configureSellerShipping(tx, owner, shipping()))
    await expect(db.transaction(tx => configureSellerTerms(tx, owner, terms(created.vendorId)))).rejects.toMatchObject({ code: 'SELLER_FORBIDDEN' })
    await db.transaction(tx => configureSellerTerms(tx, admin, { ...terms(created.vendorId), rules: [{ ...terms(created.vendorId).rules[0]!, currency: 'EUR' }] }))
    await expect(db.transaction(tx => reviewSeller(tx, admin, approval))).rejects.toMatchObject({ code: 'SELLER_UNCONFIGURED' })
    await db.transaction(tx => configureSellerTerms(tx, admin, terms(created.vendorId, 'usd-terms')))
    const review = await db.transaction(tx => reviewSeller(tx, admin, approval))
    expect(review).toMatchObject({ vendorId: created.vendorId, actorUserId: ADMIN, action: 'approve', status: 'approved' })
    expect((await getSellerProfile(db, owner))?.status).toBe('approved')
    expect(await db.transaction(tx => reviewSeller(tx, admin, approval))).toEqual(review)
  })
  it('returns frozen review outcomes while current profile reflects later suspension and freezes linked accounts', async () => {
    const { profile } = await configured()
    const approval = { vendorId: profile.vendorId, operationId: 'approve', action: 'approve' as const, reason: 'Reviewed' }
    const approved = await db.transaction(tx => reviewSeller(tx, admin, approval))
    const account = await db.transaction(tx => openAccount(tx, { ownerRef: OWNER, purpose: `seller:${profile.vendorId}`, currency: 'USD', kind: 'cash' }))
    await db.transaction(tx => creditAccount(tx, { accountId: account.id, ownerRef: OWNER, operationId: 'original-sale', amountMinor: 1000n, currency: 'USD',
      sourceType: 'order', sourceId: 'original', matureAt: new Date(0), withdrawableAt: new Date(0) }))
    await db.insert(sellerAccountLink).values({ vendorId: profile.vendorId, currency: 'USD', accountId: account.id, ownerUserId: OWNER, createdAt: new Date() })
    const suspended = await db.transaction(tx => reviewSeller(tx, admin, { ...approval, operationId: 'suspend', action: 'suspend', reason: 'Review required' }))
    expect(suspended.status).toBe('suspended')
    expect(await db.transaction(tx => reviewSeller(tx, admin, approval))).toEqual(approved)
    expect((await getSellerProfile(db, owner))?.status).toBe('suspended')
    expect((await getAccountBalance(db, { accountId: account.id, ownerRef: OWNER })).account.status).toBe('frozen')
    await expect(db.transaction(tx => configureSellerShipping(tx, owner, shipping()))).rejects.toMatchObject({ code: 'SELLER_INVALID_STATE' })
    await expect(db.transaction(tx => reviewSeller(tx, admin, { ...approval, reason: 'different audit reason' }))).rejects.toMatchObject({ code: 'SELLER_CONFLICT' })
  })
  it('loads actual approved vendor configuration with its immutable policy reference', async () => {
    const { profile, policy } = await configured()
    const reader = createMarketplaceVendorReader<typeof marketplaceSettlementSchema>()
    await expect(db.transaction(tx => reader.lockVendors(tx, [profile.vendorId]))).rejects.toMatchObject({ code: 'SELLER_INVALID_STATE' })
    await db.transaction(tx => reviewSeller(tx, admin, { vendorId: profile.vendorId, operationId: 'approve', action: 'approve', reason: 'Complete' }))
    const [facts] = await db.transaction(tx => reader.lockVendors(tx, [profile.vendorId]))
    expect(facts).toMatchObject({ vendorId: profile.vendorId, ownerUserId: OWNER, status: 'approved',
      merchandiseFeeBasisPoints: 2000, shippingFeeBasisPoints: 0, settlementPolicyRef: policy.id, shippingOriginCountry: 'US' })
    expect(facts!.services).toHaveLength(2)
    await db.update(vendor).set({ commissionBps: 1 }).where(eq(vendor.id, profile.vendorId))
    await expect(db.transaction(tx => reader.lockVendors(tx, [profile.vendorId]))).rejects.toMatchObject({ code: 'SELLER_INTEGRITY' })
  })
  it('changes the rate of a seller with terms only together with their terms', async () => {
    const { profile } = await configured()
    const setRate = (bps: number) => db.transaction(tx => setVendorCommissionRate(tx, admin, profile.vendorId, bps))
    await expect(setRate(1200)).rejects.toSatisfy(isVendorTermsError)
    expect(await getSellerProfile(db, owner)).toMatchObject({ merchandiseFeeBasisPoints: 2000 })
    expect((await listSellerApplications(db, admin, { limit: 10 })).items).toHaveLength(1)

    await db.transaction(tx => configureSellerTerms(tx, admin, { ...terms(profile.vendorId, 'terms-v2'), merchandiseFeeBasisPoints: 1200 }))
    expect(await getSellerProfile(db, owner)).toMatchObject({ merchandiseFeeBasisPoints: 1200 })

    // Repairs a rate that an earlier version changed alone.
    await db.update(vendor).set({ commissionBps: 1 }).where(eq(vendor.id, profile.vendorId))
    await setRate(1200)
    expect(await getSellerProfile(db, owner)).toMatchObject({ merchandiseFeeBasisPoints: 1200 })
  })
  it('sets the rate of a seller who has no terms yet', async () => {
    const profile = await db.transaction(tx => applySeller(tx, owner, application()))
    await db.transaction(tx => setVendorCommissionRate(tx, admin, profile.vendorId, 1200))
    expect(await getSellerProfile(db, owner)).toMatchObject({ merchandiseFeeBasisPoints: 1200, settlementPolicyRef: null })
  })
  it('keeps application pagination owner-safe and bounded', async () => {
    const first = await db.transaction(tx => applySeller(tx, owner, application()))
    const second = await db.transaction(tx => applySeller(tx, { userId: OTHER, capabilities: [] }, application()))
    const page = await listSellerApplications(db, admin, { limit: 1 })
    expect(page.items).toHaveLength(1)
    const next = await listSellerApplications(db, admin, { limit: 1, cursor: page.nextCursor! })
    expect(new Set([...page.items, ...next.items].map(item => item.vendorId))).toEqual(new Set([first.vendorId, second.vendorId]))
    expect(next.nextCursor).toBeNull()
    await expect(listSellerApplications(db, owner, { limit: 10 })).rejects.toMatchObject({ code: 'SELLER_FORBIDDEN' })
    await expect(listSellerApplications(db, admin, { limit: 0 })).rejects.toMatchObject({ code: 'SELLER_INVALID_INPUT' })
  })
  it('rolls back approval and its account freeze when the review journal fails', async () => {
    const { profile } = await configured()
    await db.execute(sql`CREATE FUNCTION fail_seller_review() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'private review detail'; END $$`)
    await db.execute(sql`CREATE TRIGGER fail_seller_review BEFORE INSERT ON seller_review FOR EACH ROW EXECUTE FUNCTION fail_seller_review()`)
    try {
      await expect(db.transaction(tx => reviewSeller(tx, admin, { vendorId: profile.vendorId, operationId: 'approve', action: 'approve', reason: 'Test' })))
        .rejects.toMatchObject({ code: 'SELLER_INTEGRITY', message: 'SELLER_INTEGRITY' })
      expect((await getSellerProfile(db, owner))?.status).toBe('pending')
      expect(await db.select().from(sellerReview)).toHaveLength(0)
    } finally {
      await db.execute(sql`DROP TRIGGER fail_seller_review ON seller_review`)
      await db.execute(sql`DROP FUNCTION fail_seller_review()`)
    }
    expect((await db.transaction(tx => reviewSeller(tx, admin, { vendorId: profile.vendorId, operationId: 'approve', action: 'approve', reason: 'Test' }))).status).toBe('approved')
  })
  it('uses locale-independent service identity order and preserves distinct configured currencies', async () => {
    const profile = await db.transaction(tx => applySeller(tx, owner, application()))
    const input = shipping()
    input.services = [
      { ...input.services[0]!, id: 'z-delivery' },
      { ...input.services[0]!, id: 'A-delivery', currency: 'EUR', priceMode: 'inclusive', countries: ['DE'] },
      { ...input.services[1]!, id: 'a-pickup' },
    ]
    const configured = await db.transaction(tx => configureSellerShipping(tx, owner, input))
    expect(configured.services.map(item => item.id)).toEqual(['A-delivery', 'a-pickup', 'z-delivery'])
    expect((await getSellerProfile(db, owner))?.services).toEqual(configured.services)
    expect(configured.services.every(item => item.vendorId === profile.vendorId)).toBe(true)
  })

  it('rolls back seller suspension and real linked-account freeze when the immutable review write fails', async () => {
    const { profile } = await configured()
    await db.transaction(tx => reviewSeller(tx, admin, { vendorId: profile.vendorId, operationId: 'approved', action: 'approve', reason: 'Verified' }))
    const account = await db.transaction(tx => openAccount(tx, { ownerRef: OWNER, purpose: `seller:${profile.vendorId}`, kind: 'cash', currency: 'USD' }))
    await db.transaction(tx => creditAccount(tx, { accountId: account.id, ownerRef: OWNER, operationId: 'owned-credit', amountMinor: 1000n,
      currency: 'USD', sourceType: 'test', sourceId: 'owned', matureAt: new Date(0), withdrawableAt: new Date(0) }))
    await db.insert(sellerAccountLink).values({ vendorId: profile.vendorId, currency: 'USD', accountId: account.id, ownerUserId: OWNER, createdAt: new Date() })
    await db.execute(sql`CREATE FUNCTION fail_seller_suspend_review() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'private review error'; END $$`)
    await db.execute(sql`CREATE TRIGGER fail_seller_suspend_review BEFORE INSERT ON seller_review FOR EACH ROW EXECUTE FUNCTION fail_seller_suspend_review()`)
    try {
      await expect(db.transaction(tx => reviewSeller(tx, admin, { vendorId: profile.vendorId, operationId: 'suspend', action: 'suspend', reason: 'Review' })))
        .rejects.toMatchObject({ code: 'SELLER_INTEGRITY', message: 'SELLER_INTEGRITY' })
      expect((await getSellerProfile(db, owner))?.status).toBe('approved')
      const balance = await getAccountBalance(db, { accountId: account.id, ownerRef: OWNER })
      expect(balance.account.status).toBe('active')
      expect(balance.withdrawableMinor).toBe(1000n)
    } finally {
      await db.execute(sql`DROP TRIGGER fail_seller_suspend_review ON seller_review`)
      await db.execute(sql`DROP FUNCTION fail_seller_suspend_review()`)
    }
  })

  it('preserves legacy vendor and immutable current terms through repeated migration', async () => {
    const { profile, policy } = await configured()
    const before = await getSellerProfile(db, owner)
    await pushSchema(db); await pushMarketplaceSettlementSchema(db); await pushMarketplaceSettlementSchema(db)
    expect(await getSellerProfile(db, owner)).toEqual(before)
    expect(await db.transaction(tx => configureSellerTerms(tx, admin, terms(profile.vendorId)))).toEqual(policy)
    expect(await db.select().from(vendor)).toHaveLength(1)
  })
  it('checks required update effects and refuses malformed actors and nontransactional mutation', async () => {
    await expect(applySeller(db as unknown as PostgresTransaction<typeof marketplaceSettlementSchema>, owner, application())).rejects.toSatisfy(isTransactionCapabilityError)
    await expect(db.transaction(tx => applySeller(tx, { userId: '', capabilities: [] }, application()))).rejects.toMatchObject({ code: 'SELLER_INVALID_INPUT' })
    const error = new SellerSettlementError('SELLER_INVALID_INPUT', 'input')
    expect(isSellerSettlementError(error)).toBe(true)
    expect(isSellerSettlementError({ name: error.name, code: error.code, httpStatus: error.httpStatus, message: error.message })).toBe(true)
    expect(isSellerSettlementError({ name: error.name, code: 'OTHER', httpStatus: 422, message: '' })).toBe(false)
    expect(isSellerSettlementError(null)).toBe(false)
  })
})
