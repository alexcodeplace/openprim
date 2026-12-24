export class InsufficientBalanceError extends Error {
  get publicError() { return { code: 'INSUFFICIENT_BALANCE', status: 409 } }
  override readonly name = 'InsufficientBalanceError'
  readonly code = 'INSUFFICIENT_BALANCE' as const
  readonly _ledgerError = 'InsufficientBalanceError' as const

  constructor() {
    super('INSUFFICIENT_BALANCE')
  }
}

export function isInsufficientBalanceError(e: unknown): e is InsufficientBalanceError {
  return (
    typeof e === 'object' &&
    e !== null &&
    (e as { _ledgerError?: unknown })._ledgerError === 'InsufficientBalanceError'
  )
}

/**
 * The entry may be in the ledger under a key that the caller doesn't know, and this transaction can't see new entries. Nothing was
 * saved. Save it outside the transaction or at "read committed", or name all of its keys.
 */
export class LedgerIsolationError extends Error {
  override readonly name = 'LedgerIsolationError'
  readonly code = 'LEDGER_ISOLATION' as const
  readonly _ledgerError = 'LedgerIsolationError' as const

  constructor() {
    super('This entry may be saved under a key that is not known here, and a transaction above "read committed" can not see that')
  }
}

export function isLedgerIsolationError(e: unknown): e is LedgerIsolationError {
  return (
    typeof e === 'object' &&
    e !== null &&
    (e as { _ledgerError?: unknown })._ledgerError === 'LedgerIsolationError'
  )
}

/** This client can't do transactions, such as Drizzle's own one for Neon over HTTP. Nothing was saved. */
export class LedgerTransactionError extends Error {
  override readonly name = 'LedgerTransactionError'
  readonly code = 'LEDGER_TRANSACTION' as const
  readonly _ledgerError = 'LedgerTransactionError' as const

  constructor() {
    super("The ledger needs a database client that can do transactions, because without them two callers at once could book the same entry twice. For Neon, use `neon(url, schema)` from @openprim/db/neon. For another Drizzle client that can do transactions, use `fromDrizzle(db)` from @openprim/db.")
  }
}

export function isLedgerTransactionError(e: unknown): e is LedgerTransactionError {
  return (
    typeof e === 'object' &&
    e !== null &&
    (e as { _ledgerError?: unknown })._ledgerError === 'LedgerTransactionError'
  )
}

export class VestingInvariantError extends Error {
  readonly code = 'VESTING_INVARIANT' as const
  readonly _ledgerError = 'VestingInvariantError' as const

  constructor(message: string) {
    super(message)
    this.name = 'VestingInvariantError'
  }
}

export function isVestingInvariantError(e: unknown): e is VestingInvariantError {
  return (
    typeof e === 'object' &&
    e !== null &&
    (e as { _ledgerError?: unknown })._ledgerError === 'VestingInvariantError'
  )
}
