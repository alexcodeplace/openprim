import type { Querier } from '@openprim/db'
import { isD1Client } from '@openprim/db/locking'
import type { PortableQuerier } from '@openprim/db/sqlite/d1'
import { sql } from 'drizzle-orm'
import { notificationsD1Sql, notificationsTableSql, type NotificationsSchema } from './inbox-schema.js'

/** Creates the `notifications` table if it doesn't exist, on Postgres or D1. With Drizzle Kit, export `notifications` from your schema file instead. */
export async function pushSchema<S extends NotificationsSchema>(db: PortableQuerier<S>): Promise<void> {
  const statements = isD1Client(db) ? notificationsD1Sql() : notificationsTableSql().split(';').filter((statement) => statement.trim())
  for (const statement of statements) await (db as Querier<S>).execute(sql.raw(statement))
}
