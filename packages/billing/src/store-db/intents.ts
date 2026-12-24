import { and, desc, eq, isNull, lt, or, sql, type SQL } from 'drizzle-orm'
import { InvalidRequestError } from '../errors.js'
import { reconcileCharge, type IntentStore, type LedgerDeps, type ResolveChargeOutcome } from '../index.js'
import { before, now } from './clock.js'
import type { StoreDatabase } from './database.js'
import { chargeIntents, type BillingSchema } from './schema.js'

const { chargeKey: key, status, providerRef, claimedAt, checkedAt } = chargeIntents
const isOpen = sql`${status} NOT IN ('settled', 'failed')`
/** The ones that nobody looked at come first, the newest before the others. So a charge that just crashed never waits for old ones. */
const inTurn = [sql`${checkedAt} NULLS FIRST`, desc(claimedAt)]

export type DbIntentStore = IntentStore & {
  /**
   * Closes a charge that can't be paid any more, because the provider clearly said so. Its key never charges again: use a new one.
   * A charge that is settled stays settled.
   */
  markIntentFailed(chargeKey: string): Promise<void>
  /** Up to `limit` charges that are open for longer than this. For a timer, use `reconcileOpenCharges`. */
  listUnsettledIntents(olderThanMs: number, options?: { limit?: number }): ReturnType<IntentStore['listUnsettledIntents']>
}

/** Saves each charge for `settleCharge` before the provider hears of it, so that a crash neither loses nor repeats one. */
export function dbIntents<S extends BillingSchema>(db: StoreDatabase<S>): DbIntentStore {
  const update = async (chargeKey: string, set: { providerRef: SQL } | { status: 'settled' | SQL }) => {
    const found = await db.update(chargeIntents).set(set).where(eq(key, chargeKey)).returning({ key })
    if (found.length === 0) throw new InvalidRequestError(`No charge was saved under ${chargeKey}`, { field: 'chargeKey' })
  }

  return {
    async claimIntent(chargeKey, { amount, currency }) {
      const won = await db
        .insert(chargeIntents)
        .values({ chargeKey, amount, currency, status: 'pending', claimedAt: now })
        .onConflictDoNothing({ target: key })
        .returning({ key })
      if (won.length > 0) return 'won'
      const [intent] = await db.select().from(chargeIntents).where(eq(key, chargeKey))
      if (!intent) return 'pending'
      // Your table may have a status that isn't ours. Such a charge is open.
      const known = intent.status === 'settled' || intent.status === 'failed' ? intent.status : 'pending'
      // With what was asked for, settleCharge and settleSavedCharge notice a request for another amount.
      return { status: known, amount: intent.amount, currency: intent.currency, providerRef: intent.providerRef }
    },
    // Two calls can start a charge each when the provider has forgotten the key. The first one counts.
    recordProviderRef: (chargeKey, ref) => update(chargeKey, { providerRef: sql`coalesce(${providerRef}, ${ref})` }),
    markIntentSettled: (chargeKey) => update(chargeKey, { status: 'settled' }),
    markIntentFailed: (chargeKey) => update(chargeKey, { status: sql`CASE WHEN ${status} = 'settled' THEN 'settled' ELSE 'failed' END` }),
    async listUnsettledIntents(olderThanMs, { limit = 1000 } = {}) {
      const open = await db.select().from(chargeIntents).where(and(isOpen, lt(claimedAt, before(olderThanMs)))).orderBy(...inTurn).limit(limit)
      return open.map(({ chargeKey, providerRef, amount, currency }) => ({ chargeKey, amount, currency, ...(providerRef === null ? {} : { providerRef }) }))
    },
  }
}

export type OpenCharge = { chargeKey: string; amount: bigint; currency: string; providerRef?: string; openSince: Date }

export type ReconcileOpenChargesDeps<S extends BillingSchema> = {
  db: StoreDatabase<S>
  ledger: LedgerDeps['ledger']
  /**
   * Asks the provider how the charge ended. `'failed'` closes it for good, so say that only when nobody can pay it any more. On null
   * it stays open.
   */
  resolveChargeOutcome: (charge: OpenCharge) => Promise<Awaited<ReturnType<ResolveChargeOutcome>> | 'failed'>
  /** A charge that threw stays open, and the others get their turn. The default is `console.error`. */
  onError?: (error: unknown, charge: OpenCharge) => void | Promise<void>
}

/**
 * Run it every few minutes. It books charges that were paid but not saved, and closes the ones that failed. It takes up to `limit`,
 * one at a time: first the ones it never looked at, then the ones it looked at longest ago. A charge that is open for more than
 * four hours gets its turn once an hour. It returns how many it took.
 */
export async function reconcileOpenCharges<S extends BillingSchema>(
  { db, ledger, resolveChargeOutcome, onError = (error, { chargeKey }) => console.error(`Charge ${chargeKey} is still open`, error) }: ReconcileOpenChargesDeps<S>,
  { olderThanMs = 5 * 60_000, limit = 100 }: { olderThanMs?: number; limit?: number } = {},
): Promise<number> {
  const intentStore = dbIntents(db)
  let taken = 0
  for (; taken < limit; taken += 1) {
    const charge = await takeOpenCharge(db, olderThanMs)
    if (!charge) break
    try {
      const outcome = await resolveChargeOutcome(charge)
      if (outcome === 'failed') await intentStore.markIntentFailed(charge.chargeKey)
      else {
        if (outcome?.settled) {
          // What was paid, and not what was asked for. `settleCharge` repeats it, and notices a request for another amount.
          const { amount, currency, providerRef } = outcome
          await db.update(chargeIntents).set({ amount, currency, providerRef }).where(eq(key, charge.chargeKey))
        }
        await reconcileCharge(charge.chargeKey, { intentStore, ledger, resolveChargeOutcome: async () => outcome })
      }
    } catch (error) {
      await onError(error, charge)
    }
  }
  return taken
}

/** Two timers at once take different charges. One that is cut off has taken no charge that it did not get to. */
async function takeOpenCharge<S extends BillingSchema>(db: StoreDatabase<S>, olderThanMs: number): Promise<OpenCharge | undefined> {
  const pause = sql`CASE WHEN ${claimedAt} < now() - interval '4 hours' THEN interval '1 hour' ELSE interval '4 minutes' END`
  const next = db.select({ key }).from(chargeIntents)
    .where(and(isOpen, lt(claimedAt, before(olderThanMs)), or(isNull(checkedAt), lt(checkedAt, sql`now() - ${pause}`))))
    .orderBy(...inTurn).limit(1).for('update', { skipLocked: true })
  const [charge] = await db.update(chargeIntents).set({ checkedAt: now }).where(eq(key, next)).returning()
  if (!charge) return undefined
  const { chargeKey, amount, currency, providerRef, claimedAt: openSince } = charge
  return { chargeKey, amount, currency, openSince, ...(providerRef === null ? {} : { providerRef }) }
}
