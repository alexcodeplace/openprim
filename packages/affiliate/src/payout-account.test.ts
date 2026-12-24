import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { withTransactionIdentity } from '@openprim/db'
import { accountReservations, creditAccount, getAccountBalance, openAccount, pushAccountsSchema, reserveAccountFunds, reverseAccountCredit, setAccountStatus } from '@openprim/ledger/accounts'
import { payoutRequestKey, type PayoutOutcome, type PayoutProvider } from '@openprim/billing/payouts'
import { makeTestDb, closeTestDb, resetTables, type TestDb } from './test/pglite-db.js'
import { affiliateEnrollmentsTable, affiliateEntriesTable, affiliatePayoutsTable, affiliatePayoutTransfersTable } from './schema.js'
import * as payouts from './payouts.js'

let db: TestDb
let accountId: string
let creditId: string
let ownerRef: string
const approval = { kind: 'manual' as const, actorId: 'operator:test' }

beforeAll(async () => {
  db = withTransactionIdentity(await makeTestDb())
  await pushAccountsSchema(db)
  await payouts.migrateReviewedPayoutFunding(db)
}, 60_000)
afterAll(closeTestDb)
beforeEach(async () => {
  await resetTables(db)
  // Accounts are their own source of identity, not users or affiliate enrollments.
  await db.execute(sql`TRUNCATE ledger_account CASCADE`)
  ownerRef = `seller:${crypto.randomUUID()}`
  const account = await db.transaction(tx => openAccount(tx, { ownerRef, purpose: 'seller-proceeds', currency: 'USD', kind: 'cash' }))
  accountId = account.id
  const credit = await db.transaction(tx => creditAccount(tx, {
    accountId, ownerRef, operationId: 'original-sale', sourceType: 'order', sourceId: 'order-1',
    amountMinor: 10_000n, currency: 'USD', matureAt: new Date(0), withdrawableAt: new Date(0),
  }))
  creditId = credit.id
})

function funding() { return { kind: 'account' as const, accountId, ownerRef } }
function input() {
  return { payoutId: crypto.randomUUID(), funding: funding(), provider: 'test-rail', amountMinor: 5000n,
    minimumMinor: 100n, currency: 'USD', recipient: { kind: 'account' as const, id: 'seller_destination' } }
}
function rail(): PayoutProvider {
  return { provider: 'test-rail', submitPayout: vi.fn(async () => ({ status: 'unknown' as const, code: 'RESPONSE_LOST' })),
    readPayout: vi.fn(async () => ({ status: 'paid' as const, providerRef: 'verified_transfer' })) }
}
async function balance() { return getAccountBalance(db, { accountId, ownerRef }) }
async function refund(amountMinor: bigint) {
  return db.transaction(tx => reverseAccountCredit(tx, { accountId, ownerRef, creditId, operationId: crypto.randomUUID(), amountMinor, currency: 'USD' }))
}

async function reservation(payoutId: string) {
  const [row] = await db.select({ reservation: accountReservations }).from(affiliatePayoutsTable)
    .innerJoin(accountReservations, eq(accountReservations.id, affiliatePayoutsTable.ledgerEntryId))
    .where(eq(affiliatePayoutsTable.id, payoutId))
  return row?.reservation
}

describe('secaudit-reviewed-payout account funding', () => {
  it('reserves a real seller account without inventing affiliate users, enrollments or earns', async () => {
    const req = input()
    const result = await payouts.requestReviewedPayout(db, req)
    expect(result).toMatchObject({ funding: funding(), state: 'ready', amountMinor: 5000n, currency: 'USD' })
    expect(await balance()).toMatchObject({ maturedMinor: 5000n, lifetimeEarnedMinor: 10_000n })
    const [row] = await db.select().from(affiliatePayoutsTable).where(eq(affiliatePayoutsTable.id, req.payoutId))
    expect(row).toMatchObject({ userId: null, enrollmentId: null, fundingAccountId: accountId, fundingOwnerRef: ownerRef })
    expect(await db.select().from(affiliateEnrollmentsTable)).toEqual([])
    expect(await db.select().from(affiliateEntriesTable)).toEqual([])
    expect(await reservation(req.payoutId)).toMatchObject({ accountId, state: 'reserved', use: 'payout', amountMinor: 5000n })
    expect(await payouts.requestReviewedPayout(db, req)).toEqual(result)
    expect((await balance()).maturedMinor).toBe(5000n)
  })

  it('rejects changed financial identity and a second active payout without extra reservation', async () => {
    const req = input(); await payouts.requestReviewedPayout(db, req)
    await expect(payouts.requestReviewedPayout(db, { ...req, amountMinor: 6000n })).rejects.toMatchObject({ code: 'PAYOUT_INVALID_STATE' })
    await expect(payouts.requestReviewedPayout(db, { ...req, recipient: { kind: 'account', id: 'different' } })).rejects.toMatchObject({ code: 'PAYOUT_INVALID_STATE' })
    await expect(payouts.requestReviewedPayout(db, input())).rejects.toMatchObject({ code: 'PAYOUT_INVALID_STATE' })
    expect((await balance()).maturedMinor).toBe(5000n)
  })

  it('checks owner, explicit currency, cash kind and current status before any reservation', async () => {
    await expect(payouts.requestReviewedPayout(db, { ...input(), funding: { ...funding(), ownerRef: 'someone-else' } })).rejects.toMatchObject({ code: 'PAYOUT_NOT_FOUND' })
    await expect(payouts.requestReviewedPayout(db, { ...input(), currency: 'EUR' })).rejects.toMatchObject({ code: 'ACCOUNT_CURRENCY_MISMATCH' })
    const credit = await db.transaction(tx => openAccount(tx, { ownerRef, purpose: 'referral-credit', currency: 'USD', kind: 'credit' }))
    await expect(payouts.requestReviewedPayout(db, { ...input(), funding: { ...funding(), accountId: credit.id } })).rejects.toMatchObject({ code: 'ACCOUNT_CREDIT_CASHOUT' })
    await db.transaction(tx => setAccountStatus(tx, { accountId, ownerRef }, 'frozen'))
    await expect(payouts.requestReviewedPayout(db, input())).rejects.toMatchObject({ code: 'ACCOUNT_FROZEN' })
    expect(await db.select().from(affiliatePayoutsTable)).toEqual([])
    expect((await balance()).maturedMinor).toBe(10_000n)
  })

  it('copies the source, recipient and amount before awaited database work', async () => {
    const req = input()
    const expectedFunding = { ...req.funding }
    const promise = payouts.requestReviewedPayout(db, req)
    req.funding.ownerRef = 'changed-owner'
    req.recipient.id = 'changed-recipient'
    req.amountMinor = 9000n
    expect(await promise).toMatchObject({ funding: expectedFunding, amountMinor: 5000n, recipient: { id: 'seller_destination' } })
  })

  it('never sends internal funding metadata to the provider and retains uncertain funds', async () => {
    const req = input(); await payouts.requestReviewedPayout(db, req)
    const provider = rail()
    expect((await payouts.sendReviewedPayout(db, provider, { payoutId: req.payoutId, approval })).state).toBe('unknown')
    expect(provider.submitPayout).toHaveBeenCalledExactlyOnceWith({ payoutId: req.payoutId, amountMinor: req.amountMinor, currency: req.currency, recipient: req.recipient })
    expect(await reservation(req.payoutId)).toMatchObject({ state: 'reserved', restoredMinor: 0n })
    await db.update(affiliatePayoutsTable).set({ processingAt: new Date(0) }).where(eq(affiliatePayoutsTable.id, req.payoutId))
    expect((await payouts.reconcileReviewedPayout(db, provider, { payoutId: req.payoutId })).state).toBe('unknown')
    expect(provider.readPayout).not.toHaveBeenCalled()
    expect((await balance()).maturedMinor).toBe(5000n)
  })

  it('records verified paid once, consumes the original reservation and never resubmits', async () => {
    const req = input(); await payouts.requestReviewedPayout(db, req)
    const provider = rail()
    await payouts.sendReviewedPayout(db, provider, { payoutId: req.payoutId, approval })
    const paid = await payouts.reconcileReviewedPayout(db, provider, { payoutId: req.payoutId, providerRef: 'verified_transfer' })
    expect(paid.state).toBe('paid')
    expect(await reservation(req.payoutId)).toMatchObject({ state: 'consumed', restoredMinor: 0n })
    await payouts.sendReviewedPayout(db, provider, { payoutId: req.payoutId, approval })
    await payouts.reconcileReviewedPayout(db, provider, { payoutId: req.payoutId })
    expect(provider.submitPayout).toHaveBeenCalledTimes(1)
    expect(provider.readPayout).toHaveBeenCalledTimes(1)
    expect((await balance()).maturedMinor).toBe(5000n)
  })

  it('keeps a verified payment final when an older pending reconciliation returns late', async () => {
    const req = input(); await payouts.requestReviewedPayout(db, req)
    const provider = rail()
    provider.submitPayout = vi.fn<PayoutProvider['submitPayout']>(async () => ({ status: 'pending', providerRef: 'verified_transfer' }))
    await payouts.sendReviewedPayout(db, provider, { payoutId: req.payoutId, approval })
    let finishPending: ((value: PayoutOutcome) => void) | undefined
    const pending = new Promise<PayoutOutcome>(resolve => { finishPending = resolve })
    let announceRead: (() => void) | undefined
    const reading = new Promise<void>(resolve => { announceRead = resolve })
    provider.readPayout = vi.fn<PayoutProvider['readPayout']>()
      .mockImplementationOnce(async () => { announceRead?.(); return pending })
      .mockResolvedValue({ status: 'paid', providerRef: 'verified_transfer' })
    const slow = payouts.reconcileReviewedPayout(db, provider, { payoutId: req.payoutId })
    try {
      await Promise.race([reading, slow.then(() => { throw new Error('Reconciliation completed before entering the controlled read') })])
      expect((await payouts.reconcileReviewedPayout(db, provider, { payoutId: req.payoutId })).state).toBe('paid')
    } finally {
      // Always release the test-owned read so a failed assertion cannot strand teardown.
      finishPending?.({ status: 'pending', providerRef: 'verified_transfer' })
      await slow
    }
    expect((await slow).state).toBe('paid')
    const [stored] = await db.select().from(affiliatePayoutTransfersTable).where(eq(affiliatePayoutTransfersTable.payoutId, req.payoutId))
    expect(stored?.state).toBe('paid')
    expect(await reservation(req.payoutId)).toMatchObject({ state: 'consumed', restoredMinor: 0n })
    expect(provider.submitPayout).toHaveBeenCalledTimes(1)
    expect(provider.readPayout).toHaveBeenCalledTimes(2)
    expect((await balance()).maturedMinor).toBe(5000n)
  })

  it('restores definitive rejection once and offsets real refund debt', async () => {
    const req = { ...input(), amountMinor: 10_000n }; await payouts.requestReviewedPayout(db, req)
    const provider = rail()
    provider.submitPayout = vi.fn<PayoutProvider['submitPayout']>(async () => {
      await refund(3000n)
      return { status: 'failed', code: 'REJECTED' }
    })
    expect((await payouts.sendReviewedPayout(db, provider, { payoutId: req.payoutId, approval })).state).toBe('failed')
    await payouts.reconcileReviewedPayout(db, provider, { payoutId: req.payoutId })
    expect(await balance()).toMatchObject({ maturedMinor: 7000n, carriedDebtMinor: 0n, lifetimeEarnedMinor: 10_000n })
    expect(await reservation(req.payoutId)).toMatchObject({ state: 'released', restoredMinor: 10_000n })
  })

  it('authorizes cancellation by the exact funding owner and restores only an unsent payout', async () => {
    const req = input(); await payouts.requestReviewedPayout(db, req)
    await expect(payouts.cancelReviewedPayout(db, { payoutId: req.payoutId, funding: { ...funding(), ownerRef: 'other' } })).rejects.toMatchObject({ code: 'PAYOUT_NOT_FOUND' })
    expect((await payouts.cancelReviewedPayout(db, { payoutId: req.payoutId, funding: funding() })).state).toBe('cancelled')
    await payouts.cancelReviewedPayout(db, { payoutId: req.payoutId, funding: funding() })
    expect((await balance()).maturedMinor).toBe(10_000n)
    const next = input(); await payouts.requestReviewedPayout(db, next)
    await payouts.sendReviewedPayout(db, rail(), { payoutId: next.payoutId, approval })
    await expect(payouts.cancelReviewedPayout(db, { payoutId: next.payoutId, funding: funding() })).rejects.toMatchObject({ code: 'PAYOUT_ALREADY_SENT' })
  })

  it('blocks an underfunded reservation even when unrelated ineligible principal prevents debt', async () => {
    await db.transaction(tx => creditAccount(tx, { accountId, ownerRef, operationId: 'not-yet-authorized', sourceType: 'order', sourceId: 'order-2', amountMinor: 10_000n, currency: 'USD', matureAt: new Date(0), withdrawableAt: null }))
    const req = { ...input(), amountMinor: 10_000n }; await payouts.requestReviewedPayout(db, req)
    await refund(5000n)
    expect((await balance()).carriedDebtMinor).toBe(0n)
    const provider = rail()
    await expect(payouts.sendReviewedPayout(db, provider, { payoutId: req.payoutId, approval })).rejects.toMatchObject({ code: 'ACCOUNT_FUNDS_CHANGED' })
    expect(provider.submitPayout).not.toHaveBeenCalled()
  })

  it('rechecks frozen status before submission but still records a payment committed before the freeze', async () => {
    const req = input(); await payouts.requestReviewedPayout(db, req)
    const provider = rail()
    await db.transaction(tx => setAccountStatus(tx, { accountId, ownerRef }, 'frozen'))
    await expect(payouts.sendReviewedPayout(db, provider, { payoutId: req.payoutId, approval })).rejects.toMatchObject({ code: 'ACCOUNT_FROZEN' })
    expect(provider.submitPayout).not.toHaveBeenCalled()
    await db.transaction(tx => setAccountStatus(tx, { accountId, ownerRef }, 'active'))
    provider.submitPayout = vi.fn<PayoutProvider['submitPayout']>(async () => {
      // This DB operation must be possible: the provider call holds no account transaction lock.
      const [row] = await db.select().from(affiliatePayoutTransfersTable).where(eq(affiliatePayoutTransfersTable.payoutId, req.payoutId))
      expect(row?.state).toBe('submitting')
      await db.transaction(tx => setAccountStatus(tx, { accountId, ownerRef }, 'frozen'))
      await refund(10_000n)
      return { status: 'paid', providerRef: 'verified_transfer' }
    })
    expect((await payouts.sendReviewedPayout(db, provider, { payoutId: req.payoutId, approval })).state).toBe('paid')
    expect(await reservation(req.payoutId)).toMatchObject({ state: 'consumed', restoredMinor: 0n })
    expect(await balance()).toMatchObject({ maturedMinor: 0n, carriedDebtMinor: 5000n })
  })

  it('rejects malformed and contradictory funding without leaking request data', async () => {
    for (const bad of [{ kind: 'unknown' }, { ...funding(), ownerRef: '\u0000secret' }, { ...funding(), enrollmentId: crypto.randomUUID() }]) {
      await expect(payouts.requestReviewedPayout(db, { ...input(), funding: bad } as never)).rejects.toMatchObject({ code: 'PAYOUT_INVALID_INPUT', message: 'PAYOUT_INVALID_INPUT' })
    }
    expect(await db.select().from(affiliatePayoutsTable)).toEqual([])
  })

  it('rejects a lookalike reservation linked to the wrong payout operation', async () => {
    const req = input(); await payouts.requestReviewedPayout(db, req)
    const other = await db.transaction(tx => reserveAccountFunds(tx, {
      accountId, ownerRef, operationId: 'different-payout-operation', amountMinor: 5000n, currency: 'USD', use: 'payout',
    }))
    await db.update(affiliatePayoutsTable).set({ ledgerEntryId: other.id }).where(eq(affiliatePayoutsTable.id, req.payoutId))
    const provider = rail()
    await expect(payouts.sendReviewedPayout(db, provider, { payoutId: req.payoutId, approval })).rejects.toMatchObject({ code: 'PAYOUT_INVALID_STATE' })
    await expect(payouts.cancelReviewedPayout(db, { payoutId: req.payoutId, funding: funding() })).rejects.toMatchObject({ code: 'PAYOUT_INVALID_STATE' })
    expect(provider.submitPayout).not.toHaveBeenCalled()
    expect((await balance()).maturedMinor).toBe(0n)
    const [row] = await db.select().from(affiliatePayoutTransfersTable).where(eq(affiliatePayoutTransfersTable.payoutId, req.payoutId))
    expect(row?.state).toBe('ready')
  })

  it('refuses an orphaned reservation instead of adopting another operation as a new payout', async () => {
    const req = input()
    const original = await db.transaction(tx => reserveAccountFunds(tx, {
      accountId, ownerRef, operationId: payoutRequestKey(req.payoutId), amountMinor: req.amountMinor,
      currency: req.currency, use: 'payout',
    }))
    await expect(payouts.requestReviewedPayout(db, req)).rejects.toMatchObject({ code: 'PAYOUT_INVALID_STATE' })
    expect(await db.select().from(affiliatePayoutsTable)).toEqual([])
    expect(await db.select().from(affiliatePayoutTransfersTable)).toEqual([])
    expect(await db.select().from(accountReservations)).toMatchObject([{ id: original.id, state: 'reserved' }])
    expect((await balance()).maturedMinor).toBe(5000n)
  })

  it('keeps terminal replay stable after an account freeze without making another payment', async () => {
    const req = input(); await payouts.requestReviewedPayout(db, req)
    const provider = rail()
    provider.submitPayout = vi.fn<PayoutProvider['submitPayout']>(async () => ({ status: 'paid', providerRef: 'verified_transfer' }))
    const paid = await payouts.sendReviewedPayout(db, provider, { payoutId: req.payoutId, approval })
    await db.transaction(tx => setAccountStatus(tx, { accountId, ownerRef }, 'frozen'))
    expect(await payouts.requestReviewedPayout(db, req)).toEqual(paid)
    expect(await payouts.sendReviewedPayout(db, provider, { payoutId: req.payoutId, approval })).toEqual(paid)
    expect(provider.submitPayout).toHaveBeenCalledTimes(1)
    expect(await reservation(req.payoutId)).toMatchObject({ state: 'consumed', restoredMinor: 0n })
    expect((await balance()).maturedMinor).toBe(5000n)
  })

  it('distinguishes an owned source change from a foreign source without moving either account', async () => {
    const req = input(); await payouts.requestReviewedPayout(db, req)
    const own = await db.transaction(tx => openAccount(tx, { ownerRef, purpose: 'other-proceeds', currency: 'USD', kind: 'cash' }))
    const foreign = await db.transaction(tx => openAccount(tx, { ownerRef: 'another-seller', purpose: 'proceeds', currency: 'USD', kind: 'cash' }))
    await expect(payouts.requestReviewedPayout(db, { ...req, funding: { kind: 'account', accountId: own.id, ownerRef } })).rejects.toMatchObject({ code: 'PAYOUT_INVALID_STATE' })
    await expect(payouts.requestReviewedPayout(db, { ...req, funding: { kind: 'account', accountId: foreign.id, ownerRef: foreign.ownerRef } })).rejects.toMatchObject({ code: 'PAYOUT_NOT_FOUND' })
    expect((await balance()).maturedMinor).toBe(5000n)
    expect((await getAccountBalance(db, { accountId: own.id, ownerRef })).maturedMinor).toBe(0n)
    expect((await getAccountBalance(db, { accountId: foreign.id, ownerRef: foreign.ownerRef })).maturedMinor).toBe(0n)
  })
})
