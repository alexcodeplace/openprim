import type { Querier } from '@openprim/db'
import type { PortableQuerier } from '@openprim/db/d1'
import type { WebhooksSchema } from './schema.js'

/** A PostgreSQL client, or a D1 client. */
export type WebhooksDb = PortableQuerier<WebhooksSchema>

/** The queries mean the same on both databases, so they are written once, with the types of PostgreSQL. */
export const on = (db: WebhooksDb) => db as Querier<WebhooksSchema>
