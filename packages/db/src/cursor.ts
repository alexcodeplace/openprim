import { type AnyColumn, sql, type SQL } from 'drizzle-orm'

/** The row that a page of a list ended with. `time` is exact, and `createdAt` the same time as JavaScript can have it. */
export type CursorRow = { createdAt: Date; time: string; id: string }

const CURSOR = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3})(\d{3})?Z\|([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i

/**
 * Where the next page starts: after this row. A column with `precision: 3` fits into a `Date`. Postgres knows any other time more
 * exactly, so select it with `exactTime` and pass that.
 */
export const cursorAfter = ({ createdAt, id }: { createdAt: Date | string; id: string }): string =>
  `${typeof createdAt === 'string' ? createdAt : createdAt.toISOString()}|${id}`

/** The row that a page starts after. Null for a text that `cursorAfter` didn't make, also for a day that Postgres doesn't know. */
export function readCursor(cursor: unknown): CursorRow | null {
  const [, time, micros = '', id] = CURSOR.exec(typeof cursor === 'string' ? cursor : '') ?? []
  if (time === undefined || id === undefined || time.startsWith('0000')) return null
  const createdAt = new Date(`${time}Z`)
  // JavaScript makes the 2nd of March out of the 30th of February.
  if (Number.isNaN(createdAt.getTime()) || createdAt.toISOString() !== `${time}Z`) return null
  return { createdAt, time: `${time}${micros}Z`, id }
}

/** A time of Postgres as text, to the microsecond, for `cursorAfter`. */
export const exactTime = (time: AnyColumn): SQL<string> => sql<string>`to_char(${time} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`

/** The rows after `last` in a list with the newest first. An index on both columns finds them, when you sort by the columns themselves. */
export const olderThan = (time: AnyColumn, id: AnyColumn, last: CursorRow): SQL =>
  sql`(${time}, ${id}) < (${last.time}::timestamptz, ${last.id}::uuid)`
