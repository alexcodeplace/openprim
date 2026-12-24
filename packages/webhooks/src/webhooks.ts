import type { Querier } from '@openprim/db'
import type { PortableQuerier } from '@openprim/db/d1'
import { isD1Client } from '@openprim/db/locking'
import { writeOnce } from '@openprim/db/one-write'
import { assertCan, type Actor } from '@openprim/util/actor'
import { publicUrl } from '@openprim/util/public-address'
import { and, desc, eq, getTableColumns, inArray, isNull, lt, ne, sql, type SQL } from 'drizzle-orm'
import { on, type WebhooksDb } from './db.js'
import { WebhookInputError, WebhookLimitError, WebhookNotFoundError, WebhookTenantError } from './errors.js'
import { toDelivery, toWebhook, type Webhook, type WebhookDelivery } from './model.js'
import type { DeliveryResult } from './post.js'
import { queueWrite, type WebhookEvent } from './queue.js'
import { webhooksDeliveries as deliveries, webhooksEndpoints as endpoints, type WebhooksSchema } from './schema.js'
import { createSender, type DeliverOptions } from './sender.js'
import { webhookSecret } from './signature.js'

export interface WebhooksOptions<Event extends string = string, S extends Record<string, unknown> = WebhooksSchema> {
  /** Your Postgres client, or a D1 client. It can know the other tables of your app, too. */
  db: PortableQuerier<S>
  /** At least 32 characters. The secret of every webhook is made from it, so a new one gives all of them a new secret. */
  secret: string
  /**
   * It decides what can be reached. On Node, `publicFetch` of `@openprim/util/public-address/node`. On Workers, the global `fetch` together with
   * the compatibility flag `global_fetch_strictly_public`. Without the flag, an address in your own zone leads past Cloudflare to your server.
   */
  fetch: typeof fetch
  /** The types of events that a webhook can choose. */
  events: readonly Event[]
  /** The name of your app, for the server that gets the requests. */
  userAgent: string
  /**
   * The app has webhooks that belong to no customer or team, and an actor without a `tenantId` manages them. Say it in an app without customers. An app
   * with customers leaves it out: then such an actor is refused with `WebhookTenantError`, so a forgotten `tenantId` opens nothing. For both,
   * make a second one with it, only for the pages of your own staff.
   */
  appWebhooks?: true
  /** For each `tenantId`. 20 unless you say otherwise. */
  maxWebhooks?: number
  /** For a request and its answer. 10,000 unless you say otherwise, and at most 60,000. */
  timeoutMs?: number
  now?: () => Date
  /** Hears once that a webhook was stopped, because its server is gone or accepted nothing for a day. A good time for an email. */
  onStopped?: (webhook: Webhook) => unknown
}

/** What a person fills in. */
export interface WebhookInput {
  readonly name: string
  readonly url: string
  readonly events: readonly string[]
}

export interface Webhooks<Event extends string = string> {
  /** The queries that save events for every webhook of the same `tenantId` that wants them. Run them in the same transaction or batch as the change itself. */
  queueWrites(events: readonly WebhookEvent<Event>[]): SQL[]
  /** Runs `queueWrites` by itself. */
  queue(events: readonly WebhookEvent<Event>[]): Promise<void>
  /** Sends what is due. `more` says that a limit ended it, and not the work. */
  deliver(options?: DeliverOptions): Promise<{ tried: number; more: boolean }>
  /** When to call `deliver` next, or null. It can be in the past. */
  nextDue(): Promise<Date | null>
  /** Deletes the deliveries that were created before a date. */
  forget(before: Date): Promise<void>

  // Everything below sees only the webhooks of `actor.tenantId`. An actor without one is refused, or has those of the app itself with `appWebhooks`.

  /** All webhooks, the oldest first. */
  list(actor: Actor): Promise<Webhook[]>
  /** The secret is shown this once. */
  add(actor: Actor, input: WebhookInput): Promise<{ webhook: Webhook; secret: string }>
  change(actor: Actor, id: string, input: WebhookInput): Promise<Webhook>
  /** What waits when it is switched off has failed. */
  switch(actor: Actor, id: string, on: boolean): Promise<Webhook>
  /** The old secret ends at once. */
  renewSecret(actor: Actor, id: string): Promise<{ webhook: Webhook; secret: string }>
  /** Deletes its deliveries, too. */
  remove(actor: Actor, id: string): Promise<void>
  /** 20 at a time, the newest first. For the next page, `before` is the id of the last one. */
  deliveries(actor: Actor, id: string, options?: { before?: number }): Promise<{ deliveries: WebhookDelivery[]; hasMore: boolean }>
  /** Sends a delivery now, whatever happened to it before. It starts again with its first try. */
  resend(actor: Actor, id: string, deliveryId: number): Promise<DeliveryResult>
  /** Sends an event `webhook.test` now. */
  test(actor: Actor, id: string): Promise<DeliveryResult>
}

const PAGE = 20
const MAX_NAME = 100
const MAX_URL = 1000
/** Less than the two minutes after which a delivery counts as cut off. */
const MAX_TIMEOUT = 60_000
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/

function checkOptions({ secret, fetch, events, userAgent, maxWebhooks, timeoutMs }: Required<Omit<WebhooksOptions, 'db' | 'now' | 'onStopped' | 'appWebhooks'>>): void {
  // Never with the secret in the message.
  if (typeof secret !== 'string' || secret.length < 32) throw new TypeError('secret has to have at least 32 characters: openssl rand -base64 32')
  if (typeof fetch !== 'function') throw new TypeError('fetch is missing: publicFetch of @openprim/util/public-address/node, or the global fetch on Workers with the flag global_fetch_strictly_public')
  if (!Array.isArray(events) || events.length === 0 || !events.every((event) => typeof event === 'string' && event)) throw new TypeError('events has to name at least one type of event')
  if (typeof userAgent !== 'string' || !/^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/.test(userAgent)) throw new TypeError('userAgent has to be a name in plain ASCII')
  if (!Number.isInteger(maxWebhooks) || maxWebhooks < 1) throw new TypeError('maxWebhooks has to be 1 or more')
  if (!(timeoutMs > 0 && timeoutMs <= MAX_TIMEOUT)) throw new TypeError(`timeoutMs has to be more than 0 and at most ${MAX_TIMEOUT}`)
}

/** Sends the events of your app to addresses that its users choose. Creating it reads nothing and starts nothing. */
export function createWebhooks<const Event extends string, S extends Record<string, unknown> = WebhooksSchema>(options: WebhooksOptions<Event, S>): Webhooks<Event> {
  const { secret, fetch, events: known, userAgent, maxWebhooks = 20, timeoutMs = 10_000, now = () => new Date(), onStopped, appWebhooks } = options
  checkOptions({ secret, fetch, events: known, userAgent, maxWebhooks, timeoutMs })
  const client = options.db as unknown as WebhooksDb
  const db = on(client)
  const isD1 = isD1Client(client)
  const isKnown = (type: string) => (known as readonly string[]).includes(type)
  const sender = createSender({ db: client, secret, fetch, userAgent, timeoutMs, now, onStopped })

  function check(input: WebhookInput): Pick<Webhook, 'name' | 'url' | 'events'> {
    const { name: rawName, url: rawUrl, events: rawEvents } = (input ?? {}) as { [K in keyof WebhookInput]?: unknown }
    const name = typeof rawName === 'string' ? rawName.replace(/[\s\p{Cc}]+/gu, ' ').trim() : ''
    if (!name || name.length > MAX_NAME) throw new WebhookInputError('name', `the name has 1 to ${MAX_NAME} characters`)
    const url = typeof rawUrl === 'string' ? publicUrl(rawUrl) : null
    if (!url) throw new WebhookInputError('url', 'the address has to start with https:// and be on the public internet, without a password or a port')
    // A server never gets this part.
    url.hash = ''
    if (url.href.length > MAX_URL) throw new WebhookInputError('url', `the address has at most ${MAX_URL} characters`)
    const events = Array.isArray(rawEvents) ? [...new Set<unknown>(rawEvents)] : []
    if (events.length === 0 || !events.every((event) => typeof event === 'string' && isKnown(event))) throw new WebhookInputError('events', 'choose at least one of the events')
    return { name, url: url.href, events: events as string[] }
  }

  const tenantOf = (actor: Actor) => actor.tenantId ?? null
  /** The webhooks of the customer that somebody acts for. Without one, those that belong to no customer. */
  const theirs = (actor: Actor) => (tenantOf(actor) === null ? isNull(endpoints.tenantId) : eq(endpoints.tenantId, tenantOf(actor)!))
  const one = (actor: Actor, id: string) => and(eq(endpoints.id, id), theirs(actor))
  /** What was sent to one of them. */
  const sentTo = (actor: Actor, id: string) => inArray(deliveries.endpointId, db.select({ id: endpoints.id }).from(endpoints).where(one(actor, id)))

  /** The database would refuse an id of another form with an error of its own. */
  async function find(actor: Actor, id: string) {
    const [row] = typeof id === 'string' && UUID.test(id) ? await db.select().from(endpoints).where(one(actor, id)) : []
    return found(row)
  }

  function found<Row>(row: Row | undefined): Row {
    if (row === undefined) throw new WebhookNotFoundError()
    return row
  }

  function allow(actor: Actor): void {
    assertCan(actor, 'webhooks.manage')
    // An empty one is a variable that is missing.
    if (actor.tenantId === '' || (tenantOf(actor) === null && appWebhooks !== true)) throw new WebhookTenantError()
  }

  const webhooks: Webhooks = {
    queueWrites(events) {
      const at = now()
      return events.map((event) => {
        if (!isKnown(event.type)) throw new TypeError(`${JSON.stringify(event.type)} is not one of the events of createWebhooks`)
        return queueWrite(event, at, isD1)
      })
    },

    async queue(events) {
      for (const write of webhooks.queueWrites(events)) await db.execute(write)
    },

    deliver: sender.deliver,
    nextDue: sender.nextDue,

    async forget(before) {
      await db.delete(deliveries).where(lt(deliveries.createdAt, before))
    },

    async list(actor) {
      allow(actor)
      return (await db.select().from(endpoints).where(theirs(actor)).orderBy(endpoints.createdAt, endpoints.id)).map(toWebhook)
    },

    async add(actor, input) {
      allow(actor)
      const at = now()
      const row = { ...check(input), id: crypto.randomUUID() as string, tenantId: tenantOf(actor), state: 'on' as const, since: at, secretVersion: 1, failingSince: null, createdAt: at }
      await writeOnce(client, { lock: '@openprim/webhooks:add' }, async (reader) => {
        const tx = reader as unknown as Querier<WebhooksSchema>
        const [all] = await tx.select({ count: sql<number | string>`count(*)` }).from(endpoints).where(theirs(actor))
        if (Number(all!.count) >= maxWebhooks) throw new WebhookLimitError(maxWebhooks)
        return { checks: [sql`(SELECT count(*) FROM webhooks_endpoints WHERE ${theirs(actor)}) < ${maxWebhooks}`], writes: [tx.insert(endpoints).values(row)], result: undefined }
      })
      return { webhook: toWebhook(row), secret: await webhookSecret(secret, row.id, row.secretVersion) }
    },

    async change(actor, id, input) {
      allow(actor)
      const next = check(input)
      await find(actor, id)
      const [row] = await db.update(endpoints).set({
        ...next,
        // Another server starts without the failures of the old one.
        failingSince: sql`CASE WHEN ${endpoints.url} = ${next.url} THEN ${endpoints.failingSince} END`,
      }).where(one(actor, id)).returning()
      return toWebhook(found(row))
    },

    async switch(actor, id, isOn) {
      allow(actor)
      await find(actor, id)
      if (isOn) {
        // First, or what was left when it was switched off would go out now.
        await sender.tidy()
        await db.update(endpoints).set({ state: 'on', since: now(), failingSince: null }).where(and(one(actor, id), ne(endpoints.state, 'on')))
      } else {
        await db.update(endpoints).set({ state: 'off' }).where(one(actor, id))
        await sender.tidy()
      }
      return toWebhook(await find(actor, id))
    },

    async renewSecret(actor, id) {
      allow(actor)
      await find(actor, id)
      const [updated] = await db.update(endpoints).set({ secretVersion: sql`${endpoints.secretVersion} + 1` }).where(one(actor, id)).returning()
      const row = found(updated)
      return { webhook: toWebhook(row), secret: await webhookSecret(secret, row.id, row.secretVersion) }
    },

    async remove(actor, id) {
      allow(actor)
      await find(actor, id)
      await db.delete(endpoints).where(one(actor, id))
    },

    async deliveries(actor, id, { before } = {}) {
      allow(actor)
      if (before !== undefined && !Number.isSafeInteger(before)) throw new WebhookInputError('before', 'before is the id of a delivery')
      await find(actor, id)
      const { body: _body, endpointId: _endpointId, ...columns } = getTableColumns(deliveries)
      const rows = await db.select(columns).from(deliveries)
        .where(and(sentTo(actor, id), before === undefined ? undefined : lt(deliveries.id, before)))
        .orderBy(desc(deliveries.id)).limit(PAGE + 1)
      return { deliveries: rows.slice(0, PAGE).map(toDelivery), hasMore: rows.length > PAGE }
    },

    async resend(actor, id, deliveryId) {
      allow(actor)
      await find(actor, id)
      if (!Number.isSafeInteger(deliveryId)) throw new WebhookNotFoundError()
      return sender.resend(sql`${eq(deliveries.id, deliveryId)} AND ${sentTo(actor, id)}`)
    },

    async test(actor, id) {
      allow(actor)
      await find(actor, id)
      return sender.test(id)
    },
  }
  return webhooks as Webhooks<Event>
}
