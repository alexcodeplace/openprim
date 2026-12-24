import type { webhooksDeliveries, webhooksEndpoints } from './schema.js'

export interface Webhook {
  readonly id: string
  /** The customer or team that it belongs to. Null when it belongs to the app itself. */
  readonly tenantId: string | null
  readonly name: string
  readonly url: string
  /** The types of events that it gets. */
  readonly events: readonly string[]
  /** `stopped` when its server accepted nothing for a day, or said that it is gone. */
  readonly state: 'on' | 'off' | 'stopped'
  /** Null while its server accepts events. */
  readonly failingSince: Date | null
  readonly createdAt: Date
}

export interface WebhookDelivery {
  readonly id: number
  readonly eventId: string
  /** The type of the event. */
  readonly event: string
  readonly state: 'waiting' | 'sending' | 'delivered' | 'failed'
  readonly attempts: number
  readonly createdAt: Date
  /** The next try. Null unless it is `waiting`. */
  readonly nextAt: Date | null
  readonly triedAt: Date | null
  /** Null when there was no answer. */
  readonly status: number | null
  /** The start of what the server said. Without a status it is `not-public`, `timeout` or `unreachable`. */
  readonly answer: string | null
}

// Field by field, so that nothing gets out that nobody thought of.
export const toWebhook = ({ id, tenantId, name, url, events, state, failingSince, createdAt }: typeof webhooksEndpoints.$inferSelect): Webhook =>
  ({ id, tenantId, name, url, events, state, failingSince, createdAt })

export const toDelivery = ({ id, eventId, event, state, attempts, createdAt, nextAt, triedAt, status, answer }: Omit<typeof webhooksDeliveries.$inferSelect, 'body' | 'endpointId'>): WebhookDelivery =>
  ({ id, eventId, event, state, attempts, createdAt, nextAt: state === 'waiting' ? nextAt : null, triedAt, status, answer })
