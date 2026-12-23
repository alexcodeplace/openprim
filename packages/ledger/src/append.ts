import type { Querier } from '@openprim/db'
import { supportsPostgresTransactions } from '@openprim/db/locking'
import { and, eq, inArray, or, sql } from 'drizzle-orm'
import { ledgerEntries } from './schema.js'
import type { LedgerSchema } from './schema.js'
import type { AppendEntryInput, AppendEntryResult, SameEntry } from './types.js'

export async function appendEntry<S extends LedgerSchema>(
  tx: Querier<S>,
  input: AppendEntryInput,
): Promise<AppendEntryResult> {
  const { sameAs } = input
  if (!sameAs) return insertEntry(tx, input)

  const insertNew = async (q: Querier<S>) =>
    (await isSaved(q, sameAs, input.delta)) ? { inserted: false, id: null } : insertEntry(q, input)
  if (!supportsPostgresTransactions(tx)) return insertNew(tx)
  return tx.transaction(async (scoped) => {
    // The unique key can't stop two callers that use different keys, so the second one waits here and then finds the entry.
    await scoped.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`ledger:${sameAs.id}`}, 0))`)
    return insertNew(scoped)
  })
}

async function insertEntry<S extends LedgerSchema>(tx: Querier<S>, input: AppendEntryInput): Promise<AppendEntryResult> {
  const rows = await tx
    .insert(ledgerEntries)
    .values({
      delta: input.delta,
      currency: input.currency ?? null,
      reason: input.reason,
      ref: input.ref ?? null,
      idempotencyKey: input.key,
    })
    .onConflictDoNothing({ target: ledgerEntries.idempotencyKey })
    .returning({ id: ledgerEntries.id })

  return { inserted: rows.length > 0, id: rows[0]?.id ?? null }
}

async function isSaved<S extends LedgerSchema>(tx: Querier<S>, { keys, search }: SameEntry, delta: bigint): Promise<boolean> {
  const key = ledgerEntries.idempotencyKey
  const rows = await tx
    .select({ id: ledgerEntries.id })
    .from(ledgerEntries)
    .where(and(
      eq(ledgerEntries.delta, delta),
      or(
        inArray(key, [...keys]),
        search && sql`(starts_with(${key}, ${search.start}) AND right(${key}, ${search.end.length}) = ${search.end})`,
      ),
    ))
    .limit(1)
  return rows.length > 0
}
