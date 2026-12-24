import type { SQL } from 'drizzle-orm'
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core'
import type { Querier, Schema } from '@openprim/db'

export type LedgerRef = Record<string, unknown> | null

export type AppendEntryInput = {
  key: string
  delta: bigint
  currency?: string | null
  reason: string
  ref?: LedgerRef
  /** Set this when another caller may save the same entry under a different key. */
  sameAs?: SameEntry
  /** When `key` is taken, the result has the `ref` of the entry that has it. */
  returnExisting?: boolean
}

/** The other keys of an entry. When it is saved under one of them with the same `delta`, or one of `otherDeltas`, `appendEntry` saves nothing. */
export type SameEntry = {
  /**
   * Names the entry whatever its key is. Callers with the same `id` wait for each other. It is saved as
   * `ref.sameAs`, and an entry that has another one there doesn't count.
   */
  id: string
  keys: readonly string[]
  /**
   * Looks under every key that starts and ends like this, too. Only set it when a key is missing: it reads the whole ledger, and in
   * a transaction above "read committed" it throws `LedgerIsolationError` when it finds nothing.
   */
  search?: { start: string; end: string }
  /** Other amounts that the entry may be saved with, such as from a version that counted in another unit. */
  otherDeltas?: readonly bigint[]
  /** Entries saved before this moment are not the same one. Set it when a key may have been used for an earlier entry. */
  since?: Date
}

export type AppendEntryResult = {
  inserted: boolean
  /** The inserted entry's uuid; null when the key already existed (onConflictDoNothing returned no row). */
  id: string | null
  /** Only with `returnExisting`, and only when `key` was taken: the `ref` of the entry that has it. */
  existing?: LedgerRef
}

/** A ledger that knows its database. `dbLedger` makes one. */
export type Ledger = {
  append(entry: AppendEntryInput): Promise<AppendEntryResult>
}

/** Default module-owned wallet projection (optional — host may ignore). */
export type WalletBalanceTarget = {
  kind: 'wallet'
  ownerId: string
}

/** Host-owned balance column folded onto an existing domain row (column-balance pattern). */
export type ColumnBalanceTarget = {
  kind: 'column'
  table: PgTable
  where: SQL
  balanceColumn: PgColumn
}

export type BalanceTarget = WalletBalanceTarget | ColumnBalanceTarget

export type DebitInput = {
  key: string
  target: BalanceTarget
  amount: bigint
  reason: string
  ref?: LedgerRef
}

export type DebitResult = {
  inserted: boolean
  balance: bigint
}

export type DebitWithReadLock = {
  table: PgTable
  where: SQL
}

export type DebitWithReadInput = {
  key: string
  currency?: string | null
  reason: string
  ref?: LedgerRef
  lock: DebitWithReadLock
}

export type DebitWithReadPlan<S extends Schema = Record<string, never>> = {
  delta: bigint
  apply: (tx: Querier<S>) => Promise<void>
}

export type DebitWithReadFn<S extends Schema, TRow extends Record<string, unknown>> = (
  rows: TRow[],
) => DebitWithReadPlan<S> | Promise<DebitWithReadPlan<S>>

export type DebitWithReadResult = {
  inserted: boolean
  /** The inserted entry's uuid; null when the key already existed. */
  id: string | null
}

export type LedgerEntry = {
  id: string
  delta: bigint
  currency: string | null
  reason: string
  ref: LedgerRef
  idempotencyKey: string
  createdAt: Date
}
