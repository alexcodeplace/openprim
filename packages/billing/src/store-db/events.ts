import { and, eq, isNull, lt, or } from 'drizzle-orm'
import { InvalidRequestError } from '../errors.js'
import type { DedupStore } from '../index.js'
import { before, now } from './clock.js'
import type { StoreDatabase } from './database.js'
import { webhookEvents, type BillingSchema } from './schema.js'

export type WebhookEventsOptions = {
  /**
   * Two webhook addresses need a name each, because Stripe sends an event to both with the same ID. Keep the name: under a new
   * one, events that are finished run again.
   */
  name?: string
  /** After this time, an event that was never finished may run again. It has to be longer than your `dispatch` ever takes. */
  claimMs?: number
}

/** Remembers webhook events for `ingestWebhook`, so that none runs twice. */
export function dbWebhookEvents<S extends BillingSchema>(
  db: StoreDatabase<S>,
  { name, claimMs = 5 * 60_000 }: WebhookEventsOptions = {},
): Required<DedupStore> {
  if (!Number.isInteger(claimMs) || claimMs <= 0) throw new InvalidRequestError('claimMs must be a positive integer', { field: 'claimMs' })
  if (name !== undefined && !/^[A-Za-z0-9_-]+$/.test(name)) throw new InvalidRequestError('name must be letters, digits, - or _', { field: 'name' })
  const { eventId: id, claimedAt, claimToken: token, processedAt } = webhookEvents
  const own = (eventId: string) => name === undefined ? eventId : `${name}:${eventId}`

  return {
    async claim(eventId, claimToken) {
      const claim = { claimedAt: now, claimToken }
      const won = await db
        .insert(webhookEvents)
        .values({ eventId: own(eventId), ...claim })
        .onConflictDoUpdate({
          target: id,
          set: claim,
          setWhere: and(isNull(processedAt), or(isNull(claimedAt), lt(claimedAt, before(claimMs)))),
        })
        .returning({ id })
      if (won.length > 0) return 'won'
      const [event] = await db.select({ processedAt }).from(webhookEvents).where(eq(id, own(eventId)))
      return event?.processedAt ? 'processed' : 'in_flight'
    },
    async markProcessed(eventId) {
      await db.update(webhookEvents).set({ processedAt: now }).where(eq(id, own(eventId)))
    },
    async releaseClaim(eventId, claimToken) {
      await db.update(webhookEvents).set({ claimedAt: null })
        .where(and(eq(id, own(eventId)), eq(token, claimToken), isNull(processedAt)))
    },
  }
}
