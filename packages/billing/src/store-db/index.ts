import type { Database } from '@openprim/db'
import { and, asc, eq, isNull, lt, or, sql } from 'drizzle-orm'
import { InvalidRequestError } from '../errors.js'
import type { DedupStore, IntentStore } from '../index.js'
import { chargeIntents, webhookEvents, type BillingSchema } from './schema.js'

export { pushSchema } from './migrate.js'
export { billingSchema, chargeIntents, webhookEvents, type BillingSchema } from './schema.js'

/**
 * Your database, not a transaction. What these stores save has to stay when the work after it fails, and a transaction would
 * undo it.
 */
export type StoreDatabase<S extends BillingSchema = BillingSchema> = Database<S> & { readonly $platformTransaction?: never }

const now = sql`now()`
/** By the clock of the database, because servers disagree about the time. */
const before = (ms: number) => sql`now() - ${ms} * interval '1 millisecond'`

/** Remembers webhook events for `ingestWebhook`, so that none runs twice. */
export function dbWebhookEvents<S extends BillingSchema>(
  db: StoreDatabase<S>,
  /** After this time, an event that was never finished may run again. It has to be longer than your `dispatch` ever takes. */
  { claimMs = 5 * 60_000 }: { claimMs?: number } = {},
): Required<DedupStore> {
  if (!Number.isInteger(claimMs) || claimMs <= 0) throw new InvalidRequestError('claimMs must be a positive integer', { field: 'claimMs' })
  const { eventId: id, claimedAt, claimToken: token, processedAt } = webhookEvents

  return {
    async claim(eventId, claimToken) {
      const claim = { claimedAt: now, claimToken }
      const won = await db
        .insert(webhookEvents)
        .values({ eventId, ...claim })
        .onConflictDoUpdate({
          target: id,
          set: claim,
          setWhere: and(isNull(processedAt), or(isNull(claimedAt), lt(claimedAt, before(claimMs)))),
        })
        .returning({ id })
      if (won.length > 0) return 'won'
      const [event] = await db.select({ processedAt }).from(webhookEvents).where(eq(id, eventId))
      return event?.processedAt ? 'processed' : 'in_flight'
    },
    async markProcessed(eventId) {
      await db.update(webhookEvents).set({ processedAt: now }).where(eq(id, eventId))
    },
    async releaseClaim(eventId, claimToken) {
      await db.update(webhookEvents).set({ claimedAt: null })
        .where(and(eq(id, eventId), eq(token, claimToken), isNull(processedAt)))
    },
  }
}

/** Saves each charge for `settleCharge` before the provider hears of it, so that a crash neither loses nor repeats one. */
export function dbIntents<S extends BillingSchema>(db: StoreDatabase<S>): IntentStore {
  const { chargeKey: key, status, claimedAt } = chargeIntents
  const update = async (chargeKey: string, set: { providerRef: string } | { status: 'settled' }) => {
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
      // 'settled' would tell the caller that the new amount is paid.
      if (intent.amount !== amount || intent.currency !== currency) {
        throw new InvalidRequestError(`${chargeKey} was saved with another amount or currency. Use a new key`, { field: 'chargeKey' })
      }
      return intent.status
    },
    recordProviderRef: (chargeKey, providerRef) => update(chargeKey, { providerRef }),
    markIntentSettled: (chargeKey) => update(chargeKey, { status: 'settled' }),
    async listUnsettledIntents(olderThanMs) {
      const open = await db.select().from(chargeIntents)
        .where(and(eq(status, 'pending'), lt(claimedAt, before(olderThanMs))))
        .orderBy(asc(claimedAt))
      return open.map(({ chargeKey, providerRef, amount, currency }) => ({ chargeKey, amount, currency, ...(providerRef === null ? {} : { providerRef }) }))
    },
  }
}
