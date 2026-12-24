import type { Querier, Schema } from '@openprim/db'
import { supportsPostgresTransactions } from '@openprim/db/locking'
import { and, eq, gte, inArray, or, sql } from 'drizzle-orm'
import { LedgerIsolationError, LedgerTransactionError } from './errors.js'
import { ledgerEntries } from './schema.js'
import type { LedgerSchema } from './schema.js'
import type { AppendEntryInput, AppendEntryResult, Ledger, SameEntry } from './types.js'

/** Saves an entry, once per key. A client that can't do transactions throws `LedgerTransactionError`. */
export async function appendEntry<S extends LedgerSchema>(
  tx: Querier<S>,
  input: AppendEntryInput,
): Promise<AppendEntryResult> {
  if (!supportsPostgresTransactions(tx)) throw new LedgerTransactionError()
  const { sameAs } = input
  if (!sameAs) return insertEntry(tx, input)

  const saved = { inserted: false, id: null }

  // On its own, this reads what others have saved, whatever level the database is set to. Inside a transaction its level stays.
  return tx.transaction(async (scoped) => {
    // The unique key can't stop two callers that use different keys, so the second one waits here and then finds the entry.
    await scoped.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`ledger:${sameAs.id}`}, 0))`)
    if (await isSaved(scoped, sameAs, input.delta)) return saved
    if (!(await seesNewEntries(scoped))) await refuseHiddenEntry(scoped, input, sameAs)
    return insertEntry(scoped, input)
  }, { isolationLevel: 'read committed' })
}

/**
 * The ledger in this database, as one value: `@openprim/billing` books payments and refunds with it. Pass a transaction, and what it
 * books is saved together with your own changes, or not at all.
 */
export function dbLedger<S extends Schema>(db: Querier<S>): Ledger {
  // Now, and not at the first entry: then a buyer would have paid already.
  if (!supportsPostgresTransactions(db)) throw new LedgerTransactionError()
  // Your client can know other tables than the ledger's, and each package names only its own.
  return { append: (entry) => appendEntry(db as unknown as Querier<LedgerSchema>, entry) }
}

async function insertEntry<S extends LedgerSchema>(tx: Querier<S>, input: AppendEntryInput): Promise<AppendEntryResult> {
  const rows = await tx
    .insert(ledgerEntries)
    .values({
      delta: input.delta,
      currency: input.currency ?? null,
      reason: input.reason,
      ref: input.sameAs ? { ...input.ref, sameAs: input.sameAs.id } : input.ref ?? null,
      idempotencyKey: input.key,
    })
    .onConflictDoNothing({ target: ledgerEntries.idempotencyKey })
    .returning({ id: ledgerEntries.id })

  if (rows[0]) return { inserted: true, id: rows[0].id }
  if (!input.returnExisting) return { inserted: false, id: null }
  const [taken] = await tx.select({ ref: ledgerEntries.ref }).from(ledgerEntries).where(eq(ledgerEntries.idempotencyKey, input.key)).limit(1)
  return { inserted: false, id: null, existing: taken?.ref ?? null }
}

async function seesNewEntries<S extends LedgerSchema>(tx: Querier<S>): Promise<boolean> {
  const result: unknown = await tx.execute(sql`SELECT current_setting('transaction_isolation') AS level`)
  const rows = (Array.isArray(result) ? result : (result as { rows: unknown[] }).rows) as { level: string }[]
  return rows[0]?.level === 'read committed' || rows[0]?.level === 'read uncommitted'
}

/**
 * At "repeatable read" and "serializable", a transaction doesn't see an entry that was saved after it began. Postgres still knows
 * its key: saving under it fails with a serialization error (40001). So this tries the other keys, and undoes that.
 */
async function refuseHiddenEntry<S extends LedgerSchema>(tx: Querier<S>, input: AppendEntryInput, { keys, search }: SameEntry): Promise<void> {
  if (search) throw new LedgerIsolationError()
  await tx.execute(sql`SAVEPOINT other_keys`)
  for (const key of keys) await insertEntry(tx, { ...input, key })
  await tx.execute(sql`ROLLBACK TO SAVEPOINT other_keys`)
}

async function isSaved<S extends LedgerSchema>(tx: Querier<S>, { id, keys, search, since }: SameEntry, delta: bigint): Promise<boolean> {
  const key = ledgerEntries.idempotencyKey
  const rows = await tx
    .select({ id: ledgerEntries.id })
    .from(ledgerEntries)
    .where(and(
      eq(ledgerEntries.delta, delta),
      since && gte(ledgerEntries.createdAt, since),
      // Earlier versions didn't save which entry it is.
      sql`coalesce(${ledgerEntries.ref} ->> 'sameAs', ${id}) = ${id}`,
      or(
        inArray(key, [...keys]),
        search && sql`(starts_with(${key}, ${search.start}) AND right(${key}, ${search.end.length}) = ${search.end})`,
      ),
    ))
    .limit(1)
  return rows.length > 0
}
