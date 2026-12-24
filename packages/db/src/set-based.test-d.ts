import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import { integer, pgTable, text, type PgTransaction } from 'drizzle-orm/pg-core'
import type { PgliteDatabase, PgliteQueryResultHKT } from 'drizzle-orm/pglite'
import type { Pool } from 'pg'
import type { Database, PostgresTransaction, Querier, TransactionalDatabase } from './index.js'
import { neon } from './postgres/neon.js'
import { createNeonServerlessClient } from './postgres/neon-serverless.js'
import { createNodePgClient } from './postgres/node-pg.js'
import { createPgliteClient } from './postgres/pglite.js'
import { createPostgresJsClient } from './postgres/postgres-js.js'
import { insertMany, upsertMany, type ArrayElementType, type SetBasedHandle, type SetValue, type UpsertManyOptions } from './set-based.js'
import { createD1Client } from './sqlite/d1.js'

const table = pgTable('fixture', { id: text('id').primaryKey(), total: integer('total').notNull() })
type S = { table: typeof table }
type Rejects<Value, Target> = [Value] extends [Target] ? false : true
declare const pool: Pool

// (a) every Postgres handle of the package is accepted, in and out of a transaction
const neonHttp: SetBasedHandle = neon('')
const neonServerless: SetBasedHandle = createNeonServerlessClient({ connectionString: '' })
const postgresJs: SetBasedHandle = createPostgresJsClient({ connectionString: '' })
const pglite: SetBasedHandle = createPgliteClient()
const nodePg: SetBasedHandle = createNodePgClient({ pool, schema: { table } })
void [neonHttp, neonServerless, postgresJs, pglite, nodePg]
void createNodePgClient({ pool, schema: { table } }).transaction(async (tx) => {
  const written: number = await insertMany(tx, table, [{ id: 'a', total: 1 }])
  return written
})

declare const agnostic: Database<S> | Querier<S> | TransactionalDatabase<S> | PostgresTransaction<S>
declare const native: NodePgDatabase<S> | PgliteDatabase<S> | PgTransaction<PgliteQueryResultHKT, S>
const agnosticHandle: SetBasedHandle = agnostic
const nativeHandle: SetBasedHandle = native
void [agnosticHandle, nativeHandle]

// (b) D1 is not
const d1 = createD1Client(undefined as unknown)
const d1Rejected: Rejects<typeof d1, SetBasedHandle> = true
void d1Rejected

// (c) rows and options follow the table
type Rows = Parameters<typeof insertMany<typeof table>>[2]
type Options = UpsertManyOptions<typeof table>
const missingColumn: Rejects<{ id: string }[], Rows> = true
const wrongType: Rejects<{ id: string; total: string }[], Rows> = true
const unknownKey: Rejects<readonly ['other'], Options['set']> = true
const noTarget: Rejects<{ set: ['total'] }, Options> = true
void [missingColumn, wrongType, unknownKey, noTarget]
void upsertMany(pglite, table, [{ id: 'a', total: 1 }] as const, { target: table.id, set: ['total'], maxParams: undefined })
void upsertMany(pglite, table, [{ id: 'a', total: 1 }], { target: [table.id], set: { total: 2 } })

// (d) closed vocabularies
const openType: Rejects<string, ArrayElementType> = true
const missingValue: Rejects<null | undefined, SetValue> = true
void [openType, missingValue]
