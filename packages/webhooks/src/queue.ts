import { sql, type SQL } from 'drizzle-orm'

/** Something that happened in your app. */
export interface WebhookEvent<Event extends string = string> {
  /** The same event always has the same id. Letters, digits, `_`, `:` and `-`, at most 200. */
  readonly id: string
  readonly type: Event
  /** The customer or team that it happened to. Only their webhooks get it. Without one, only webhooks that belong to no customer do. */
  readonly tenantId?: string | null
  /** When it happened. */
  readonly timestamp: Date | string
  /** Anything that JSON can hold. Everybody who gets the webhook can read it. */
  readonly data: unknown
}

/** The full stop separates the parts of the text that is signed, so an id has none. */
const EVENT_ID = /^[\w:-]{1,200}$/

/** What a receiver gets. It is written once, so that it is the same in every try. */
export function bodyOf({ id, type, timestamp, data }: WebhookEvent): { at: Date; body: string } {
  if (typeof id !== 'string' || !EVENT_ID.test(id)) throw new TypeError(`the id of an event has 1 to 200 letters, digits, _, : and -, and not ${JSON.stringify(id)}`)
  const at = new Date(timestamp)
  if (Number.isNaN(at.getTime())) throw new TypeError(`the event ${id} has no valid timestamp`)
  return { at, body: JSON.stringify({ id, type, timestamp: at.toISOString(), data: data ?? null }) }
}

/** One query that copies an event for every webhook of the same customer that wants it. */
export function queueWrite(event: WebhookEvent, now: Date, isD1: boolean): SQL {
  const { at, body } = bodyOf(event)
  // PostgreSQL does not know the type of a value in a SELECT. D1 compares times as text, and a cast would make a number of them.
  const time = (date: Date) => (isD1 ? sql`${date.toISOString()}` : sql`${date.toISOString()}::timestamptz`)
  const text = (value: string) => sql`CAST(${value} AS text)`
  const wants = isD1
    ? sql`EXISTS (SELECT 1 FROM json_each(webhooks_endpoints.events) WHERE value = ${event.type})`
    : sql`events @> ${JSON.stringify(event.type)}::jsonb`
  const isTheirs = event.tenantId == null ? sql`tenant_id IS NULL` : sql`tenant_id = ${event.tenantId}`
  // A webhook that somebody removes in this moment is left out. Without the lock, the foreign key would undo the transaction of the app.
  const keep = isD1 ? sql`` : sql`FOR KEY SHARE`
  return sql`INSERT INTO webhooks_deliveries (endpoint_id, event_id, event, body, state, attempts, created_at, next_at)
    SELECT id, ${text(event.id)}, ${text(event.type)}, ${text(body)}, 'waiting', 0, ${time(now)}, ${time(now)}
    FROM webhooks_endpoints WHERE ${isTheirs} AND state = 'on' AND since <= ${time(at)} AND ${wants} ${keep}
    ON CONFLICT (endpoint_id, event_id) DO NOTHING`
}
