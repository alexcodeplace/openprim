import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { isTransactionCapabilityError, type PostgresTransaction } from '@openprim/db'
import { getPromotion, promo, promoRecipient, replacePromotion, setPromotionActive } from '@openprim/commerce-promotions'
import { system } from '@openprim/util/actor'
import { bindReferralOnSignup } from '@openprim/affiliate'
import { referralsTable, fraudEventsTable } from '@openprim/affiliate/schema'
import { programClick } from './programs/schema.js'
import { _resetVelocityMap } from '@openprim/affiliate/security'
import { resetAdaptersForTest, resetFraudAdapterRegistrationForTest, type FraudHostStore } from '@openprim/affiliate/fraud'
import { ADMIN, BENEFICIARY, SECOND_BENEFICIARY } from './test/conversion-fixture.js'
import { usersTable } from '../../affiliate/src/test/host-store-fixture.js'
import { issueReferralWelcome, getReferralWelcome, reviewReferralWelcome, pushWelcomeSchema,
  welcomeGrant, welcomeReview, ReferralWelcomeError, isReferralWelcomeError,
  type ReferralWelcome, type ReferralWelcomePolicy, type WelcomeDependencies } from './welcome.js'
import { makeWelcomeFixture, resetWelcomeFixture, signupReader, signupFraudHost, welcomePolicy,
  newSignup, registration, touch, signupProof, type WelcomeFixtureDb, type WelcomeFixtureSchema } from './test/welcome-fixture.js'

let db: WelcomeFixtureDb
let unavailable = false
const deps: WelcomeDependencies<WelcomeFixtureSchema> = { source: signupReader, fraudHost: tx => signupFraudHost(tx, unavailable), fraudConfig: {} }
const admin = { userId: ADMIN, capabilities: ['orders.manage', 'vendors.manage', 'affiliate.manage'] }
const issue = (userId: string, policy: ReferralWelcomePolicy = welcomePolicy()) => db.transaction(tx => issueReferralWelcome(tx, deps, { userId, capabilities: [] }, { userId, policy }))
const view = (row: ReferralWelcome) => getReferralWelcome(db, { userId: row.userId, capabilities: [] }, { userId: row.userId, programKey: row.programKey })
const review = (grantId: string, operationId: string, action: 'retry' | 'reject' = 'retry', reason = 'Verified source evidence') =>
  db.transaction(tx => reviewReferralWelcome(tx, deps, admin, { grantId, operationId, action, reason }))

beforeAll(async () => { db = await makeWelcomeFixture() })
beforeEach(async () => {
  await resetWelcomeFixture(db)
  unavailable = false
  _resetVelocityMap()
  resetAdaptersForTest()
  resetFraudAdapterRegistrationForTest()
})
afterAll(async () => { await db?.$client.close() })

describe('welcome grant composition', () => {
  it('binds an actual signup and issues one sealed first-purchase incentive to the exact customer', async () => {
    const source = await newSignup(db)
    const grant = await issue(source.userId)
    expect(grant).toMatchObject({ userId: source.userId, programKey: 'friends', beneficiaryUserId: BENEFICIARY,
      bindingState: 'accepted', incentiveState: 'issued', amountMinor: 400n, currency: 'USD', reason: null })
    expect(grant.expiresAt.getTime()).toBe(source.createdAt.getTime() + 86400000)
    expect(grant.promotionCode).toMatch(/^WELCOME_[0-9A-F]{36}$/)
    expect(grant.promotionSealedAt).toBeInstanceOf(Date)
    const promotion = await getPromotion(db, { vendorId: null, promoId: grant.promotionId! })
    expect(promotion).toMatchObject({ recipientUserIds: [source.userId], uses: 0, sealedAt: grant.promotionSealedAt,
      promotion: { kind: 'fixed', valueAmount: 400n, currency: 'USD', funder: 'platform', vendorId: null,
        maxUses: 1, perUserCap: 1, eligibility: { allowlistOnly: true, firstPurchaseOnly: true } } })
    const [binding] = await db.select().from(referralsTable).where(eq(referralsTable.id, grant.referralId!))
    expect(binding).toMatchObject({ referrerUserId: BENEFICIARY, refereeUserId: source.userId,
      linkId: source.link.id, refereePromoCodeId: grant.promotionId, quarantinedAt: null, ipHashReferee: '0123456789abcdef' })
    expect(await view(grant)).toEqual(grant)
    const serialized = JSON.stringify(grant, (_key, value: unknown) => typeof value === 'bigint' ? value.toString() : value)
    expect(serialized).not.toContain(source.visitorRef)
    expect(serialized).not.toContain('@example.com')
  })

  it('replays the exact grant without replacing the code, reactivating or extending its sealed policy', async () => {
    const source = await newSignup(db)
    const first = await issue(source.userId)
    await db.transaction(tx => setPromotionActive(tx, { vendorId: null, promoId: first.promotionId! }, false))
    expect(await issue(source.userId)).toEqual(first)
    expect(await db.select().from(welcomeGrant)).toHaveLength(1)
    expect(await db.select().from(promo)).toHaveLength(1)
    expect((await getPromotion(db, { vendorId: null, promoId: first.promotionId! }))?.promotion.active).toBe(false)
    await expect(db.transaction(tx => replacePromotion(tx, { vendorId: null, promoId: first.promotionId! }, {
      definition: { code: first.promotionCode!, kind: 'fixed', valueAmount: 800n, currency: 'USD', active: true,
        scope: { kind: 'all' }, eligibility: { allowlistOnly: true, firstPurchaseOnly: true }, maxUses: 1, perUserCap: 1 },
      recipientUserIds: [source.userId],
    }))).rejects.toMatchObject({ code: 'PROMOTION_POLICY_LOCKED' })
  })

  it('refuses changed policy, program or original signup evidence on an existing grant', async () => {
    const source = await newSignup(db)
    const original = await issue(source.userId)
    await expect(issue(source.userId, { ...welcomePolicy(), amountMinor: 401n })).rejects.toMatchObject({ code: 'WELCOME_CONFLICT' })
    const other = welcomePolicy(); other.programKey = 'other'; other.reward.programKey = 'other'
    await expect(issue(source.userId, other)).rejects.toMatchObject({ code: 'WELCOME_CONFLICT' })
    await db.update(signupProof).set({ eventId: 'different-event' }).where(eq(signupProof.userId, source.userId))
    await expect(issue(source.userId)).rejects.toMatchObject({ code: 'WELCOME_CONFLICT' })
    expect(await view(original)).toEqual(original)
    expect(await db.select().from(promo)).toHaveLength(1)
  })

  it('persists no-attribution outcomes so a later cookie cannot attach a new referral', async () => {
    const source = await registration(db, { receiptId: null, visitorRef: null })
    const grant = await issue(source.userId)
    expect(grant).toMatchObject({ bindingState: 'excluded', incentiveState: 'none', reason: 'NO_ATTRIBUTION', referralId: null, promotionId: null })
    const receipt = await touch(db)
    await db.update(signupProof).set({ receiptId: receipt.receiptId, visitorRef: receipt.visitorRef }).where(eq(signupProof.userId, source.userId))
    await expect(issue(source.userId)).rejects.toMatchObject({ code: 'WELCOME_CONFLICT' })
    expect(await db.select().from(referralsTable)).toHaveLength(0)
    expect(await db.select().from(promo)).toHaveLength(0)
  })

  it('refuses a post-registration click and a source older than its configured signup window', async () => {
    const first = await registration(db, { receiptId: null, visitorRef: null })
    await new Promise(resolve => setTimeout(resolve, 5))
    const late = await touch(db)
    await db.update(signupProof).set({ receiptId: late.receiptId, visitorRef: late.visitorRef }).where(eq(signupProof.userId, first.userId))
    expect(await issue(first.userId)).toMatchObject({ bindingState: 'excluded', incentiveState: 'none', reason: 'LATE_ATTRIBUTION' })
    const old = await newSignup(db)
    await db.update(usersTable).set({ createdAt: new Date(Date.now() - 7200000) }).where(eq(usersTable.id, old.userId))
    expect(await issue(old.userId)).toMatchObject({ bindingState: 'excluded', reason: 'SIGNUP_WINDOW_EXPIRED' })
    expect(await db.select().from(promo)).toHaveLength(0)
    expect(await db.select().from(referralsTable)).toHaveLength(0)
  })

  it('rejects missing, future-dated or incomplete authoritative signup evidence', async () => {
    await expect(issue(crypto.randomUUID())).rejects.toMatchObject({ code: 'WELCOME_NOT_FOUND' })
    const source = await newSignup(db)
    await db.update(signupProof).set({ visitorRef: null }).where(eq(signupProof.userId, source.userId))
    await expect(issue(source.userId)).rejects.toMatchObject({ code: 'WELCOME_INTEGRITY' })
    await db.update(signupProof).set({ visitorRef: source.visitorRef }).where(eq(signupProof.userId, source.userId))
    await db.update(usersTable).set({ createdAt: new Date(Date.now() + 60000) }).where(eq(usersTable.id, source.userId))
    await expect(issue(source.userId)).rejects.toMatchObject({ code: 'WELCOME_INTEGRITY' })
    expect(await db.select().from(welcomeGrant)).toHaveLength(0)
  })

  it('does not resolve another visitor or a different program from the recorded signup receipt', async () => {
    const source = await newSignup(db)
    await db.update(signupProof).set({ visitorRef: 'wrong_visitor_reference_entropy_123' }).where(eq(signupProof.userId, source.userId))
    expect(await issue(source.userId)).toMatchObject({ bindingState: 'excluded', reason: 'NO_ATTRIBUTION' })
    const other = await newSignup(db, BENEFICIARY, 'different')
    expect(await issue(other.userId)).toMatchObject({ bindingState: 'excluded', reason: 'NO_ATTRIBUTION' })
    expect(await db.select().from(promo)).toHaveLength(0)
  })

  it('uses the actual same-phone self-referral guard before issuing value', async () => {
    const source = await newSignup(db)
    await db.update(usersTable).set({ phoneIndex: `verified-${BENEFICIARY}` }).where(eq(usersTable.id, source.userId))
    expect(await issue(source.userId)).toMatchObject({ bindingState: 'excluded', incentiveState: 'none', reason: 'SELF_REFERRAL' })
    expect(await db.select().from(referralsTable)).toHaveLength(0)
    expect(await db.select().from(promo)).toHaveLength(0)
  })

  it('does not adopt a mismatched or already-quarantined existing referral', async () => {
    const source = await newSignup(db)
    const other = await touch(db, SECOND_BENEFICIARY)
    await db.insert(referralsTable).values({ referrerUserId: SECOND_BENEFICIARY, refereeUserId: source.userId,
      linkId: other.link.id, kind: 'referral', status: 'pending', clickedAt: new Date() })
    expect(await issue(source.userId)).toMatchObject({ bindingState: 'excluded', incentiveState: 'none', reason: 'REFERRAL_CONFLICT' })
    const quarantined = await newSignup(db)
    const [click] = await db.select().from(programClick).where(eq(programClick.id, quarantined.receiptId))
    await db.insert(referralsTable).values({ referrerUserId: BENEFICIARY, refereeUserId: quarantined.userId,
      linkId: quarantined.link.id, kind: 'referral', status: 'pending', clickedAt: click!.createdAt, quarantinedAt: new Date() })
    expect(await issue(quarantined.userId)).toMatchObject({ bindingState: 'excluded', reason: 'REFERRAL_CONFLICT' })
    expect(await db.select().from(promo)).toHaveLength(0)
  })

  it('rescreens a matching prior binding instead of trusting its old non-quarantined result', async () => {
    const source = await newSignup(db)
    const [click] = await db.select().from(programClick).where(eq(programClick.id, source.receiptId))
    const binding = await db.transaction(tx => bindReferralOnSignup(tx, { refereeUserId: source.userId,
      refereeEmail: `${source.userId}@example.com`, linkId: source.link.id, clickedAt: click!.createdAt,
      host: signupFraudHost(tx), fraudConfig: {}, requireScreening: true }))
    expect(binding?.quarantinedAt).toBeNull()
    unavailable = true
    const logger = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      expect(await issue(source.userId)).toMatchObject({ bindingState: 'held', incentiveState: 'pending', reason: 'FRAUD_HOLD', referralId: null, promotionId: null })
      expect(await getReferralWelcome(db, admin, { userId: source.userId, programKey: 'friends' })).toMatchObject({ bindingState: 'held', referralId: binding!.id })
      expect((await db.select().from(referralsTable).where(eq(referralsTable.id, binding!.id)))[0]?.quarantinedAt).toBeInstanceOf(Date)
      expect(await db.select().from(promo)).toHaveLength(0)
    } finally { logger.mockRestore() }
  })

  it('adopts a matching healthy prior binding without creating a second referral or changing its identity', async () => {
    const source = await newSignup(db)
    const [click] = await db.select().from(programClick).where(eq(programClick.id, source.receiptId))
    const original = await db.transaction(tx => bindReferralOnSignup(tx, { refereeUserId: source.userId,
      refereeEmail: `${source.userId}@example.com`, linkId: source.link.id, clickedAt: click!.createdAt,
      host: signupFraudHost(tx), fraudConfig: {}, requireScreening: true }))
    const grant = await issue(source.userId)
    expect(grant).toMatchObject({ referralId: original!.id, bindingState: 'accepted', incentiveState: 'issued' })
    expect(await db.select().from(referralsTable)).toHaveLength(1)
    expect((await db.select().from(referralsTable))[0]?.ipHashReferee).toBe('0123456789abcdef')
  })

  it('takes a host store that is an object of a class', async () => {
    const source = await newSignup(db)
    const grant = await db.transaction(tx => {
      const store = signupFraudHost(tx) as Required<FraudHostStore>
      class Host {
        #store = store
        users(ids: string[]) { return this.#store.users(ids) }
        userIdsWithEmail(email: string) { return this.#store.userIdsWithEmail(email) }
        signupsByDomain(domain: string, hours: number) { return this.#store.signupsByDomain(domain, hours) }
      }
      return issueReferralWelcome(tx, { source: signupReader, fraudHost: () => new Host(), fraudConfig: {} }, { userId: source.userId, capabilities: [] }, { userId: source.userId, policy: welcomePolicy() })
    })
    expect(grant.bindingState).toBe('accepted')
    expect(grant.incentiveState).toBe('issued')
  })

  it('rejects malformed configured screening before storing a grant or coupon', async () => {
    const source = await newSignup(db)
    const fraudConfig = { 'email-canonical': { enabled: 'yes' as unknown as boolean } }
    await expect(db.transaction(tx => issueReferralWelcome(tx, { ...deps, fraudConfig }, { userId: source.userId, capabilities: [] }, { userId: source.userId, policy: welcomePolicy() })))
      .rejects.toMatchObject({ code: 'WELCOME_INVALID_INPUT', field: 'fraudConfig' })
    expect(await db.select().from(welcomeGrant)).toHaveLength(0)
    expect(await db.select().from(referralsTable)).toHaveLength(0)
    expect(await db.select().from(promo)).toHaveLength(0)
  })

  it('never overwrites conflicting IP evidence on a pre-existing matching referral', async () => {
    const source = await newSignup(db)
    const [click] = await db.select().from(programClick).where(eq(programClick.id, source.receiptId))
    const [binding] = await db.insert(referralsTable).values({ referrerUserId: BENEFICIARY, refereeUserId: source.userId,
      linkId: source.link.id, kind: 'referral', status: 'pending', clickedAt: click!.createdAt, ipHashReferee: 'fedcba9876543210' }).returning()
    expect(await issue(source.userId)).toMatchObject({ bindingState: 'excluded', reason: 'REFERRAL_CONFLICT' })
    expect((await db.select().from(referralsTable).where(eq(referralsTable.id, binding!.id)))[0]?.ipHashReferee).toBe('fedcba9876543210')
    expect(await db.select().from(promo)).toHaveLength(0)
  })

  it('keeps real canonical-email blocks effective without creating a gift or fabricated referral', async () => {
    const source = await newSignup(db)
    await db.update(usersTable).set({ emailCanonicalIndex: `${source.userId}@example.com` }).where(eq(usersTable.id, BENEFICIARY))
    const shown = await issue(source.userId)
    // The customer reads the same as for a grant that is held. An administrator sees what the check said.
    expect(shown).toMatchObject({ bindingState: 'held', incentiveState: 'pending', reason: 'FRAUD_HOLD', referralId: null, promotionId: null })
    expect([await issue(source.userId), await view(shown)]).toEqual([shown, shown])
    expect(await getReferralWelcome(db, admin, { userId: source.userId, programKey: 'friends' })).toMatchObject({ bindingState: 'excluded', incentiveState: 'none', reason: 'FRAUD_BLOCK' })
    expect(await db.select().from(referralsTable)).toHaveLength(0)
    expect((await db.select().from(fraudEventsTable)).some(event => event.codes.includes('CANONICAL_EMAIL_EXISTS'))).toBe(true)
  })

  it('requires actual administrator authority and current passing screening to release a held grant', async () => {
    const source = await newSignup(db)
    unavailable = true
    const logger = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const held = await issue(source.userId)
      expect(held).toMatchObject({ bindingState: 'held', incentiveState: 'pending', promotionId: null })
      await expect(db.transaction(tx => reviewReferralWelcome(tx, deps, { userId: source.userId, capabilities: [] }, {
        grantId: held.id, operationId: 'not-admin', action: 'retry', reason: 'Please accept' }))).rejects.toMatchObject({ code: 'WELCOME_NOT_FOUND' })
      const stillHeld = await review(held.id, 'source-still-down')
      expect(stillHeld.bindingState).toBe('held')
      expect(await db.select().from(promo)).toHaveLength(0)
      unavailable = false
      const granted = await review(held.id, 'source-restored')
      expect(granted).toMatchObject({ bindingState: 'accepted', incentiveState: 'issued', referralId: stillHeld.referralId })
      expect(granted.promotionSealedAt).toBeInstanceOf(Date)
      expect((await db.select().from(referralsTable).where(eq(referralsTable.refereeUserId, source.userId)))[0]?.quarantinedAt).toBeNull()
      expect(await review(held.id, 'source-still-down')).toEqual(stillHeld)
      expect(await review(held.id, 'source-restored')).toEqual(granted)
      await expect(review(held.id, 'source-restored', 'reject')).rejects.toMatchObject({ code: 'WELCOME_CONFLICT' })
      await expect(review(held.id, 'different-review')).rejects.toMatchObject({ code: 'WELCOME_REVIEW_REQUIRED' })
      expect(await db.select().from(welcomeReview)).toHaveLength(2)
      expect(await db.select().from(promo)).toHaveLength(1)
    } finally { logger.mockRestore() }
  })

  it('does not let an administrator retry waive a current canonical-identity or self-referral block', async () => {
    const source = await newSignup(db)
    unavailable = true
    const logger = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const held = await issue(source.userId)
      unavailable = false
      await db.update(usersTable).set({ emailCanonicalIndex: `${source.userId}@example.com` }).where(eq(usersTable.id, BENEFICIARY))
      expect(await review(held.id, 'current-canonical-block')).toMatchObject({ bindingState: 'held', reason: 'FRAUD_BLOCK', promotionId: null })
      await db.update(usersTable).set({ emailCanonicalIndex: `canonical-${BENEFICIARY}` }).where(eq(usersTable.id, BENEFICIARY))
      await db.update(usersTable).set({ phoneIndex: `verified-${BENEFICIARY}` }).where(eq(usersTable.id, source.userId))
      expect(await review(held.id, 'current-self-referral')).toMatchObject({ bindingState: 'held', reason: 'SELF_REFERRAL', promotionId: null })
      expect(await db.select().from(promo)).toHaveLength(0)
      expect((await db.select().from(referralsTable).where(eq(referralsTable.refereeUserId, source.userId)))[0]?.quarantinedAt).toBeInstanceOf(Date)
    } finally { logger.mockRestore() }
  })

  it('rejects a held grant terminally without allowing replay or another action to mint a gift', async () => {
    const source = await newSignup(db)
    unavailable = true
    const logger = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const held = await issue(source.userId)
      const rejected = await review(held.id, 'reject-review', 'reject', 'Invalid signup evidence')
      expect(rejected).toMatchObject({ bindingState: 'rejected', incentiveState: 'none', reason: 'REVIEW_REJECTED', promotionId: null })
      expect((await db.select().from(referralsTable).where(eq(referralsTable.refereeUserId, source.userId)))[0]?.status).toBe('rejected')
      unavailable = false
      expect(await issue(source.userId)).toEqual(rejected)
      expect(await review(held.id, 'reject-review', 'reject', 'Invalid signup evidence')).toEqual(rejected)
      await expect(review(held.id, 'new-retry')).rejects.toMatchObject({ code: 'WELCOME_REVIEW_REQUIRED' })
      expect(await db.select().from(promo)).toHaveLength(0)
    } finally { logger.mockRestore() }
  })

  it('accepts a cleared referral after gift expiry without extending or issuing the expired incentive', async () => {
    const source = await newSignup(db)
    unavailable = true
    const config = { ...welcomePolicy(), validForSeconds: 1 }
    const logger = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const held = await issue(source.userId, config)
      await new Promise(resolve => setTimeout(resolve, 1100))
      unavailable = false
      const accepted = await review(held.id, 'cleared-after-expiry')
      expect(accepted).toMatchObject({ bindingState: 'accepted', incentiveState: 'expired', reason: 'INCENTIVE_EXPIRED', referralId: expect.any(String), promotionId: null, promotionCode: null })
      expect(accepted.expiresAt).toEqual(held.expiresAt)
      expect((await db.select().from(referralsTable).where(eq(referralsTable.refereeUserId, source.userId)))[0]?.quarantinedAt).toBeNull()
      expect(await db.select().from(promo)).toHaveLength(0)
    } finally { logger.mockRestore() }
  })

  it('keeps an eligible referral when processing first occurs after the original gift expiry', async () => {
    const source = await newSignup(db)
    await new Promise(resolve => setTimeout(resolve, 1100))
    const grant = await issue(source.userId, { ...welcomePolicy(), validForSeconds: 1 })
    expect(grant).toMatchObject({ bindingState: 'accepted', incentiveState: 'expired', reason: 'INCENTIVE_EXPIRED', promotionId: null })
    expect(grant.referralId).toBeTruthy()
    expect(grant.expiresAt.getTime()).toBe(source.createdAt.getTime() + 1000)
    expect(await db.select().from(promo)).toHaveLength(0)
  })

  it('requires own-subject or explicit administrator issuance before reading signup data', async () => {
    const source = await newSignup(db)
    const readSignup = vi.fn(signupReader.readSignup)
    await expect(db.transaction(tx => issueReferralWelcome(tx, { ...deps, source: { readSignup } },
      { userId: BENEFICIARY, capabilities: [] }, { userId: source.userId, policy: welcomePolicy() })))
      .rejects.toMatchObject({ code: 'WELCOME_NOT_FOUND' })
    expect(readSignup).not.toHaveBeenCalled()
    expect(await db.select().from(welcomeGrant)).toHaveLength(0)
    expect(await db.select().from(referralsTable)).toHaveLength(0)
    expect(await db.select().from(promo)).toHaveLength(0)
    const granted = await db.transaction(tx => issueReferralWelcome(tx, deps, admin, { userId: source.userId, policy: welcomePolicy() }))
    expect(granted.userId).toBe(source.userId)
    expect(granted.incentiveState).toBe('issued')
    await expect(db.transaction(tx => issueReferralWelcome(tx, deps,
      { userId: BENEFICIARY, capabilities: 'affiliate.manage' as unknown as string[] }, { userId: source.userId, policy: welcomePolicy() })))
      .rejects.toMatchObject({ code: 'WELCOME_NOT_FOUND' })
  })

  it('captures the authenticated subject before asynchronous source work', async () => {
    const source = await newSignup(db)
    const actor: { userId: string; capabilities: string[] } = { userId: source.userId, capabilities: [] }
    const grant = await db.transaction(tx => {
      const pending = issueReferralWelcome(tx, deps, actor, { userId: source.userId, policy: welcomePolicy() })
      actor.userId = BENEFICIARY
      actor.capabilities = ['affiliate.manage']
      return pending
    })
    expect(grant.userId).toBe(source.userId)
    expect(grant.incentiveState).toBe('issued')
  })

  it('never exposes another customer coupon to a referrer or a different customer', async () => {
    const source = await newSignup(db)
    const grant = await issue(source.userId)
    for (const userId of [BENEFICIARY, SECOND_BENEFICIARY]) {
      expect(await getReferralWelcome(db, { userId, capabilities: [] }, { userId: source.userId, programKey: 'friends' })).toBeNull()
    }
    expect(await getReferralWelcome(db, admin, { userId: source.userId, programKey: 'friends' })).toEqual(grant)
    expect(await getReferralWelcome(db, { userId: source.userId, capabilities: [] }, { userId: source.userId, programKey: 'other' })).toBeNull()
    await expect(db.transaction(tx => reviewReferralWelcome(tx, deps, { userId: source.userId, capabilities: 'affiliate.manage' as unknown as string[] }, {
      grantId: grant.id, operationId: 'wrong-flag', action: 'retry', reason: 'Not an admin' }))).rejects.toMatchObject({ code: 'WELCOME_NOT_FOUND' })
    // Who reviewed is saved, so it has to be a person.
    await expect(db.transaction(tx => reviewReferralWelcome(tx, deps, system, {
      grantId: grant.id, operationId: 'no-person', action: 'retry', reason: 'A timer' }))).rejects.toMatchObject({ code: 'WELCOME_INVALID_INPUT' })
  })

  it('rolls back binding, sealed promotion, recipient and grant when referral attachment affects no row', async () => {
    const source = await newSignup(db)
    await db.execute(sql`CREATE FUNCTION refuse_welcome_attachment() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.referee_promo_code_id IS NOT NULL THEN RETURN NULL; END IF; RETURN NEW; END $$`)
    await db.execute(sql`CREATE TRIGGER refuse_welcome_attachment BEFORE UPDATE ON referrals FOR EACH ROW EXECUTE FUNCTION refuse_welcome_attachment()`)
    try {
      await expect(issue(source.userId)).rejects.toMatchObject({ code: 'WELCOME_INTEGRITY', message: 'WELCOME_INTEGRITY' })
      expect(await db.select().from(welcomeGrant)).toHaveLength(0)
      expect(await db.select().from(referralsTable)).toHaveLength(0)
      expect(await db.select().from(promo)).toHaveLength(0)
      expect(await db.select().from(promoRecipient)).toHaveLength(0)
    } finally {
      await db.execute(sql`DROP TRIGGER refuse_welcome_attachment ON referrals`)
      await db.execute(sql`DROP FUNCTION refuse_welcome_attachment()`)
    }
    expect((await issue(source.userId)).incentiveState).toBe('issued')
  })

  it('rolls back the complete economic gift if the final grant record cannot be persisted', async () => {
    const source = await newSignup(db)
    await db.execute(sql`CREATE FUNCTION refuse_welcome_grant() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$`)
    await db.execute(sql`CREATE TRIGGER refuse_welcome_grant BEFORE INSERT ON affiliate_welcome_grant FOR EACH ROW EXECUTE FUNCTION refuse_welcome_grant()`)
    try {
      await expect(issue(source.userId)).rejects.toMatchObject({ code: 'WELCOME_CONFLICT' })
      expect(await db.select().from(welcomeGrant)).toHaveLength(0)
      expect(await db.select().from(referralsTable)).toHaveLength(0)
      expect(await db.select().from(promo)).toHaveLength(0)
      expect(await db.select().from(promoRecipient)).toHaveLength(0)
    } finally {
      await db.execute(sql`DROP TRIGGER refuse_welcome_grant ON affiliate_welcome_grant`)
      await db.execute(sql`DROP FUNCTION refuse_welcome_grant()`)
    }
  })

  it('preserves grant, original code and immutable review outcomes through repeated migration', async () => {
    const source = await newSignup(db)
    const grant = await issue(source.userId)
    await pushWelcomeSchema(db)
    await pushWelcomeSchema(db)
    expect(await view(grant)).toEqual(grant)
    expect(await issue(source.userId)).toEqual(grant)
    expect(await db.select().from(promo)).toHaveLength(1)
  })

  it('copies original economic policy before awaiting source reads', async () => {
    const source = await newSignup(db)
    const policy = welcomePolicy()
    const work = db.transaction(async tx => {
      const pending = issueReferralWelcome(tx, deps, { userId: source.userId, capabilities: [] }, { userId: source.userId, policy })
      policy.amountMinor = 999n
      policy.reward.currency = 'EUR'
      return pending
    })
    const grant = await work
    expect(grant.amountMinor).toBe(400n)
    expect(grant.currency).toBe('USD')
    expect((await getPromotion(db, { vendorId: null, promoId: grant.promotionId! }))?.promotion.valueAmount).toBe(400n)
  })

  it.each([0n, -1n, 9223372036854775808n])('rejects invalid incentive money without a grant: %s', async amountMinor => {
    const source = await newSignup(db)
    await expect(issue(source.userId, { ...welcomePolicy(), amountMinor })).rejects.toMatchObject({ code: 'WELCOME_INVALID_INPUT' })
    expect(await db.select().from(welcomeGrant)).toHaveLength(0)
    expect(await db.select().from(promo)).toHaveLength(0)
  })

  it('requires real transaction capability and offers safe structural error identity', async () => {
    await expect(issueReferralWelcome(db as unknown as PostgresTransaction<WelcomeFixtureSchema>, deps, admin, { userId: crypto.randomUUID(), policy: welcomePolicy() }))
      .rejects.toSatisfy(isTransactionCapabilityError)
    const error = new ReferralWelcomeError('WELCOME_INVALID_INPUT', 'policy')
    expect(isReferralWelcomeError(error)).toBe(true)
    expect(isReferralWelcomeError({ name: error.name, code: error.code, httpStatus: error.httpStatus, message: error.message })).toBe(true)
    expect(isReferralWelcomeError({ name: error.name, code: 'NO_SUCH_CODE', httpStatus: 422, message: '' })).toBe(false)
    expect(isReferralWelcomeError(null)).toBe(false)
  })
})
