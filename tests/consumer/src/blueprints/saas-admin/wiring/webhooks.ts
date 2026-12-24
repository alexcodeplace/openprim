/** Tells the servers of a team what happens in it. Every address belongs to one team, and only its events go there. */
import { createWebhooks, type WebhooksDb } from '@openprim/webhooks'
import type { Db } from './db.js'

export type WebhookOptions = {
  /** `openssl rand -base64 32` */
  secret: string
  /** `publicFetch` from `@openprim/util/public-address/node`, which reaches no private network. On Workers, the global `fetch` with a flag. */
  fetch: typeof fetch
}

export const createTeamWebhooks = (db: Db, { secret, fetch }: WebhookOptions) => createWebhooks({
  // It takes a client that knows only its own tables.
  db: db as unknown as WebhooksDb,
  secret,
  fetch,
  events: ['report.ready'],
  userAgent: 'Reports-Webhooks',
})

export type TeamWebhooks = ReturnType<typeof createTeamWebhooks>
