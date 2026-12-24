import { sql } from 'drizzle-orm'
import type { HealthCheck } from '@openprim/util/health'
import type { Querier, Schema } from './index.js'
import type { PortableQuerier } from './sqlite/d1.js'

/** Asks your Postgres or D1 for `SELECT 1`. For `handleHealth` of `@openprim/util/health`. */
export function dbHealth<S extends Schema>(db: PortableQuerier<S>, name = 'db'): HealthCheck {
  return { name, async check() { await (db as Querier<S>).execute(sql`SELECT 1`) } }
}
