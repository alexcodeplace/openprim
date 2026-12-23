import type { Querier } from '@openprim/db'
import type { PortableQuerier } from '@openprim/db/sqlite/d1'
import type { I18nContentSchema } from './schema.js'

/** A PostgreSQL client or transaction, or a D1 client. */
export type I18nContentDb = PortableQuerier<I18nContentSchema>

/** The queries mean the same on both databases, so they are written once, with the types of PostgreSQL. */
export const on = (db: I18nContentDb) => db as Querier<I18nContentSchema>
