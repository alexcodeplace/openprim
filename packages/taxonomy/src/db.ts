import type { Dialect } from '@openprim/db'
import type { PortableQuerier } from '@openprim/db/d1'
import { isD1Client } from '@openprim/db/locking'
import type { SQLWrapper } from 'drizzle-orm'
import type { TaxonomySchema } from './schema.js'

/** A PostgreSQL client or transaction, or a D1 client. */
export type TaxonomyDb = PortableQuerier<TaxonomySchema>

export const dialectOf = (db: TaxonomyDb): Dialect => (isD1Client(db) ? 'sqlite' : 'postgres')

/** Anything that runs SQL: a client, a transaction, or what a plan of `writeOnce` reads from. */
export interface SqlReader {
  execute(query: SQLWrapper): Promise<unknown>
}

/** Clients of `@openprim/db` give the rows themselves. Another PostgreSQL client gives an object that has them. */
export async function readRows<Row>(db: SqlReader, query: SQLWrapper): Promise<readonly Row[]> {
  const result = await db.execute(query)
  const rows = Array.isArray(result) ? result : (result as { rows?: unknown } | null)?.rows
  if (!Array.isArray(rows)) throw new TypeError('execute() of the database client did not give any rows')
  return rows as Row[]
}
