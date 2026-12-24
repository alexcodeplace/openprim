import { eq, sql } from 'drizzle-orm'
import { getTableConfig } from 'drizzle-orm/pg-core'
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest'
import { createPgliteClient } from '@openprim/db/pglite'
import {
  accountsDbSchema, accountCredits, ledgerAccounts, accountReservations, accountReversals, accountRestorations,
  pushAccountsSchema, openAccount, getAccount, getAccountBalance, setAccountStatus,
  creditAccount, reverseAccountCredit, reserveAccountFunds, restoreAccountFunds,
  consumeAccountReservation, authorizeAccountCredit, matureAccountCredits,
  assertAccountPayoutReady, buildAccountEntryKey, AccountError, isAccountError,
  type Account, type CreditAccountInput,
} from './accounts.js'
import { ledgerEntries, walletBalances } from './schema.js'
import { ledgerEntryVesting } from './vesting-schema.js'

const past = new Date('2020-01-01T00:00:00.000Z')
const future = new Date('2090-01-01T00:00:00.000Z')
const MAX = 9_223_372_036_854_775_807n
const db = createPgliteClient({ schema: accountsDbSchema })
const target = (account: Account) => ({ accountId: account.id, ownerRef: account.ownerRef })
const open = (kind: 'cash' | 'credit' = 'cash', currency = 'USD', ownerRef: string = crypto.randomUUID(), purpose = 'seller') =>
  db.transaction(tx => openAccount(tx, { ownerRef, purpose, currency, kind }))
const earnInput = (account: Account, amountMinor = 100n): CreditAccountInput => ({
  ...target(account), operationId: crypto.randomUUID(), amountMinor, currency: account.currency,
  sourceType: 'sale', sourceId: crypto.randomUUID(), matureAt: past, withdrawableAt: past,
})
const earn = (account: Account, amountMinor = 100n) => db.transaction(tx => creditAccount(tx, earnInput(account, amountMinor)))
const reserve = (account: Account, amountMinor = 100n, use: 'purchase' | 'payout' = 'payout') =>
  db.transaction(tx => reserveAccountFunds(tx, { ...target(account), operationId: crypto.randomUUID(), amountMinor, currency: account.currency, use }))
const balance = (account: Account) => getAccountBalance(db, target(account))

beforeAll(async () => { await pushAccountsSchema(db) })
afterAll(async () => { await db.$client.close() })

describe('currency and purpose account identities', () => {
  it('secaudit-account-isolation: segregates owner, purpose and currency without fictitious enrollments', async () => {
    const owner = 'member:one'
    const cash = await open('cash', 'USD', owner, 'seller')
    const euros = await open('cash', 'EUR', owner, 'seller')
    const credit = await open('credit', 'USD', owner, 'referral')
    const affiliate = await open('cash', 'USD', owner, 'affiliate')
    expect(new Set([cash.id, euros.id, credit.id, affiliate.id]).size).toBe(4)
    await earn(cash, 100n); await earn(euros, 75n); await earn(credit, 30n)
    expect((await balance(cash)).maturedMinor).toBe(100n)
    expect((await balance(euros)).maturedMinor).toBe(75n)
    expect((await balance(credit)).withdrawableMinor).toBe(0n)
    expect((await balance(affiliate)).maturedMinor).toBe(0n)
    expect(await getAccount(db, { accountId: cash.id, ownerRef: 'other' })).toBeNull()
    await expect(getAccountBalance(db, { accountId: cash.id, ownerRef: 'other' })).rejects.toMatchObject({ code: 'ACCOUNT_NOT_FOUND' })
    expect(Object.keys(cash).sort()).toEqual(['createdAt', 'currency', 'id', 'kind', 'ownerRef', 'purpose', 'status'])
  })

  it('reopens idempotently, rejects a changed kind and preserves legacy balances through repeated migrations', async () => {
    const account = await open()
    const again = await open('cash', account.currency, account.ownerRef, account.purpose)
    expect(again.id).toBe(account.id)
    await expect(open('credit', account.currency, account.ownerRef, account.purpose)).rejects.toMatchObject({ code: 'ACCOUNT_CONFLICT' })
    await db.insert(walletBalances).values({ ownerId: 'legacy:no-currency', balance: 123n })
    await pushAccountsSchema(db); await pushAccountsSchema(db)
    const [legacy] = await db.select().from(walletBalances).where(eq(walletBalances.ownerId, 'legacy:no-currency'))
    expect(legacy?.balance).toBe(123n)
    expect((await balance(account)).maturedMinor).toBe(0n)
  })


  it('enforces the same financial cap and source constraints in SQL and ORM metadata', async () => {
    for (const table of [ledgerAccounts, accountCredits, accountReservations, accountReversals, accountRestorations]) {
      const config = getTableConfig(table)
      const result = await db.execute(sql`SELECT conname FROM pg_constraint WHERE conrelid = ${config.name}::regclass AND contype = 'c'`)
      const names = new Set(result.map(row => row.conname))
      for (const check of config.checks) expect(names.has(check.name)).toBe(true)
    }
    const account = await open(); const other = await open(); const credit = await earn(account)
    const refund = await db.transaction(tx => reverseAccountCredit(tx, { ...target(account), creditId: credit.id, operationId: 'schema-refund', amountMinor: 10n, currency: 'USD' }))
    await expect(db.update(accountCredits).set({ reversedMinor: 101n }).where(eq(accountCredits.id, credit.id))).rejects.toBeDefined()
    await expect(db.update(accountReversals).set({ accountId: other.id }).where(eq(accountReversals.id, refund.id))).rejects.toBeDefined()
    const reserved = await reserve(account, 20n)
    await expect(db.update(accountReservations).set({ restoredMinor: 21n }).where(eq(accountReservations.id, reserved.id))).rejects.toBeDefined()
    await expect(db.update(accountReservations).set({ state: 'released' }).where(eq(accountReservations.id, reserved.id))).rejects.toBeDefined()
    expect((await balance(account)).maturedMinor).toBe(70n)
  })

  it('rejects malformed input and unauthentic transaction handles before writes', async () => {
    await expect(open('cash', 'usd')).rejects.toMatchObject({ code: 'ACCOUNT_INVALID_INPUT' })
    await expect(open('cash', 'USD', '   ')).rejects.toMatchObject({ code: 'ACCOUNT_INVALID_INPUT' })
    await expect(open('cash', 'USD', '\ud800')).rejects.toMatchObject({ code: 'ACCOUNT_INVALID_INPUT' })
    await expect(openAccount(db as never, { ownerRef: 'wrong', purpose: 'seller', currency: 'USD', kind: 'cash' })).rejects.toMatchObject({ code: 'transaction-capability' })
    expect(isAccountError(new AccountError('ACCOUNT_CONFLICT'))).toBe(true)
    expect(isAccountError({ name: 'AccountError', code: 'ACCOUNT_CONFLICT', message: 'ACCOUNT_CONFLICT' })).toBe(true)
    expect(isAccountError({ name: 'AccountError', code: 'made-up' })).toBe(false)
    expect(isAccountError(null)).toBe(false)
  })


  it('refuses to adopt an unrelated existing wallet namespace collision', async () => {
    const fixed = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
    await db.insert(walletBalances).values({ ownerId: `ledger-account:${fixed}`, balance: 7n })
    const random = vi.spyOn(crypto, 'randomUUID').mockReturnValue(fixed)
    try {
      await expect(open('cash', 'USD', 'collision-owner')).rejects.toMatchObject({ code: 'ACCOUNT_CONFLICT' })
      expect(await db.select().from(ledgerAccounts).where(eq(ledgerAccounts.id, fixed))).toEqual([])
    } finally { random.mockRestore() }
  })

  it('rejects every unbounded or unsupported public input without a partial grant', async () => {
    await expect(open('cash', 'USD', 'x'.repeat(513))).rejects.toMatchObject({ code: 'ACCOUNT_INVALID_INPUT' })
    await expect(open('cash', 'USD', 'owner', 'x'.repeat(81))).rejects.toMatchObject({ code: 'ACCOUNT_INVALID_INPUT' })
    const account = await open()
    const base = earnInput(account)
    for (const patch of [
      { operationId: 'x'.repeat(201) }, { sourceId: 'x'.repeat(201) },
      { sourceType: 'a b' }, { matureAt: new Date(Number.NaN) },
      { withdrawableAt: undefined }, { matureAt: new Date('+010000-01-01T00:00:00.000Z') },
    ]) {
      await expect(db.transaction(tx => creditAccount(tx, { ...base, ...patch } as CreditAccountInput))).rejects.toMatchObject({ code: 'ACCOUNT_INVALID_INPUT' })
    }
    for (const limit of [0, -1, 1.5, 257, Number.NaN]) {
      await expect(db.transaction(tx => matureAccountCredits(tx, target(account), limit))).rejects.toMatchObject({ code: 'ACCOUNT_INVALID_INPUT' })
    }
    expect((await balance(account)).lifetimeEarnedMinor).toBe(0n)
    const unicode = await open('credit', 'JPY', 'customer:😀', 'referral')
    expect(unicode.ownerRef).toBe('customer:😀')
    await expect(open('cash', unicode.currency, unicode.ownerRef, unicode.purpose)).rejects.toMatchObject({ code: 'ACCOUNT_CONFLICT' })
  })

  it('uses bounded unambiguous keys and normalizes only UUID identity', () => {
    const id = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA'
    expect(buildAccountEntryKey(id, 'credit', id, 'a:b')).toBe(buildAccountEntryKey(id.toLowerCase(), 'credit', id.toLowerCase(), 'a:b'))
    expect(buildAccountEntryKey(id, 'reversal', id, 'a:b')).not.toBe(buildAccountEntryKey(id, 'credit', id, 'a:b'))
    expect(() => buildAccountEntryKey(id, 'credit', id, 'x'.repeat(201))).toThrow(AccountError)
    expect(() => buildAccountEntryKey('not-uuid', 'credit', id, 'one')).toThrow(AccountError)
  })
})

describe('source-linked earnings and reversals', () => {
  it('secaudit-account-exact-replay: preserves bigint, currency, original dates and immutable replay', async () => {
    const account = await open()
    const input = { ...earnInput(account, 9_007_199_254_740_993n), withdrawableAt: null }
    const first = await db.transaction(tx => creditAccount(tx, input))
    await db.transaction(tx => authorizeAccountCredit(tx, target(account), first.id, 'authorizing-event', past))
    const again = await db.transaction(tx => creditAccount(tx, input))
    expect(again.id).toBe(first.id)
    expect(again.originalWithdrawableAt).toBeNull()
    expect(again.withdrawableAt).toEqual(past)
    const [journal] = await db.select().from(ledgerEntries).where(eq(ledgerEntries.id, first.id))
    expect(journal?.currency).toBe('USD'); expect(journal?.delta).toBe(input.amountMinor)
    await expect(db.transaction(tx => creditAccount(tx, { ...input, amountMinor: 1n }))).rejects.toMatchObject({ code: 'ACCOUNT_CONFLICT' })
    await expect(db.transaction(tx => creditAccount(tx, { ...input, currency: 'EUR' }))).rejects.toMatchObject({ code: 'ACCOUNT_CURRENCY_MISMATCH' })
    expect((await balance(account)).lifetimeEarnedMinor).toBe(input.amountMinor)
  })

  it('secaudit-account-pending-reversal: reduces pending once and matures only net original principal', async () => {
    const account = await open()
    const input = { ...earnInput(account), matureAt: future }
    const credit = await db.transaction(tx => creditAccount(tx, input))
    const refund = { ...target(account), creditId: credit.id, operationId: 'refund-one', amountMinor: 40n, currency: account.currency }
    const reversal = await db.transaction(tx => reverseAccountCredit(tx, refund))
    expect((await db.transaction(tx => reverseAccountCredit(tx, refund))).id).toBe(reversal.id)
    expect((await balance(account)).pendingMinor).toBe(60n)
    await db.update(ledgerEntryVesting).set({ matureAt: past }).where(eq(ledgerEntryVesting.entryId, credit.id))
    expect(await db.transaction(tx => matureAccountCredits(tx, target(account), 10))).toEqual({ processed: 1, remainingDue: false })
    expect(await db.transaction(tx => matureAccountCredits(tx, target(account), 10))).toEqual({ processed: 0, remainingDue: false })
    expect(await balance(account)).toMatchObject({ pendingMinor: 0n, maturedMinor: 60n, withdrawableMinor: 60n, lifetimeEarnedMinor: 100n })
    await expect(db.transaction(tx => reverseAccountCredit(tx, { ...refund, operationId: 'too-much', amountMinor: 61n }))).rejects.toMatchObject({ code: 'ACCOUNT_REVERSAL_EXCEEDS_CREDIT' })
  })

  it('matures a fully reversed pending earn as zero and reports bounded remaining work honestly', async () => {
    const account = await open()
    const first = await db.transaction(tx => creditAccount(tx, { ...earnInput(account), matureAt: future }))
    const second = await db.transaction(tx => creditAccount(tx, { ...earnInput(account, 25n), matureAt: future }))
    await db.transaction(tx => reverseAccountCredit(tx, { ...target(account), creditId: first.id, operationId: 'full-refund', amountMinor: 100n, currency: 'USD' }))
    for (const credit of [first, second]) await db.update(ledgerEntryVesting).set({ matureAt: past }).where(eq(ledgerEntryVesting.entryId, credit.id))
    expect(await db.transaction(tx => matureAccountCredits(tx, target(account), 1))).toEqual({ processed: 1, remainingDue: true })
    expect(await db.transaction(tx => matureAccountCredits(tx, target(account), 1))).toEqual({ processed: 1, remainingDue: false })
    expect(await balance(account)).toMatchObject({ pendingMinor: 0n, maturedMinor: 25n, lifetimeEarnedMinor: 125n })
  })

  it('secaudit-account-refund-debt: carries spent-principal debt and repays it from later earnings', async () => {
    const account = await open()
    const credit = await earn(account)
    const spent = await reserve(account, 80n, 'purchase')
    await db.transaction(tx => consumeAccountReservation(tx, target(account), spent.id))
    await db.transaction(tx => reverseAccountCredit(tx, { ...target(account), creditId: credit.id, operationId: 'refund', amountMinor: 60n, currency: 'USD' }))
    expect(await balance(account)).toMatchObject({ maturedMinor: 0n, carriedDebtMinor: 40n })
    await earn(account, 50n)
    expect(await balance(account)).toMatchObject({ maturedMinor: 10n, carriedDebtMinor: 0n, lifetimeEarnedMinor: 150n })
  })


  it('copies financial inputs and mutable dates at invocation before awaited locks', async () => {
    const account = await open()
    const input = { ...earnInput(account), matureAt: new Date(past), withdrawableAt: new Date(past) }
    const credit = await db.transaction(async tx => {
      const pending = creditAccount(tx, input)
      input.amountMinor = 1n
      input.currency = 'EUR'
      input.matureAt.setUTCFullYear(2090)
      input.withdrawableAt.setUTCFullYear(2090)
      return pending
    })
    expect(credit).toMatchObject({ amountMinor: 100n, currency: 'USD', matureAt: past, originalWithdrawableAt: past })
    expect((await balance(account)).maturedMinor).toBe(100n)
  })

  it('rejects the same reversal operation rebound to a different credit', async () => {
    const account = await open(); const first = await earn(account); const second = await earn(account)
    const input = { ...target(account), creditId: first.id, operationId: 'same-refund', amountMinor: 10n, currency: 'USD' }
    await db.transaction(tx => reverseAccountCredit(tx, input))
    await expect(db.transaction(tx => reverseAccountCredit(tx, { ...input, creditId: second.id }))).rejects.toMatchObject({ code: 'ACCOUNT_CONFLICT' })
    expect((await balance(account)).maturedMinor).toBe(190n)
  })

  it('rejects negative, numeric and over-capacity money without creating a partial earn', async () => {
    const account = await open()
    for (const amountMinor of [0n, -1n, MAX + 1n, 1 as never]) {
      await expect(db.transaction(tx => creditAccount(tx, { ...earnInput(account), amountMinor }))).rejects.toMatchObject({ code: 'ACCOUNT_INVALID_INPUT' })
    }
    await earn(account, MAX)
    await expect(earn(account, 1n)).rejects.toMatchObject({ code: 'ACCOUNT_CAPACITY' })
    expect((await balance(account)).lifetimeEarnedMinor).toBe(MAX)
  })

  it('never treats a journal key without matching metadata as a successful replay', async () => {
    const account = await open()
    const input = earnInput(account)
    await db.insert(ledgerEntries).values({ delta: 1n, currency: 'USD', reason: 'corrupt-fixture', idempotencyKey: buildAccountEntryKey(account.id, 'credit', account.id, input.operationId) })
    await expect(db.transaction(tx => creditAccount(tx, input))).rejects.toMatchObject({ code: 'ACCOUNT_INVARIANT' })
    expect((await balance(account)).lifetimeEarnedMinor).toBe(0n)
  })
})

describe('reservations and eligibility', () => {
  it('secaudit-account-credit-no-cashout: store credit funds purchases, never payouts', async () => {
    const account = await open('credit')
    await earn(account)
    await expect(reserve(account, 10n, 'payout')).rejects.toMatchObject({ code: 'ACCOUNT_CREDIT_CASHOUT' })
    const reservation = await reserve(account, 70n, 'purchase')
    expect((await balance(account)).maturedMinor).toBe(30n)
    const consumed = await db.transaction(tx => consumeAccountReservation(tx, target(account), reservation.id))
    expect(consumed.state).toBe('consumed')
    expect(await db.transaction(tx => consumeAccountReservation(tx, target(account), reservation.id))).toEqual(consumed)
    await expect(reserve(account, 31n, 'purchase')).rejects.toMatchObject({ code: 'ACCOUNT_INSUFFICIENT_FUNDS' })
  })

  it('reserves once and rejects changed-use or changed-amount replay', async () => {
    const account = await open(); await earn(account)
    const input = { ...target(account), operationId: 'same', amountMinor: 40n, currency: 'USD', use: 'payout' as const }
    const first = await db.transaction(tx => reserveAccountFunds(tx, input))
    expect((await db.transaction(tx => reserveAccountFunds(tx, input))).id).toBe(first.id)
    await expect(db.transaction(tx => reserveAccountFunds(tx, { ...input, use: 'purchase' }))).rejects.toMatchObject({ code: 'ACCOUNT_CONFLICT' })
    await expect(db.transaction(tx => reserveAccountFunds(tx, { ...input, amountMinor: 41n }))).rejects.toMatchObject({ code: 'ACCOUNT_CONFLICT' })
    expect((await balance(account)).maturedMinor).toBe(60n)
  })

  it('restores only original principal, offsets debt and never inflates lifetime earned', async () => {
    const account = await open(); const credit = await earn(account)
    const reservation = await reserve(account)
    await db.transaction(tx => reverseAccountCredit(tx, { ...target(account), creditId: credit.id, operationId: 'refund-half', amountMinor: 50n, currency: 'USD' }))
    const input = { ...target(account), reservationId: reservation.id, operationId: 'restore-half', amountMinor: 60n, currency: 'USD' }
    const first = await db.transaction(tx => restoreAccountFunds(tx, input))
    expect((await db.transaction(tx => restoreAccountFunds(tx, input))).id).toBe(first.id)
    expect(await balance(account)).toMatchObject({ maturedMinor: 10n, carriedDebtMinor: 0n, lifetimeEarnedMinor: 100n })
    await expect(db.transaction(tx => restoreAccountFunds(tx, { ...input, operationId: 'over', amountMinor: 41n }))).rejects.toMatchObject({ code: 'ACCOUNT_RESTORE_EXCEEDS_RESERVATION' })
    await db.transaction(tx => restoreAccountFunds(tx, { ...input, operationId: 'rest', amountMinor: 40n }))
    expect((await balance(account)).maturedMinor).toBe(50n)
    await expect(db.transaction(tx => consumeAccountReservation(tx, target(account), reservation.id))).rejects.toMatchObject({ code: 'ACCOUNT_INVALID_RESERVATION' })
  })

  it('secaudit-account-payout-recheck: a clamped balance cannot hide a deficit against reserved funds', async () => {
    const account = await open(); const credit = await earn(account)
    const reservation = await reserve(account)
    await db.transaction(tx => creditAccount(tx, { ...earnInput(account, 50n), withdrawableAt: null }))
    // Unapproved principal absorbs the refund, so debt alone cannot detect the deficit.
    await db.transaction(tx => reverseAccountCredit(tx, { ...target(account), creditId: credit.id, operationId: 'refund', amountMinor: 50n, currency: 'USD' }))
    expect((await balance(account)).carriedDebtMinor).toBe(0n)
    await expect(db.transaction(tx => assertAccountPayoutReady(tx, target(account), reservation.id))).rejects.toMatchObject({ code: 'ACCOUNT_FUNDS_CHANGED' })
    await earn(account, 50n)
    expect((await db.transaction(tx => assertAccountPayoutReady(tx, target(account), reservation.id))).id).toBe(reservation.id)
    await db.transaction(tx => setAccountStatus(tx, target(account), 'frozen'))
    await expect(db.transaction(tx => assertAccountPayoutReady(tx, target(account), reservation.id))).rejects.toMatchObject({ code: 'ACCOUNT_FROZEN' })
    // A confirmed external success remains recordable after a freeze.
    expect((await db.transaction(tx => consumeAccountReservation(tx, target(account), reservation.id))).state).toBe('consumed')
  })

  it('requires an authorizing event and immutable eligibility date', async () => {
    const account = await open()
    const credit = await db.transaction(tx => creditAccount(tx, { ...earnInput(account), withdrawableAt: null }))
    await expect(reserve(account)).rejects.toMatchObject({ code: 'ACCOUNT_INSUFFICIENT_FUNDS' })
    const authorized = await db.transaction(tx => authorizeAccountCredit(tx, target(account), credit.id, 'event', past))
    expect(authorized.withdrawableAt).toEqual(past)
    expect(await db.transaction(tx => authorizeAccountCredit(tx, target(account), credit.id, 'event', past))).toEqual(authorized)
    await expect(db.transaction(tx => authorizeAccountCredit(tx, target(account), credit.id, 'event', future))).rejects.toMatchObject({ code: 'ACCOUNT_CONFLICT' })
    await expect(db.transaction(tx => authorizeAccountCredit(tx, target(account), credit.id, 'other', future))).rejects.toMatchObject({ code: 'ACCOUNT_CONFLICT' })
    expect((await reserve(account)).amountMinor).toBe(100n)
  })

  it('secaudit-account-cross-owner: every effect verifies account ownership and the source account', async () => {
    const account = await open(); const other = await open(); const credit = await earn(account)
    await expect(db.transaction(tx => reverseAccountCredit(tx, { ...target(other), creditId: credit.id, operationId: 'foreign', amountMinor: 1n, currency: 'USD' }))).rejects.toMatchObject({ code: 'ACCOUNT_NOT_FOUND' })
    await expect(db.transaction(tx => setAccountStatus(tx, { accountId: account.id, ownerRef: other.ownerRef }, 'frozen'))).rejects.toMatchObject({ code: 'ACCOUNT_NOT_FOUND' })
    await expect(db.transaction(tx => reserveAccountFunds(tx, { ...target(account), ownerRef: other.ownerRef, operationId: 'foreign', amountMinor: 1n, currency: 'USD', use: 'purchase' }))).rejects.toMatchObject({ code: 'ACCOUNT_NOT_FOUND' })
    expect((await balance(account)).maturedMinor).toBe(100n)
  })

  it('secaudit-account-rollback: a caught late database failure cannot commit a preceding credit', async () => {
    const account = await open()
    await db.execute(sql`CREATE FUNCTION account_fail_credit() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'synthetic account metadata failure'; END $$ LANGUAGE plpgsql`)
    await db.execute(sql`CREATE TRIGGER account_fail_credit BEFORE INSERT ON ledger_account_credit FOR EACH ROW EXECUTE FUNCTION account_fail_credit()`)
    try {
      await expect(db.transaction(async tx => {
        try { await creditAccount(tx, earnInput(account)) } catch { /* outer callback must still not commit partial money */ }
      })).rejects.toBeDefined()
      expect((await balance(account)).lifetimeEarnedMinor).toBe(0n)
      expect(await db.select().from(accountCredits).where(eq(accountCredits.accountId, account.id))).toEqual([])
    } finally {
      await db.execute(sql`DROP TRIGGER account_fail_credit ON ledger_account_credit`)
      await db.execute(sql`DROP FUNCTION account_fail_credit()`)
    }
  })
})
