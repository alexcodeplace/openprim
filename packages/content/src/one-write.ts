import type { Querier } from '@openprim/db'
import { transactional, type Reader as ReaderOf } from '@openprim/db/one-write'
import type { ContentDb } from './query.js'
import type { ContentSchema, ContentTransaction } from './schema.js'

/** What a plan reads from: D1 itself, or the transaction. */
export type Reader = ReaderOf<ContentSchema>

/** For a PostgreSQL client. Every statement sees what the others saved while this one waited, whatever the database does by default. */
export function inTransaction<T>(db: ContentDb, run: (tx: ContentTransaction) => Promise<T>): Promise<T> {
  return transactional(db as Querier<ContentSchema>).transaction(run, { isolationLevel: 'read committed' })
}
