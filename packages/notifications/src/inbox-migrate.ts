import type { Querier } from '@openprim/db'
import { sql } from 'drizzle-orm'
import { notificationsTableSql, type NotificationsSchema } from './inbox-schema.js'

/** Creates the `notifications` table if it doesn't exist. With Drizzle Kit, export `notifications` from your schema file instead. */
export async function pushSchema<S extends NotificationsSchema>(db: Querier<S>): Promise<void> {
  for (const statement of notificationsTableSql().split(';')) if (statement.trim()) await db.execute(sql.raw(statement))
}
