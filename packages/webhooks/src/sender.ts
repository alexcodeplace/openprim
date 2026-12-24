import { isD1Client } from '@openprim/db/locking'
import { and, eq, inArray, isNotNull, lt, lte, ne, notInArray, or, sql, type SQL } from 'drizzle-orm'
import { on, type WebhooksDb } from './db.js'
import { WebhookBusyError, WebhookNotFoundError } from './errors.js'
import { toWebhook, type Webhook } from './model.js'
import { post, type DeliveryResult } from './post.js'
import { bodyOf } from './queue.js'
import { webhooksDeliveries as deliveries, webhooksEndpoints as endpoints } from './schema.js'
import { signedHeaders, webhookSecret } from './signature.js'

export interface SenderOptions {
  readonly db: WebhooksDb
  readonly secret: string
  readonly fetch: typeof fetch
  readonly userAgent: string
  readonly timeoutMs: number
  readonly now: () => Date
  readonly onStopped: ((webhook: Webhook) => unknown) | undefined
}

export interface DeliverOptions {
  /** The most requests of this call. */
  tries?: number
  /** No request starts after this time. */
  until?: Date
}

type Delivery = typeof deliveries.$inferSelect

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
/** After this time, a delivery counts as cut off. No request takes that long. */
const LEASE = 2 * MINUTE
const PAUSES = [5, 15, 45, 120, 300, 480, 480].map((minutes) => minutes * MINUTE)
const TRIES = PAUSES.length + 1
/** A Worker has six connections at once. More requests would wait for one while their time runs. */
const SIDE_BY_SIDE = 6
const GONE = 410

/** PostgreSQL has several connections, so two calls can both see that a webhook is free. The unique index lets one of them have it. */
const isTaken = (error: unknown): boolean => typeof error === 'object' && error !== null
  && (('code' in error && error.code === '23505') || ('cause' in error && isTaken(error.cause)))

export function createSender({ db: client, secret, fetch, userAgent, timeoutMs, now, onStopped }: SenderOptions) {
  const db = on(client)
  const isD1 = isD1Client(client)
  const after = (from: Date, ms: number) => new Date(from.getTime() + ms)
  const switchedOn = () => db.select({ id: endpoints.id }).from(endpoints).where(eq(endpoints.state, 'on'))
  const busy = () => db.select({ id: deliveries.endpointId }).from(deliveries).where(eq(deliveries.state, 'sending'))
  /** For a delivery that has not arrived: only a webhook that is on tries again. */
  const waitsIf = (condition?: SQL) => sql`CASE WHEN ${and(condition, inArray(deliveries.endpointId, switchedOn()))} THEN 'waiting' ELSE 'failed' END`

  /** Gives back what was cut off, and ends what waits for a webhook that is not on. */
  async function tidy(): Promise<void> {
    const left = db.select({ id: deliveries.id }).from(deliveries).where(or(
      and(eq(deliveries.state, 'sending'), lte(deliveries.nextAt, now())),
      and(eq(deliveries.state, 'waiting'), notInArray(deliveries.endpointId, switchedOn())),
    ))
    // On PostgreSQL, two calls that change the same rows in another order would wait for each other. What somebody else holds is for the next call.
    await db.update(deliveries).set({ state: waitsIf(lt(deliveries.attempts, TRIES)) })
      .where(inArray(deliveries.id, isD1 ? left : left.for('update', { skipLocked: true })))
  }

  /** One statement, so that nobody else gets the same delivery, or another one of the same webhook. */
  async function take(which: SQL | undefined, attempts: SQL | number): Promise<Delivery | undefined> {
    const at = now()
    try {
      const [delivery] = await db.update(deliveries).set({ state: 'sending', attempts, triedAt: at, nextAt: after(at, LEASE) })
        .where(and(which, notInArray(deliveries.endpointId, busy()))).returning()
      return delivery
    } catch (error) {
      if (isTaken(error)) return undefined
      throw error
    }
  }

  const dueNow = () => and(eq(deliveries.state, 'waiting'), lte(deliveries.nextAt, now()))

  /** The webhooks that are free and have something to send. */
  async function due(): Promise<string[]> {
    const rows = await db.selectDistinct({ id: deliveries.endpointId }).from(deliveries)
      .where(and(dueNow(), inArray(deliveries.endpointId, switchedOn()), notInArray(deliveries.endpointId, busy())))
    return rows.map(({ id }) => id)
  }

  function takeOldest(webhookId: string): Promise<Delivery | undefined> {
    const oldest = db.select({ id: deliveries.id }).from(deliveries).where(and(eq(deliveries.endpointId, webhookId), dueNow())).orderBy(deliveries.id).limit(1)
    return take(and(eq(deliveries.id, sql`${oldest}`), eq(deliveries.state, 'waiting'), inArray(deliveries.endpointId, switchedOn())), sql`${deliveries.attempts} + 1`)
  }

  /** Sends a delivery that this call has taken. Null when somebody removed the webhook meanwhile. */
  async function send({ id, endpointId, eventId, body, attempts, triedAt }: Delivery): Promise<DeliveryResult | null> {
    // Read for every request, so that a new address or a new secret counts at once.
    const [webhook] = await db.select().from(endpoints).where(eq(endpoints.id, endpointId))
    if (!webhook) return null
    const signed = await signedHeaders(await webhookSecret(secret, webhook.id, webhook.secretVersion), eventId, now(), body)
    const result = await post(webhook.url, { 'content-type': 'application/json', 'user-agent': userAgent, ...signed }, body, { fetch, timeoutMs })

    const { ok, status, answer } = result
    const at = now()
    const pause = PAUSES[attempts - 1]
    const settled = await db.update(deliveries).set({
      status,
      answer,
      ...(ok ? { state: 'delivered' as const }
        : status === GONE || pause === undefined ? { state: 'failed' as const }
          : { state: waitsIf(), nextAt: after(at, pause) }),
    }).where(and(
      // Only this try. When it took too long, the delivery belongs to the next one.
      eq(deliveries.id, id), eq(deliveries.state, 'sending'), eq(deliveries.attempts, attempts), eq(deliveries.triedAt, triedAt!),
    )).returning({ id: deliveries.id })
    if (settled.length === 0) return result

    if (ok) await db.update(endpoints).set({ failingSince: null }).where(and(eq(endpoints.id, webhook.id), isNotNull(endpoints.failingSince)))
    else await countFailure(webhook, at, status === GONE)
    return result
  }

  async function countFailure({ id, url }: { id: string; url: string }, at: Date, isGone: boolean): Promise<void> {
    // Not when somebody has just entered another address.
    const same = and(eq(endpoints.id, id), eq(endpoints.url, url))
    const [webhook] = await db.update(endpoints).set({ failingSince: sql`coalesce(${endpoints.failingSince}, ${sql.param(at, endpoints.failingSince)})` })
      .where(same).returning({ failingSince: endpoints.failingSince })
    if (!webhook?.failingSince || (!isGone && at.getTime() - webhook.failingSince.getTime() < DAY)) return
    // Of several calls, one finds it on. That one tells the app.
    const [stopped] = await db.update(endpoints).set({ state: 'stopped' }).where(and(same, eq(endpoints.state, 'on'))).returning()
    if (!stopped) return
    await tidy()
    await onStopped?.(toWebhook(stopped))
  }

  /** Sends what somebody asked for, whether the webhook is on or not. */
  async function sendNow(delivery: Delivery | undefined): Promise<DeliveryResult> {
    if (!delivery) throw new WebhookBusyError()
    const result = await send(delivery)
    if (!result) throw new WebhookNotFoundError()
    return result
  }

  return {
    tidy,

    async deliver({ tries = Infinity, until }: DeliverOptions = {}): Promise<{ tried: number; more: boolean }> {
      await tidy()
      const waiting = await due()
      const errors: unknown[] = []
      let tried = 0
      const serve = async () => {
        while (waiting.length > 0 && tried < tries && !(until && now() >= until)) {
          const id = waiting.shift()!
          // Counted before the first wait, so that the others see it.
          tried += 1
          try {
            const delivery = await takeOldest(id)
            if (!delivery) tried -= 1
            // Back to the end of the line. After a failure it is not in the line any more.
            else if ((await send(delivery))?.ok) waiting.push(id)
          } catch (error) {
            // The others go on.
            errors.push(error)
          }
        }
      }
      await Promise.all(Array.from({ length: SIDE_BY_SIDE }, serve))
      if (errors.length > 0) throw errors[0]
      const left = new Set(waiting)
      return { tried, more: left.size > 0 && (await due()).some((id) => left.has(id)) }
    },

    async nextDue(): Promise<Date | null> {
      const [next] = await db.select({ at: deliveries.nextAt }).from(deliveries).where(or(
        eq(deliveries.state, 'sending'),
        // While another one is on its way, this one can't start.
        and(eq(deliveries.state, 'waiting'), inArray(deliveries.endpointId, switchedOn()), notInArray(deliveries.endpointId, busy())),
      )).orderBy(deliveries.nextAt).limit(1)
      return next?.at ?? null
    },

    /** Sends a delivery again, with all its tries. */
    async resend(which: SQL): Promise<DeliveryResult> {
      const [known] = await db.select({ id: deliveries.id }).from(deliveries).where(which)
      if (!known) throw new WebhookNotFoundError()
      await tidy()
      return sendNow(await take(and(which, ne(deliveries.state, 'sending')), 1))
    },

    async test(webhookId: string): Promise<DeliveryResult> {
      await tidy()
      const at = now()
      const event = { id: `test_${crypto.randomUUID()}`, type: 'webhook.test', timestamp: at, data: {} }
      const [delivery] = await db.insert(deliveries).values({
        endpointId: webhookId, eventId: event.id, event: event.type, body: bodyOf(event).body,
        state: 'sending', attempts: 1, createdAt: at, triedAt: at, nextAt: after(at, LEASE),
      }).onConflictDoNothing().returning()
      return sendNow(delivery)
    },
  }
}
