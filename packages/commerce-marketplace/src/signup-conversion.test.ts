import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { getAccountBalance } from '@openprim/ledger/accounts'
import { ledgerEntries } from '@openprim/ledger'
import { type CommissionPolicy, processReferralEarn } from '@openprim/affiliate'
import { referralsTable } from '@openprim/affiliate/schema'
import { freezeProgramConversion, reconcileProgramConversion, programConversion } from './conversions.js'
import { freezeSignupReferralConversion, issueReferralWelcome, reviewReferralWelcome,
  welcomeGrant, type WelcomeDependencies } from './welcome.js'
import { _resetVelocityMap } from '@openprim/affiliate/security'
import { resetAdaptersForTest, resetFraudAdapterRegistrationForTest } from '@openprim/affiliate/fraud'
import { makeWelcomeFixture, resetWelcomeFixture, newSignup, registration, touch, welcomePolicy,
  signupReader, signupFraudHost, type WelcomeFixtureDb, type WelcomeFixtureSchema } from './test/welcome-fixture.js'
import { source, paid, refunds, fraudHost, purchaseReader, BENEFICIARY, SECOND_BENEFICIARY, ADMIN } from './test/conversion-fixture.js'

let db: WelcomeFixtureDb
let unavailable = false
const grantDeps: WelcomeDependencies<WelcomeFixtureSchema> = { source: signupReader, fraudHost: tx => signupFraudHost(tx, unavailable), fraudConfig: {} }
const commission = { resolve: ({ amountPaidMinor }: { amountPaidMinor: bigint }) => amountPaidMinor / 10n }
const admin = { userId: ADMIN, capabilities: ['orders.manage', 'vendors.manage', 'affiliate.manage'] }
const freeze = (userId: string, checkoutId = 'bound-checkout', programKey = 'friends') => db.transaction(tx =>
  freezeSignupReferralConversion<WelcomeFixtureSchema>(tx, { source: purchaseReader, commission }, admin, { checkoutId, buyerUserId: userId, programKey }))
async function registered(hold = false) {
  const signup = await newSignup(db)
  unavailable = hold
  const grant = await db.transaction(tx => issueReferralWelcome(tx, grantDeps, { userId: signup.userId, capabilities: [] }, { userId: signup.userId, policy: welcomePolicy() }))
  return { ...signup, grant }
}
async function reconcile(id: string, userId: string, checkoutId = 'bound-checkout') {
  return db.transaction(tx => reconcileProgramConversion(tx, { source: purchaseReader, fraudHost, fraudConfig: {} }, { conversionId: id, checkoutId, buyerUserId: userId }))
}

beforeAll(async () => { db = await makeWelcomeFixture() })
beforeEach(async () => {
  await resetWelcomeFixture(db)
  unavailable = false
  _resetVelocityMap(); resetAdaptersForTest(); resetFraudAdapterRegistrationForTest()
})
afterAll(async () => { await db?.$client.close() })

describe('welcome durable signup-to-purchase attribution', () => {
  it('uses the captured signup grant without a browser cookie and keeps its original beneficiary', async () => {
    const user = await registered()
    await touch(db, SECOND_BENEFICIARY)
    await source(db, 'bound-checkout', user.userId)
    const frozen = await freeze(user.userId)
    expect(frozen).toMatchObject({ beneficiaryUserId: BENEFICIARY, kind: 'referral', state: 'frozen', nominalMinor: 199n })
    expect((await db.select().from(programConversion))[0]?.signupGrantId).toBe(user.grant.id)
    await paid(db, 'bound-checkout')
    const earned = await reconcile(frozen.id, user.userId)
    expect(earned).toMatchObject({ state: 'credited', creditedMinor: 199n, withdrawableAt: null })
    const balance = await getAccountBalance(db, { accountId: earned.accountId!, ownerRef: BENEFICIARY })
    expect(balance.account).toMatchObject({ kind: 'credit', purpose: 'referral-credit', currency: 'USD' })
    expect(await db.select().from(ledgerEntries)).toHaveLength(1)
    expect(await freeze(user.userId)).toEqual(earned)
  })

  it('passes the actual historical signup program and policy version to commission selection', async () => {
    const user = await newSignup(db)
    const promised = { ...welcomePolicy(), reward: { ...welcomePolicy().reward, version: 'original-promise-v1' } }
    await db.transaction(tx => issueReferralWelcome(tx, grantDeps, { userId: user.userId, capabilities: [] }, { userId: user.userId, policy: promised }))
    await source(db, 'historical-policy-order', user.userId)
    const resolve = vi.fn<CommissionPolicy['resolve']>(({ amountPaidMinor }) => amountPaidMinor / 10n)
    const frozen = await db.transaction(tx => freezeSignupReferralConversion<WelcomeFixtureSchema>(tx, { source: purchaseReader, commission: { resolve } },
      { userId: user.userId, capabilities: [] }, { checkoutId: 'historical-policy-order', buyerUserId: user.userId, programKey: promised.programKey }))
    expect(frozen).not.toHaveProperty('nominalMinor')
    expect((await db.select().from(programConversion))[0]?.nominalMinor).toBe(199n)
    expect(resolve).toHaveBeenCalledTimes(2)
    for (const [input] of resolve.mock.calls) {
      expect(input.context).toMatchObject({ programKey: promised.programKey, policyVersion: 'original-promise-v1' })
      expect(['line-a', 'line-b']).toContain(input.context.lineId)
    }
    const changed = vi.fn<CommissionPolicy['resolve']>(() => { throw new Error('Replay must not select a newer promise') })
    expect(await db.transaction(tx => freezeSignupReferralConversion<WelcomeFixtureSchema>(tx, { source: purchaseReader, commission: { resolve: changed } },
      { userId: user.userId, capabilities: [] }, { checkoutId: 'historical-policy-order', buyerUserId: user.userId, programKey: promised.programKey }))).toEqual(frozen)
    expect(changed).not.toHaveBeenCalled()
  })

  it('preserves a real no-attribution signup without inventing visitor or referral evidence', async () => {
    const user = await registration(db, { receiptId: null, visitorRef: null })
    const grant = await db.transaction(tx => issueReferralWelcome(tx, grantDeps, { userId: user.userId, capabilities: [] },
      { userId: user.userId, policy: welcomePolicy() }))
    await source(db, 'bound-checkout', user.userId)
    const frozen = await freeze(user.userId)
    expect(frozen).toMatchObject({ state: 'excluded', beneficiaryUserId: null, nominalMinor: 0n, creditId: null })
    const [stored] = await db.select().from(programConversion)
    expect(stored).toMatchObject({ signupGrantId: grant.id, visitorHash: null, receiptId: null })
    await paid(db, 'bound-checkout')
    expect((await reconcile(frozen.id, user.userId)).creditedMinor).toBe(0n)
    expect(await db.select().from(referralsTable)).toHaveLength(0)
    expect(await db.select().from(ledgerEntries)).toHaveLength(0)
  })

  it('checks requester ownership before reading the purchase or private grant', async () => {
    const user = await registered()
    await source(db, 'bound-checkout', user.userId)
    const readPurchase = vi.fn(purchaseReader.readPurchase)
    await expect(db.transaction(tx => freezeSignupReferralConversion<WelcomeFixtureSchema>(tx, { source: { readPurchase }, commission },
      { userId: BENEFICIARY, capabilities: [] }, { checkoutId: 'bound-checkout', buyerUserId: user.userId, programKey: 'friends' })))
      .rejects.toMatchObject({ code: 'WELCOME_NOT_FOUND' })
    expect(readPurchase).not.toHaveBeenCalled()
    expect(await db.select().from(programConversion)).toHaveLength(0)
    const frozen = await db.transaction(tx => freezeSignupReferralConversion<WelcomeFixtureSchema>(tx, { source: purchaseReader, commission }, admin,
      { checkoutId: 'bound-checkout', buyerUserId: user.userId, programKey: 'friends' }))
    expect(frozen.beneficiaryUserId).toBe(BENEFICIARY)
  })

  it('rejects missing/wrong-program bindings and new post-payment acquisition', async () => {
    const unbound = await registration(db, { receiptId: null, visitorRef: null })
    await source(db, 'unbound', unbound.userId)
    await expect(freeze(unbound.userId, 'unbound')).rejects.toMatchObject({ code: 'WELCOME_NOT_FOUND' })
    const user = await registered()
    await source(db, 'bound-checkout', user.userId)
    await expect(freeze(user.userId, 'bound-checkout', 'other')).rejects.toMatchObject({ code: 'WELCOME_NOT_FOUND' })
    await paid(db, 'bound-checkout')
    await expect(freeze(user.userId)).rejects.toMatchObject({ code: 'CONVERSION_CONFLICT' })
    expect(await db.select().from(programConversion)).toHaveLength(0)
  })

  it('keeps held signup rewards uncredited until actual review clears the original binding', async () => {
    const logger = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const user = await registered(true)
      await source(db, 'bound-checkout', user.userId)
      const frozen = await freeze(user.userId)
      await paid(db, 'bound-checkout')
      expect(await reconcile(frozen.id, user.userId)).toMatchObject({ state: 'held', reason: 'SIGNUP_BINDING_HELD', creditId: null })
      expect(await db.select().from(ledgerEntries)).toHaveLength(0)
      unavailable = false
      await db.transaction(tx => reviewReferralWelcome(tx, grantDeps, admin, {
        grantId: user.grant.id, operationId: 'clear-source', action: 'retry', reason: 'Original source restored' }))
      expect((await reconcile(frozen.id, user.userId)).creditedMinor).toBe(199n)
      expect(await db.select().from(ledgerEntries)).toHaveLength(1)
    } finally { logger.mockRestore() }
  })

  it('refuses earning when the frozen signup is rejected before settlement', async () => {
    const logger = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const user = await registered(true)
      await source(db, 'bound-checkout', user.userId)
      const frozen = await freeze(user.userId)
      await db.transaction(tx => reviewReferralWelcome(tx, grantDeps, admin, {
        grantId: user.grant.id, operationId: 'reject-source', action: 'reject', reason: 'Invalid original account evidence' }))
      await paid(db, 'bound-checkout')
      expect(await reconcile(frozen.id, user.userId)).toMatchObject({ state: 'excluded', reason: 'SIGNUP_BINDING_REJECTED', creditId: null })
      expect(await db.select().from(ledgerEntries)).toHaveLength(0)
    } finally { logger.mockRestore() }
  })

  it('does not confuse an expired customer gift with the referrer reward window', async () => {
    const user = await newSignup(db)
    await db.transaction(tx => issueReferralWelcome(tx, grantDeps, { userId: user.userId, capabilities: [] }, {
      userId: user.userId, policy: { ...welcomePolicy(), validForSeconds: 1 } }))
    await new Promise(resolve => setTimeout(resolve, 1100))
    await source(db, 'bound-checkout', user.userId)
    const frozen = await freeze(user.userId)
    await paid(db, 'bound-checkout')
    expect((await reconcile(frozen.id, user.userId)).creditedMinor).toBe(199n)
  })

  it('does not mint through both receipt and signup routes for one source/program', async () => {
    const user = await registered()
    await source(db, 'bound-checkout', user.userId)
    const frozen = await freeze(user.userId)
    await expect(db.transaction(tx => freezeProgramConversion(tx, { source: purchaseReader, commission }, {
      checkoutId: 'bound-checkout', buyerUserId: user.userId, receiptId: user.receiptId, visitorRef: user.visitorRef, policy: welcomePolicy().reward })))
      .rejects.toMatchObject({ code: 'CONVERSION_CONFLICT' })
    expect(await db.select().from(programConversion)).toHaveLength(1)
    expect(await freeze(user.userId)).toEqual(frozen)
  })

  it('prevents the legacy settlement hook from running another earning engine for a managed signup', async () => {
    const user = await registered()
    const resolve = vi.fn(() => 0n)
    const users = vi.fn(async () => [])
    const result = await db.transaction(tx => processReferralEarn(tx, {
      host: { ...signupFraudHost(tx), users }, policy: { resolve }, fraudConfig: {},
      purchaseId: crypto.randomUUID(), buyerUserId: user.userId, amountPaidMinor: 2000n,
      platformNetMinor: 500n, matureAt: new Date() }))
    expect(result).toEqual({ earned: false, reason: 'MANAGED_PROGRAM' })
    expect(resolve).not.toHaveBeenCalled(); expect(users).not.toHaveBeenCalled()
    expect(await db.select().from(ledgerEntries)).toHaveLength(0)
  })

  it('still corrects an existing credit after the actual signup referral is quarantined', async () => {
    const user = await registered()
    await source(db, 'bound-checkout', user.userId)
    const frozen = await freeze(user.userId)
    await paid(db, 'bound-checkout')
    const earned = await reconcile(frozen.id, user.userId)
    await db.update(referralsTable).set({ status: 'quarantined', quarantinedAt: new Date() }).where(eq(referralsTable.id, user.grant.referralId!))
    await refunds(db, 'bound-checkout', { 'line-a': '1001', 'line-b': '999' })
    expect(await reconcile(frozen.id, user.userId)).toMatchObject({ state: 'reversed', reversedMinor: 199n })
    expect((await getAccountBalance(db, { accountId: earned.accountId!, ownerRef: BENEFICIARY })).maturedMinor).toBe(0n)
  })

  it('rejects modified original grant preimages instead of trusting only a stored hash string', async () => {
    const user = await registered()
    await source(db, 'bound-checkout', user.userId)
    await db.update(welcomeGrant).set({ amountMinor: 800n }).where(eq(welcomeGrant.id, user.grant.id))
    await expect(freeze(user.userId)).rejects.toMatchObject({ code: 'CONVERSION_CONFLICT' })
    expect(await db.select().from(programConversion)).toHaveLength(0)
    expect(await db.select().from(ledgerEntries)).toHaveLength(0)
  })

  it('honors source cancellation and uncertainty before any held binding can earn', async () => {
    const logger = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const user = await registered(true)
      await source(db, 'bound-checkout', user.userId)
      const frozen = await freeze(user.userId)
      await db.execute(sql`UPDATE program_test_purchase SET state='unknown' WHERE id='bound-checkout'`)
      expect((await reconcile(frozen.id, user.userId)).state).toBe('waiting')
      await db.execute(sql`UPDATE program_test_purchase SET state='cancelled' WHERE id='bound-checkout'`)
      expect((await reconcile(frozen.id, user.userId)).state).toBe('cancelled')
      expect(await db.select().from(ledgerEntries)).toHaveLength(0)
    } finally { logger.mockRestore() }
  })

  it('rolls back all conversion records if a bound line write fails, then safely retries', async () => {
    const user = await registered()
    await source(db, 'bound-checkout', user.userId)
    await db.execute(sql`CREATE FUNCTION fail_bound_line() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'private bound source'; END $$`)
    await db.execute(sql`CREATE TRIGGER fail_bound_line BEFORE INSERT ON affiliate_program_conversion_line FOR EACH ROW EXECUTE FUNCTION fail_bound_line()`)
    try {
      await expect(freeze(user.userId)).rejects.toMatchObject({ code: 'CONVERSION_INTEGRITY', message: 'CONVERSION_INTEGRITY' })
      expect(await db.select().from(programConversion)).toHaveLength(0)
      expect(await db.select().from(ledgerEntries)).toHaveLength(0)
    } finally {
      await db.execute(sql`DROP TRIGGER fail_bound_line ON affiliate_program_conversion_line`)
      await db.execute(sql`DROP FUNCTION fail_bound_line()`)
    }
    expect((await freeze(user.userId)).nominalMinor).toBe(199n)
    expect(await db.select().from(programConversion)).toHaveLength(1)
  })

  it('captures the commission method before awaiting signup acquisition', async () => {
    const user = await registered()
    await source(db, 'bound-checkout', user.userId)
    const configured = { resolve: () => 100n }
    const frozen = await db.transaction(tx => {
      const pending = freezeSignupReferralConversion<WelcomeFixtureSchema>(tx, { source: purchaseReader, commission: configured },
        { userId: user.userId, capabilities: [] }, { checkoutId: 'bound-checkout', buyerUserId: user.userId, programKey: 'friends' })
      configured.resolve = () => 400n
      return pending
    })
    expect(frozen.state).toBe('frozen')
    expect((await db.select().from(programConversion))[0]?.nominalMinor).toBe(200n)
  })

  it('captures the authenticated subject, and takes a permission only from a list', async () => {
    const user = await registered()
    await source(db, 'bound-checkout', user.userId)
    await expect(db.transaction(tx => freezeSignupReferralConversion<WelcomeFixtureSchema>(tx, { source: purchaseReader, commission },
      { userId: BENEFICIARY, capabilities: 'affiliate.manage' as unknown as string[] }, { checkoutId: 'bound-checkout', buyerUserId: user.userId, programKey: 'friends' })))
      .rejects.toMatchObject({ code: 'WELCOME_NOT_FOUND' })
    const actor = { userId: user.userId, capabilities: [] }
    const result = await db.transaction(tx => {
      const work = freezeSignupReferralConversion<WelcomeFixtureSchema>(tx, { source: purchaseReader, commission }, actor,
        { checkoutId: 'bound-checkout', buyerUserId: user.userId, programKey: 'friends' })
      actor.userId = BENEFICIARY
      return work
    })
    // The buyer doesn't learn who the partner is, also when the call is repeated.
    expect(result).not.toHaveProperty('beneficiaryUserId')
    expect(await db.transaction(tx => freezeSignupReferralConversion<WelcomeFixtureSchema>(tx, { source: purchaseReader, commission },
      { userId: user.userId, capabilities: [] }, { checkoutId: 'bound-checkout', buyerUserId: user.userId, programKey: 'friends' }))).toEqual(result)
    expect((await db.select().from(programConversion))[0]).toMatchObject({ buyerUserId: user.userId, beneficiaryUserId: BENEFICIARY })
  })
})
