import { sql, type SQL, type Table } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'

/**
 * The rows after the one with this ID, oldest first. Its date is read again and not sent along, because a database keeps dates more
 * exactly than JavaScript, and a row could come twice.
 */
export function afterRow(table: Table & { id: AnyPgColumn; createdAt: AnyPgColumn }, id: string | null | undefined): SQL | undefined {
  return id ? sql`(${table.createdAt}, ${table.id}) > (select ${table.createdAt}, ${table.id} from ${table} where ${table.id} = ${id})` : undefined
}
