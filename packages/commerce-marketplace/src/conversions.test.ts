import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { isTransactionCapabilityError, type PostgresTransaction } from '@openprim/db'
import { getAccountBalance, matureAccountCredits, reserveAccountFunds, consumeAccountReservation, setAccountStatus } from '@openprim/ledger/accounts'
import { ledgerEntries } from '@openprim/ledger'
import { enrollAffiliate, createProgramLink, recordProgramClick, setProgramLinkActive, setAffiliateEnrollmentStatus } from './programs.js'
import { _resetVelocityMap } from '@openprim/affiliate/security'
import { resetAdaptersForTest, resetFraudAdapterRegistrationForTest } from '@openprim/affiliate/fraud'
import { referralsTable } from '@openprim/affiliate/schema'
import {
  copyProgramRewardPolicy, freezeProgramConversion, reconcileProgramConversion, getProgramConversion, listProgramConversions,
  listProgramConversionsForReconciliation, pushProgramConversionsSchema,
  buildProgramConversionOperationKey, ProgramConversionError, isProgramConversionError,
  programConversion, programBuyerUsage,
  type ProgramConversion, type ProgramRewardPolicy, type FreezeProgramConversionInput, type ReconcileProgramConversionDependencies,
} from './conversions.js'
import {
  BENEFICIARY, BUYER, SECOND_BENEFICIARY, SECOND_BUYER, SELLER, ADMIN,
  conversionSource, makeConversionFixture, resetConversionFixture, purchaseReader, fraudHost,
  source, paid, refunds, screening,
  type ConversionFixtureDb, type ConversionFixtureSchema,
} from './test/conversion-fixture.js'

let db: ConversionFixtureDb
const visitor = 'conversion_visitor_reference_entropy_001'
const commission = { resolve: ({ amountPaidMinor }: { amountPaidMinor: bigint }) => amountPaidMinor / 10n }
function policy(kind: 'affiliate' | 'referral' = 'affiliate'): ProgramRewardPolicy {
  return { programKey: kind === 'affiliate' ? 'partners' : 'friends', version: 'policy-v1', kind, currency: 'USD',
    attributionModel: 'last-click', firstPurchaseOnly: kind === 'referral', maxOrdersPerBuyer: kind === 'referral' ? 1 : 2,
    earningWindowSeconds: 86400, accountPurpose: kind === 'affiliate' ? 'affiliate-earnings' : 'referral-credit',
    accountKind: kind === 'affiliate' ? 'cash' : 'credit', maturityAnchor: 'paid', holdSeconds: 0,
    withdrawalAnchor: kind === 'affiliate' ? 'confirmed' : 'never', withdrawalDelaySeconds: 0 }
}
async function attribution(kind: 'affiliate' | 'referral' = 'affiliate', ownerUserId = BENEFICIARY, programKey = policy(kind).programKey) {
  if (kind === 'affiliate') await db.transaction(tx => enrollAffiliate(tx, { userId: ownerUserId, capabilities: [] }, { accepted: true, termsVersion: 'terms-v1' }))
  const link = await db.transaction(tx => createProgramLink(tx, { userId: ownerUserId, capabilities: [] }, { operationId: crypto.randomUUID(), programKey, kind, targetPath: '/products/example' }))
  const result = await db.transaction(tx => recordProgramClick(tx, { code: link.code, operationId: crypto.randomUUID(), visitorRef: visitor, windowSeconds: 86400,
    security: { ipHash: '0123456789abcdef', refererUrl: 'https://publisher.example/story', userAgent: 'FixtureBrowser', country: 'US',
      secFetch: { secFetchMode: 'navigate', secFetchDest: 'document', secFetchSite: 'cross-site' },
      settings: { allowedCountries: ['US'], brandKeywordBlocklist: [], disallowedRefererHosts: [], couponDomains: [] } } }))
  if (!result.accepted) throw new Error('Expected an accepted fixture click')
  return { link, receiptId: result.receiptId }
}
async function draft(options: { checkoutId?: string; buyerUserId?: string; ownerUserId?: string; policy?: ProgramRewardPolicy } = {}) {
  const config = options.policy ?? policy()
  const checkoutId = options.checkoutId ?? 'purchase-one'
  const buyerUserId = options.buyerUserId ?? BUYER
  const receipt = await attribution(config.kind, options.ownerUserId ?? BENEFICIARY, config.programKey)
  await source(db, checkoutId, buyerUserId)
  const input: FreezeProgramConversionInput = { checkoutId, buyerUserId, receiptId: receipt.receiptId, visitorRef: visitor, policy: config }
  const frozen = await db.transaction(tx => freezeProgramConversion(tx, { source: purchaseReader, commission }, input))
  return { ...receipt, input, frozen }
}
const PARTNER_ONLY = ['beneficiaryUserId', 'nominalMinor', 'creditedMinor', 'reversedMinor', 'accountId', 'creditId']
const buyerSees = (row: ProgramConversion) => Object.fromEntries(Object.entries(row).filter(([key]) => !PARTNER_ONLY.includes(key)))
const target = (row: ProgramConversion, buyerUserId = BUYER) => ({ conversionId: row.id, checkoutId: row.checkoutId, buyerUserId })
const reconcile = (row: ProgramConversion, buyerUserId = BUYER, checks: Partial<ReconcileProgramConversionDependencies<ConversionFixtureSchema>> = {}) =>
  db.transaction(tx => reconcileProgramConversion(tx, { source: purchaseReader, fraudHost, fraudConfig: screening(), ...checks }, target(row, buyerUserId)))
const allOff = () => Object.fromEntries(Object.keys(screening()).map(key => [key, { enabled: false }]))
const accountTarget = (row: ProgramConversion, ownerRef = BENEFICIARY) => ({ accountId: row.accountId!, ownerRef })
async function confirm(checkoutId = 'purchase-one', at = new Date()) {
  await db.update(conversionSource).set({ confirmedAt: at, confirmationRef: `buyer-confirmed-${checkoutId}` }).where(eq(conversionSource.id, checkoutId))
}

beforeAll(async () => { db = await makeConversionFixture() })
beforeEach(async () => {
  await resetConversionFixture(db)
  _resetVelocityMap()
  resetAdaptersForTest()
  resetFraudAdapterRegistrationForTest()
})
afterAll(async () => { await db?.$client.close() })

describe('conversions', () => {
  it('validates and copies reusable program policy configuration without aliasing the caller', () => {
    const input = policy()
    const result = copyProgramRewardPolicy(input)
    expect(result).toEqual(input)
    input.version = 'changed-later'
    expect(result.version).toBe('policy-v1')
    expect(() => copyProgramRewardPolicy({ ...policy(), holdSeconds: -1 })).toThrow(ProgramConversionError)
    expect(() => copyProgramRewardPolicy({ ...policy(), accountKind: 'credit', withdrawalAnchor: 'paid' })).toThrow(ProgramConversionError)
  })

  it('freezes genuine visitor attribution before payment with no fake referral or ledger entry', async () => {
    const { frozen } = await draft()
    expect(frozen).toMatchObject({ checkoutId: 'purchase-one', programKey: 'partners', kind: 'affiliate', beneficiaryUserId: BENEFICIARY,
      state: 'frozen', currency: 'USD', nominalMinor: 199n, creditedMinor: 0n, reversedMinor: 0n, accountId: null, creditId: null })
    expect(await db.select().from(referralsTable)).toHaveLength(0)
    expect(await db.select().from(ledgerEntries)).toHaveLength(0)
    expect(await db.select().from(programBuyerUsage)).toHaveLength(0)
  })

  it('keeps immutable attribution on identical replay after link deactivation without rerunning commission', async () => {
    const { frozen, input, link } = await draft()
    await db.transaction(tx => setProgramLinkActive(tx, { userId: BENEFICIARY, capabilities: [] }, { linkId: link.id, active: false }))
    const changedResolver = { resolve: vi.fn(() => { throw new Error('A replay must not evaluate current policy') }) }
    expect(await db.transaction(tx => freezeProgramConversion(tx, { source: purchaseReader, commission: changedResolver }, input))).toEqual(frozen)
    expect(changedResolver.resolve).not.toHaveBeenCalled()
    await expect(db.transaction(tx => freezeProgramConversion(tx, { source: purchaseReader, commission }, { ...input, policy: { ...input.policy, version: 'policy-v2' } })))
      .rejects.toMatchObject({ code: 'CONVERSION_CONFLICT' })
  })

  it('refuses new post-payment attribution and persists a no-attribution tombstone', async () => {
    await source(db)
    const input: FreezeProgramConversionInput = { checkoutId: 'purchase-one', buyerUserId: BUYER, receiptId: null, visitorRef: visitor, policy: policy() }
    const empty = await db.transaction(tx => freezeProgramConversion(tx, { source: purchaseReader, commission }, input))
    expect(empty).toMatchObject({ state: 'excluded', reason: 'NO_ATTRIBUTION', beneficiaryUserId: null, nominalMinor: 0n })
    await paid(db)
    const receipt = await attribution()
    await expect(db.transaction(tx => freezeProgramConversion(tx, { source: purchaseReader, commission }, { ...input, receiptId: receipt.receiptId })))
      .rejects.toMatchObject({ code: 'CONVERSION_CONFLICT' })
    await source(db, 'already-paid')
    await paid(db, 'already-paid')
    await expect(db.transaction(tx => freezeProgramConversion(tx, { source: purchaseReader, commission }, { ...input, checkoutId: 'already-paid', receiptId: receipt.receiptId })))
      .rejects.toMatchObject({ code: 'CONVERSION_CONFLICT' })
    expect(await db.select().from(ledgerEntries)).toHaveLength(0)
  })

  it('rejects wrong visitor, receipt kind, source owner and source currency without creating an earning', async () => {
    const receipt = await attribution()
    await source(db)
    const input: FreezeProgramConversionInput = { checkoutId: 'purchase-one', buyerUserId: BUYER, receiptId: receipt.receiptId,
      visitorRef: 'different_conversion_visitor_entropy_002', policy: policy() }
    expect((await db.transaction(tx => freezeProgramConversion(tx, { source: purchaseReader, commission }, input))).reason).toBe('NO_ATTRIBUTION')
    await source(db, 'foreign-owner')
    await expect(db.transaction(tx => freezeProgramConversion(tx, { source: purchaseReader, commission }, { ...input, checkoutId: 'foreign-owner', buyerUserId: SECOND_BUYER })))
      .rejects.toMatchObject({ code: 'CONVERSION_NOT_FOUND' })
    await source(db, 'currency')
    await expect(db.transaction(tx => freezeProgramConversion(tx, { source: purchaseReader, commission }, { ...input, checkoutId: 'currency', visitorRef: visitor, policy: { ...policy(), currency: 'EUR' } })))
      .rejects.toMatchObject({ code: 'CONVERSION_CONFLICT' })
    expect(await db.select().from(ledgerEntries)).toHaveLength(0)
  })

  it('waits for authoritative paid proof, then credits once with no default cash withdrawal', async () => {
    const { frozen } = await draft()
    expect((await reconcile(frozen)).state).toBe('waiting')
    await db.update(conversionSource).set({ state: 'unknown' }).where(eq(conversionSource.id, frozen.checkoutId))
    expect((await reconcile(frozen)).state).toBe('waiting')
    expect(await db.select().from(ledgerEntries)).toHaveLength(0)
    await paid(db)
    const earned = await reconcile(frozen)
    expect(earned).toMatchObject({ state: 'credited', creditedMinor: 199n, reversedMinor: 0n, withdrawableAt: null })
    expect(earned.creditId).toBeTruthy()
    expect(await reconcile(frozen)).toEqual(earned)
    expect(await db.select().from(ledgerEntries)).toHaveLength(1)
    expect((await getAccountBalance(db, accountTarget(earned))).maturedMinor).toBe(199n)
    expect((await db.select().from(programBuyerUsage))[0]?.qualifyingOrders).toBe(1)
  })

  it('preserves actual confirmation as the withdrawal signal and does not remint or move dates', async () => {
    const { frozen } = await draft()
    await paid(db)
    const earned = await reconcile(frozen)
    await db.transaction(tx => matureAccountCredits(tx, accountTarget(earned), 100))
    expect((await getAccountBalance(db, accountTarget(earned))).withdrawableMinor).toBe(0n)
    await confirm()
    const confirmed = await reconcile(frozen)
    expect(confirmed.withdrawableAt).toBeInstanceOf(Date)
    expect(confirmed.creditId).toBe(earned.creditId)
    expect((await getAccountBalance(db, accountTarget(earned))).withdrawableMinor).toBe(199n)
    expect(await reconcile(frozen)).toEqual(confirmed)
    await db.update(conversionSource).set({ confirmationRef: 'a-different-proof' }).where(eq(conversionSource.id, frozen.checkoutId))
    await expect(reconcile(frozen)).rejects.toMatchObject({ code: 'CONVERSION_CONFLICT' })
    expect(await db.select().from(ledgerEntries)).toHaveLength(1)
  })

  it('waits for a configured confirmation maturity anchor instead of treating payment or delivery as confirmation', async () => {
    const { frozen } = await draft({ policy: { ...policy(), maturityAnchor: 'confirmed', holdSeconds: 3600 } })
    await paid(db)
    expect(await reconcile(frozen)).toMatchObject({ state: 'waiting', reason: 'CONFIRMATION_REQUIRED', creditId: null })
    expect(await db.select().from(ledgerEntries)).toHaveLength(0)
    const confirmedAt = new Date()
    await confirm('purchase-one', confirmedAt)
    const earned = await reconcile(frozen)
    expect(earned.matureAt?.getTime()).toBe(confirmedAt.getTime() + 3600000)
    expect((await db.select().from(programBuyerUsage))[0]?.qualifyingOrders).toBe(1)
  })

  it('holds a first-purchase conversion while an earlier source is uncertain and later qualifies once', async () => {
    await source(db, 'older-unknown')
    await db.update(conversionSource).set({ state: 'unknown', createdAt: new Date(Date.now() - 60000) }).where(eq(conversionSource.id, 'older-unknown'))
    const { frozen } = await draft({ policy: policy('referral') })
    await paid(db)
    expect(await reconcile(frozen)).toMatchObject({ state: 'held', reason: 'FIRST_PURCHASE_PENDING', creditId: null })
    await db.update(conversionSource).set({ state: 'cancelled' }).where(eq(conversionSource.id, 'older-unknown'))
    const earned = await reconcile(frozen)
    expect(earned.state).toBe('credited')
    expect((await getAccountBalance(db, accountTarget(earned))).account.kind).toBe('credit')
    expect(earned.withdrawableAt).toBeNull()
    await db.transaction(tx => matureAccountCredits(tx, accountTarget(earned), 100))
    expect((await getAccountBalance(db, accountTarget(earned))).withdrawableMinor).toBe(0n)
    await expect(db.transaction(tx => reserveAccountFunds(tx, { ...accountTarget(earned), operationId: 'cash-attempt', amountMinor: 100n, currency: 'USD', use: 'payout' })))
      .rejects.toBeDefined()
    expect((await db.select().from(programBuyerUsage))[0]?.qualifyingOrders).toBe(1)
  })

  it('excludes a non-first purchase using actual prior paid source even when no prior referral row exists', async () => {
    await source(db, 'older-paid')
    await paid(db, 'older-paid')
    const { frozen } = await draft({ policy: policy('referral') })
    await paid(db)
    expect(await reconcile(frozen)).toMatchObject({ state: 'excluded', reason: 'NOT_FIRST_PURCHASE', creditId: null })
    expect(await db.select().from(referralsTable)).toHaveLength(0)
    expect(await db.select().from(ledgerEntries)).toHaveLength(0)
  })

  it('keeps the same per-buyer program limit across beneficiaries, policy versions, refunds and replay', async () => {
    const first = await draft({ policy: { ...policy(), maxOrdersPerBuyer: 1 } })
    await paid(db)
    await reconcile(first.frozen)
    await refunds(db, 'purchase-one', { 'line-a': '1001', 'line-b': '999' })
    expect((await reconcile(first.frozen)).state).toBe('reversed')
    const second = await draft({ checkoutId: 'purchase-two', ownerUserId: SECOND_BENEFICIARY, policy: { ...policy(), version: 'policy-v2', maxOrdersPerBuyer: 1 } })
    await paid(db, 'purchase-two')
    expect(await reconcile(second.frozen)).toMatchObject({ state: 'excluded', reason: 'ORDER_LIMIT', creditId: null })
    expect((await db.select().from(programBuyerUsage))[0]?.qualifyingOrders).toBe(1)
  })

  it('says so when the fraud settings are missing, holds when all checks are off, and credits the same slot afterwards', async () => {
    const { frozen } = await draft()
    await paid(db)
    await expect(reconcile(frozen, BUYER, { fraudConfig: null as never })).rejects.toMatchObject({ code: 'CONVERSION_INVALID_INPUT', field: 'fraudConfig' })
    expect(await reconcile(frozen, BUYER, { fraudConfig: allOff() })).toMatchObject({ state: 'held', reason: 'FRAUD_HOLD', creditId: null })
    expect((await reconcile(frozen)).creditedMinor).toBe(199n)
    expect((await db.select().from(programBuyerUsage))[0]?.qualifyingOrders).toBe(1)
  })

  it('asks the app for the partner and the buyer once, and for nothing that only a switched-off check needs', async () => {
    const { frozen } = await draft()
    await paid(db)
    const asked: string[][] = []
    const checks = { fraudHost: (tx: PostgresTransaction<ConversionFixtureSchema>) => ({ users: (ids: string[]) => { asked.push(ids); return fraudHost(tx).users(ids) } }) }
    await expect(reconcile(frozen, BUYER, checks)).rejects.toMatchObject({ code: 'CONVERSION_INVALID_INPUT', field: 'host.userIdsWithCard' })
    asked.length = 0
    const fraudConfig = { ...allOff(), 'identity-ring': { enabled: true }, 'phone-required-earn': { enabled: true } }
    expect((await reconcile(frozen, BUYER, { ...checks, fraudConfig })).creditedMinor).toBe(199n)
    expect(asked).toEqual([[BENEFICIARY, BUYER]])
  })

  it.each(['bought', 'signed up'])('sees a card that somebody else has who %s through a partner', async (how) => {
    if (how === 'bought') await draft({ checkoutId: 'purchase-two', buyerUserId: SECOND_BUYER, ownerUserId: SECOND_BENEFICIARY })
    else {
      const linkId = crypto.randomUUID()
      await db.execute(sql`INSERT INTO referral_links(id,owner_user_id,code) VALUES (${linkId}::uuid,${SECOND_BENEFICIARY}::uuid,'earlier-link')`)
      await db.execute(sql`INSERT INTO referrals(referrer_user_id,referee_user_id,link_id) VALUES (${SECOND_BENEFICIARY}::uuid,${SECOND_BUYER}::uuid,${linkId}::uuid)`)
    }
    for (const userId of [BUYER, SECOND_BUYER]) await db.execute(sql`INSERT INTO payment_methods(user_id,card_fingerprint) VALUES (${userId}::uuid,'card-ring')`)
    const { frozen } = await draft()
    await paid(db)
    const result = await reconcile(frozen, BUYER, { fraudConfig: { ...allOff(), 'payment-instrument': { enabled: true } } })
    expect(result.signalCodes).toEqual(['CARD_SEEN_IN_OTHER_REFERRAL'])
  })

  it('runs actual phone and device guards rather than an always-pass EARN adapter', async () => {
    const { frozen } = await draft()
    await paid(db)
    await db.execute(sql`UPDATE users SET phone_index = NULL WHERE id=${BUYER}::uuid`)
    expect(await reconcile(frozen)).toMatchObject({ state: 'held', reason: 'FRAUD_BLOCK', signalCodes: expect.arrayContaining(['MISSING_VERIFIED_PHONE']) })
    await db.execute(sql`UPDATE users SET phone_index=${`verified-${BUYER}`} WHERE id=${BUYER}::uuid`)
    await db.execute(sql`UPDATE program_test_visitor SET visitor_ref='same-observed-device' WHERE user_id IN (${BUYER}::uuid,${BENEFICIARY}::uuid)`)
    expect((await reconcile(frozen)).signalCodes).toContain('SHARED_DEVICE_FINGERPRINT')
    expect(await db.select().from(ledgerEntries)).toHaveLength(0)
    await db.execute(sql`UPDATE program_test_visitor SET visitor_ref='separate-observed-device' WHERE user_id=${BUYER}::uuid`)
    expect((await reconcile(frozen)).creditedMinor).toBe(199n)
  })

  it('tells only an administrator which signals held a reward', async () => {
    const { frozen } = await draft()
    await paid(db)
    const reward = (userId: string, ...capabilities: string[]) => getProgramConversion(db, { userId, capabilities }, frozen.id)
    const page = async (userId: string, ...capabilities: string[]) => (await listProgramConversions(db, { userId, capabilities }, { ownerUserId: BENEFICIARY, limit: 1 })).items[0]

    await db.execute(sql`UPDATE users SET phone_index = NULL WHERE id=${BUYER}::uuid`)
    const held = await reconcile(frozen)
    expect(held).toMatchObject({ state: 'held', reason: 'FRAUD_BLOCK' })
    for (const view of [await reward(ADMIN, 'affiliate.manage'), await page(ADMIN, 'affiliate.manage')]) expect(view).toEqual(held)
    const shown = { ...held, reason: 'FRAUD_HOLD' as const, signalCodes: [] }
    for (const view of [await reward(BENEFICIARY), await page(BENEFICIARY)]) expect(view).toEqual(shown)
    const buyerView = await reward(BUYER, 'orders.manage')
    expect(buyerView).toEqual(buyerSees(shown))
    for (const key of PARTNER_ONLY) expect(buyerView).not.toHaveProperty(key)

    await db.execute(sql`UPDATE users SET phone_index=${`verified-${BUYER}`} WHERE id=${BUYER}::uuid`)
    const credited = await reconcile(frozen)
    expect(await reward(BENEFICIARY)).toEqual({ ...credited, signalCodes: [] })
    expect(await reward(BUYER)).toEqual(buyerSees({ ...credited, signalCodes: [] }))
  })

  it('blocks a genuine same-phone referral and excludes self-vendor lines without reducing seller payouts', async () => {
    const { frozen } = await draft()
    await paid(db)
    await db.execute(sql`UPDATE users SET phone_index='same-verified-phone' WHERE id IN (${BUYER}::uuid,${BENEFICIARY}::uuid)`)
    expect(await reconcile(frozen)).toMatchObject({ state: 'excluded', reason: 'SELF_REFERRAL', creditId: null })
    const receipt = await attribution('affiliate', SELLER)
    await source(db, 'self-vendor')
    const result = await db.transaction(tx => freezeProgramConversion(tx, { source: purchaseReader, commission }, {
      checkoutId: 'self-vendor', buyerUserId: BUYER, receiptId: receipt.receiptId, visitorRef: visitor, policy: policy(),
    }))
    expect(result).toMatchObject({ state: 'excluded', reason: 'NO_ELIGIBLE_REWARD', nominalMinor: 0n })
    expect(await db.select().from(ledgerEntries)).toHaveLength(0)
  })

  it('subtracts refunds observed before the first earning and never claws back above the smaller actual credit', async () => {
    const { frozen } = await draft()
    await paid(db)
    await refunds(db, 'purchase-one', { 'line-a': '501' })
    const earned = await reconcile(frozen)
    expect(earned).toMatchObject({ nominalMinor: 199n, creditedMinor: 149n, reversedMinor: 0n })
    expect((await getAccountBalance(db, accountTarget(earned))).maturedMinor).toBe(149n)
    await refunds(db, 'purchase-one', { 'line-a': '1001', 'line-b': '999' })
    const reversed = await reconcile(frozen)
    expect(reversed).toMatchObject({ state: 'reversed', creditedMinor: 149n, reversedMinor: 149n })
    expect((await getAccountBalance(db, accountTarget(earned))).maturedMinor).toBe(0n)
    expect(await db.select().from(ledgerEntries)).toHaveLength(2)
    expect(await reconcile(frozen)).toEqual(reversed)
  })

  it('reverses future-held earnings from the existing pending account bucket before maturity', async () => {
    const { frozen } = await draft({ policy: { ...policy(), holdSeconds: 3600 } })
    await paid(db)
    const earned = await reconcile(frozen)
    expect((await getAccountBalance(db, accountTarget(earned))).pendingMinor).toBe(199n)
    await refunds(db, 'purchase-one', { 'line-a': '1001' })
    expect((await reconcile(frozen)).reversedMinor).toBe(100n)
    const balance = await getAccountBalance(db, accountTarget(earned))
    expect(balance.pendingMinor).toBe(99n)
    expect(balance.maturedMinor).toBe(0n)
    expect(balance.carriedDebtMinor).toBe(0n)
  })

  it('computes cumulative partial refunds from original line rewards instead of rounding each delta', async () => {
    const { frozen } = await draft()
    await paid(db)
    const earned = await reconcile(frozen)
    await refunds(db, 'purchase-one', { 'line-a': '10' })
    expect((await reconcile(frozen)).reversedMinor).toBe(0n)
    await refunds(db, 'purchase-one', { 'line-a': '20' })
    expect((await reconcile(frozen)).reversedMinor).toBe(1n)
    await refunds(db, 'purchase-one', { 'line-a': '501' })
    expect((await reconcile(frozen)).reversedMinor).toBe(50n)
    expect((await getAccountBalance(db, accountTarget(earned))).maturedMinor).toBe(149n)
    // The bank sent a refund back, and it is paid again.
    await refunds(db, 'purchase-one', { 'line-a': '20' })
    expect((await reconcile(frozen)).reversedMinor).toBe(50n)
    await refunds(db, 'purchase-one', { 'line-a': '501' })
    expect((await reconcile(frozen)).reversedMinor).toBe(50n)
    expect((await getAccountBalance(db, accountTarget(earned))).maturedMinor).toBe(149n)
  })

  it('repays spent credit as existing account debt even after membership and account suspension', async () => {
    const { frozen } = await draft()
    await paid(db)
    const earned = await reconcile(frozen)
    const owned = accountTarget(earned)
    await db.transaction(tx => matureAccountCredits(tx, owned, 100))
    const reservation = await db.transaction(tx => reserveAccountFunds(tx, { ...owned, operationId: 'spend', amountMinor: 199n, currency: 'USD', use: 'purchase' }))
    await db.transaction(tx => consumeAccountReservation(tx, owned, reservation.id))
    await db.transaction(tx => setAccountStatus(tx, owned, 'frozen'))
    await db.transaction(tx => setAffiliateEnrollmentStatus(tx, { userId: ADMIN, capabilities: ['orders.manage', 'vendors.manage', 'affiliate.manage'] }, { ownerUserId: BENEFICIARY, status: 'suspended', reason: 'manual-review' }))
    await refunds(db, 'purchase-one', { 'line-a': '1001', 'line-b': '999' })
    expect((await reconcile(frozen)).reversedMinor).toBe(199n)
    const balance = await getAccountBalance(db, owned)
    expect(balance.carriedDebtMinor).toBe(199n)
    expect(balance.lifetimeEarnedMinor).toBe(199n)
    expect(balance.withdrawableMinor).toBe(0n)
  })

  it('does not create a zero earning for a fully refunded paid purchase', async () => {
    const { frozen } = await draft()
    await paid(db)
    await refunds(db, 'purchase-one', { 'line-a': '1001', 'line-b': '999' })
    expect(await reconcile(frozen)).toMatchObject({ state: 'reversed', reason: 'FULL_REFUND', creditedMinor: 0n, accountId: null, creditId: null })
    expect(await db.select().from(ledgerEntries)).toHaveLength(0)
  })

  it('refuses changed immutable purchase evidence and payment references without duplicate credit', async () => {
    const { frozen } = await draft()
    await paid(db)
    await reconcile(frozen)
    await db.update(conversionSource).set({ paymentRef: 'different-payment' }).where(eq(conversionSource.id, frozen.checkoutId))
    await expect(reconcile(frozen)).rejects.toMatchObject({ code: 'CONVERSION_CONFLICT' })
    await db.update(conversionSource).set({ paymentRef: 'verified-payment-purchase-one', rewardBudgetMinor: 700n }).where(eq(conversionSource.id, frozen.checkoutId))
    await expect(reconcile(frozen)).rejects.toMatchObject({ code: 'CONVERSION_CONFLICT' })
    expect(await db.select().from(ledgerEntries)).toHaveLength(1)
  })

  it('excludes truly late payments using the frozen earning window, not later worker time', async () => {
    const config = { ...policy(), earningWindowSeconds: 1 }
    const { frozen } = await draft({ policy: config })
    await paid(db, 'purchase-one', new Date(Date.now() + 2000))
    expect(await reconcile(frozen)).toMatchObject({ state: 'excluded', reason: 'EARNING_WINDOW_EXPIRED', creditId: null })
  })

  it('preserves timely payment eligibility when the worker runs after the earning deadline', async () => {
    const { frozen } = await draft({ policy: { ...policy(), earningWindowSeconds: 2 } })
    await paid(db)
    await new Promise(resolve => setTimeout(resolve, 2100))
    expect((await reconcile(frozen)).creditedMinor).toBe(199n)
  })

  it('rolls back conversion, qualification and original journal effects if account metadata persistence fails', async () => {
    const { frozen } = await draft()
    await paid(db)
    await db.execute(sql`CREATE FUNCTION conversion_fail_credit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'private credit persistence detail'; END $$`)
    await db.execute(sql`CREATE TRIGGER conversion_fail_credit BEFORE INSERT ON ledger_account_credit FOR EACH ROW EXECUTE FUNCTION conversion_fail_credit()`)
    try {
      await expect(reconcile(frozen)).rejects.toMatchObject({ code: 'CONVERSION_INTEGRITY', message: 'CONVERSION_INTEGRITY' })
      expect(await db.select().from(ledgerEntries)).toHaveLength(0)
      expect(await db.select().from(programBuyerUsage)).toHaveLength(0)
      expect(await getProgramConversion(db, { userId: BUYER, capabilities: [] }, frozen.id)).toEqual(buyerSees(frozen))
    } finally {
      await db.execute(sql`DROP TRIGGER conversion_fail_credit ON ledger_account_credit`)
      await db.execute(sql`DROP FUNCTION conversion_fail_credit()`)
    }
    expect((await reconcile(frozen)).creditedMinor).toBe(199n)
    expect(await db.select().from(ledgerEntries)).toHaveLength(1)
    expect((await db.select().from(programBuyerUsage))[0]?.qualifyingOrders).toBe(1)
  })

  it('enforces buyer/beneficiary/admin visibility with bounded stable cursor pagination', async () => {
    const a = await draft()
    const b = await draft({ checkoutId: 'purchase-two' })
    expect(await getProgramConversion(db, { userId: BUYER, capabilities: [] }, a.frozen.id)).toEqual(buyerSees(a.frozen))
    expect(await getProgramConversion(db, { userId: SECOND_BUYER, capabilities: [] }, a.frozen.id)).toBeNull()
    expect(await getProgramConversion(db, { userId: BENEFICIARY, capabilities: [] }, a.frozen.id)).toEqual(a.frozen)
    await expect(listProgramConversions(db, { userId: SECOND_BENEFICIARY, capabilities: [] }, { ownerUserId: BENEFICIARY, limit: 1 }))
      .rejects.toMatchObject({ code: 'CONVERSION_NOT_FOUND' })
    const page = await listProgramConversions(db, { userId: BENEFICIARY, capabilities: [] }, { ownerUserId: BENEFICIARY, limit: 1 })
    const next = await listProgramConversions(db, { userId: BENEFICIARY, capabilities: [] }, { ownerUserId: BENEFICIARY, limit: 1, cursor: page.nextCursor! })
    expect(new Set([...page.items, ...next.items].map(item => item.id))).toEqual(new Set([a.frozen.id, b.frozen.id]))
    expect(next.nextCursor).toBeNull()
    const work = await listProgramConversionsForReconciliation(db, { limit: 1 })
    expect(work.items).toHaveLength(1)
    expect(work.nextCursor).not.toBeNull()
    expect(Object.keys(work.items[0]!).sort()).toEqual(['buyerUserId', 'checkoutId', 'conversionId'])
    await expect(reconcile(a.frozen, SECOND_BUYER)).rejects.toMatchObject({ code: 'CONVERSION_NOT_FOUND' })
  })

  it('preserves the exact conversion, original journal and quota through migration replay', async () => {
    const { frozen } = await draft()
    await paid(db)
    const earned = await reconcile(frozen)
    await pushProgramConversionsSchema(db)
    await pushProgramConversionsSchema(db)
    expect(await getProgramConversion(db, { userId: ADMIN, capabilities: ['orders.manage', 'vendors.manage', 'affiliate.manage'] }, earned.id)).toEqual(earned)
    expect(await db.select().from(ledgerEntries)).toHaveLength(1)
    expect((await db.select().from(programBuyerUsage))[0]?.qualifyingOrders).toBe(1)
  })

  it('rejects an invalid or over-budget commission resolver without durable conversion state', async () => {
    const receipt = await attribution()
    await source(db)
    const input = { checkoutId: 'purchase-one', buyerUserId: BUYER, receiptId: receipt.receiptId, visitorRef: visitor, policy: policy() }
    for (const amount of [-1n, 10000n]) {
      await expect(db.transaction(tx => freezeProgramConversion(tx, { source: purchaseReader, commission: { resolve: () => amount } }, input)))
        .rejects.toMatchObject({ code: 'CONVERSION_POLICY_INVALID' })
    }
    expect(await db.select().from(programConversion)).toHaveLength(0)
    expect(await db.select().from(ledgerEntries)).toHaveLength(0)
  })

  it('copies input policy before awaiting the authoritative source', async () => {
    const receipt = await attribution()
    await source(db)
    const config = policy()
    const result = await db.transaction(async tx => {
      const work = freezeProgramConversion(tx, { source: purchaseReader, commission }, { checkoutId: 'purchase-one', buyerUserId: BUYER, receiptId: receipt.receiptId, visitorRef: visitor, policy: config })
      config.currency = 'EUR'
      config.accountKind = 'credit'
      return work
    })
    expect(result.currency).toBe('USD')
    await paid(db)
    expect((await getAccountBalance(db, accountTarget(await reconcile(result)))).account.kind).toBe('cash')
  })

  it('requires a genuine transaction and provides collision-safe canonical operation keys and structural errors', async () => {
    await expect(freezeProgramConversion(db as unknown as PostgresTransaction<ConversionFixtureSchema>, { source: purchaseReader, commission }, {
      checkoutId: 'purchase-one', buyerUserId: BUYER, receiptId: null, visitorRef: visitor, policy: policy(),
    })).rejects.toSatisfy(isTransactionCapabilityError)
    const id = crypto.randomUUID()
    const credit = buildProgramConversionOperationKey(id, 'credit')
    expect(buildProgramConversionOperationKey(id, 'credit')).toBe(credit)
    expect(buildProgramConversionOperationKey(id, 'authorization')).not.toBe(credit)
    expect(buildProgramConversionOperationKey(id, 'reversal', 1n)).not.toBe(buildProgramConversionOperationKey(id, 'reversal', 2n))
    expect(() => buildProgramConversionOperationKey(id, 'reversal', 0n)).toThrow(ProgramConversionError)
    const error = new ProgramConversionError('CONVERSION_INVALID_INPUT', 'policy')
    expect(isProgramConversionError(error)).toBe(true)
    expect(isProgramConversionError({ name: error.name, code: error.code, httpStatus: error.httpStatus, message: error.message })).toBe(true)
    expect(isProgramConversionError({ name: error.name, code: 'WRONG', httpStatus: 422, message: '' })).toBe(false)
    expect(isProgramConversionError(null)).toBe(false)
  })
})
