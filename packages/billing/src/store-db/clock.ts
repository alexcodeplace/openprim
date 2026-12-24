import { sql } from 'drizzle-orm'

// By the clock of the database, because servers disagree about the time.
export const now = sql`now()`
export const before = (ms: number) => sql`now() - ${ms} * interval '1 millisecond'`
