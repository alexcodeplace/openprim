import { describe, expect, it } from 'vitest'
import { InsufficientBalanceError, isInsufficientBalanceError, isLedgerIsolationError, isLedgerTransactionError, LedgerIsolationError, LedgerTransactionError } from './errors.js'

describe('isInsufficientBalanceError', () => {
  // Structural discriminant, not instanceof: two deduped package copies must
  // still classify each other's errors (repo-wide error-identity convention).
  it('returns true for a real InsufficientBalanceError', () => {
    const e = new InsufficientBalanceError()
    expect(isInsufficientBalanceError(e)).toBe(true)
    expect(e.code).toBe('INSUFFICIENT_BALANCE')
  })

  it('returns false for foreign errors, null, and lookalike discriminants', () => {
    expect(isInsufficientBalanceError(new Error('INSUFFICIENT_BALANCE'))).toBe(false)
    expect(isInsufficientBalanceError(null)).toBe(false)
    expect(isInsufficientBalanceError(undefined)).toBe(false)
    expect(isInsufficientBalanceError({ _ledgerError: 'VestingInvariantError' })).toBe(false)
    expect(isInsufficientBalanceError('InsufficientBalanceError')).toBe(false)
  })
})

describe('isLedgerTransactionError', () => {
  it('knows its own error and no other, and says what to use', () => {
    expect(isLedgerTransactionError(new LedgerTransactionError())).toBe(true)
    expect(isLedgerTransactionError(new LedgerIsolationError())).toBe(false)
    expect(new LedgerTransactionError()).toMatchObject({ code: 'LEDGER_TRANSACTION', message: expect.stringMatching(/neon\(url, schema\).*fromDrizzle\(db\)/) as string })
  })
})

describe('isLedgerIsolationError', () => {
  it('knows its own error and no other', () => {
    expect(isLedgerIsolationError(new LedgerIsolationError())).toBe(true)
    expect(new LedgerIsolationError().code).toBe('LEDGER_ISOLATION')
    for (const other of [new InsufficientBalanceError(), new Error('LEDGER_ISOLATION'), 'LedgerIsolationError', null, undefined]) {
      expect(isLedgerIsolationError(other)).toBe(false)
    }
  })
})
