import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { integer, pgTable, text } from 'drizzle-orm/pg-core'
import { startNativeProofDatabase } from '../../../tools/native-financial-proof-db.mjs'
import { getTransactionIdentity, type PostgresTransaction, type TransactionalDatabase } from './index.js'
import { createNodePgClient, NodePgConfigurationError, isNodePgConfigurationError } from './postgres/node-pg.js'

const probe = pgTable('node_pg_probe', { id: text('id').primaryKey(), value: integer('value').notNull() })
const schema = { probe }
let harness: Awaited<ReturnType<typeof startNativeProofDatabase<typeof schema>>>
let database: ReturnType<typeof createNodePgClient<typeof schema>>
beforeAll(async () => {
  harness = await startNativeProofDatabase(schema, async db => { await db.execute(sql`CREATE TABLE node_pg_probe (id text PRIMARY KEY, value integer NOT NULL)`) })
  database = createNodePgClient({ pool: harness.pool, schema })
})
afterAll(async () => { if (harness) await harness.stop() })
describe('native node-postgres adapter', () => {
  it('gives plain rows and the portable branded transaction contract', async () => {
    const portable: TransactionalDatabase<typeof schema> = database
    await portable.transaction(async tx => { getTransactionIdentity(tx); await tx.insert(probe).values({ id: 'native', value: 7 }) })
    expect(await database.query.probe.findFirst({ where: eq(probe.id, 'native') })).toEqual({ id: 'native', value: 7 })
    const results = await database.execute<{ value: number }>(sql`SELECT value FROM node_pg_probe WHERE id='native'`)
    const typed: number = results[0]!.value
    expect(typed).toBe(7)
    expect(results).toStrictEqual([{ value: 7 }])
  })
  it('mints actual callback/savepoint identities and rejects an escaped transaction', async () => {
    let escaped: PostgresTransaction<typeof schema> | undefined
    await database.transaction(async tx => {
      escaped = tx
      const parent = getTransactionIdentity(tx)
      await tx.transaction(async nested => {
        expect(getTransactionIdentity(nested)).not.toBe(parent)
        expect(await nested.execute<{ value: number }>(sql`SELECT 42::integer AS value`)).toEqual([{ value: 42 }])
      })
      expect(getTransactionIdentity(tx)).toBe(parent)
    })
    expect(() => getTransactionIdentity(escaped!)).toThrowError(expect.objectContaining({ code: 'transaction-capability' }))
    await expect(escaped!.execute(sql`SELECT 1`)).rejects.toMatchObject({ code: 'transaction-capability' })
  })
  it('rolls back thrown and caught-savepoint failures rather than claiming a successful commit', async () => {
    await expect(database.transaction(async tx => {
      await tx.insert(probe).values({ id: 'rolled-back', value: 9 })
      throw new Error('fixture abort')
    })).rejects.toThrow('fixture abort')
    expect(await database.select().from(probe).where(eq(probe.id, 'rolled-back'))).toEqual([])
    await expect(database.transaction(async tx => {
      await tx.insert(probe).values({ id: 'caught-failure', value: 10 })
      try { await tx.transaction(async nested => { await nested.execute(sql`SELECT * FROM missing_node_pg_fixture`) }) } catch { /* caller cannot erase the tracked failure */ }
    })).rejects.toBeDefined()
    expect(await database.select().from(probe).where(eq(probe.id, 'caught-failure'))).toEqual([])
    expect((await harness.pool.query('SELECT 1::integer AS value')).rows[0]?.value).toBe(1)
  })
  it('rejects invalid configuration and recognizes only its safe structural error identity', () => {
    expect(() => createNodePgClient({ pool: null as unknown as typeof harness.pool, schema })).toThrow(NodePgConfigurationError)
    expect(() => createNodePgClient({ pool: harness.pool, schema: null as unknown as typeof schema })).toThrow(NodePgConfigurationError)
    const error = new NodePgConfigurationError('pool')
    expect(isNodePgConfigurationError(error)).toBe(true)
    expect(isNodePgConfigurationError({ name: error.name, code: error.code, message: error.message, field: 'pool' })).toBe(true)
    expect(isNodePgConfigurationError({ ...error, field: 'unknown' })).toBe(false)
    expect(isNodePgConfigurationError(null)).toBe(false)
  })
})
