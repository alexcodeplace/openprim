import type { TransactionalDatabase } from '@openprim/db'
import { d1 as openprimD1 } from '@openprim/db/d1'
import { isD1Client } from '@openprim/db/locking'
import { startD1 } from '@tooling/vitest-config/d1'
import { sql } from 'drizzle-orm'
import { makePgHarness } from './pg-harness.js'
import { taxonomySchema, type TaxonomySchema } from './schema.js'

export type TestDb = TransactionalDatabase<TaxonomySchema>

/** For `describe.each`, so that the same tests run on both databases. */
export async function bothDatabases() {
  const { binding, stop } = await startD1()
  // The tests also write rows of their own, with the types of PostgreSQL.
  const d1 = { db: openprimD1(binding, taxonomySchema) as unknown as TestDb, teardown: stop }
  // Several connections, so that the pool does not make the calls take turns.
  return [['PostgreSQL', await makePgHarness({ poolMax: 4 })], ['D1', d1]] as const
}

/**
 * Two calls at once, always in the same order. On PostgreSQL, the transaction of `first` stays open until `second` waits for it, or has
 * ended without. On D1, `first` runs after `second` has read and before it writes. Gives what `second` gives.
 */
export async function overlap<T>(db: TestDb, first: (db: TestDb) => Promise<unknown>, second: (db: TestDb) => Promise<T>): Promise<T> {
  if (isD1Client<TaxonomySchema>(db)) {
    let isFirst = true
    const slower = new Proxy(db as object, {
      get: (client, name) => {
        const value: unknown = Reflect.get(client, name)
        if (name !== 'batch') return value
        return async (items: unknown) => {
          if (isFirst) {
            isFirst = false
            await first(db as unknown as TestDb)
          }
          return (value as (items: unknown) => Promise<unknown>)(items)
        }
      },
    })
    return second(slower as TestDb)
  }
  const { waiting } = await db.transaction(async (tx) => {
    await first(tx as unknown as TestDb)
    const waiting = second(db)
    let hasEnded = false
    const end = () => { hasEnded = true }
    waiting.then(end, end) // whoever called this looks at an error
    const isWaitedFor = async () => (await tx.execute(sql`SELECT 1 FROM pg_locks WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`)).length > 0
    while (!hasEnded && !(await isWaitedFor())) await new Promise((resolve) => { setTimeout(resolve, 10) })
    return { waiting }
  })
  return waiting
}

/** Everything in both tables, to see that nothing has changed. */
export async function everything(db: TestDb) {
  return {
    terms: await db.execute(sql`SELECT * FROM taxonomy_terms ORDER BY id`),
    assignments: await db.execute(sql`SELECT * FROM taxonomy_assignments ORDER BY entity_type, entity_id, term_id`),
  }
}

/** A term of an import that is not published yet. */
export async function addPending(db: TestDb, { taxonomy, slug, parentId = null, depth = 0 }: { taxonomy: string; slug: string; parentId?: string | null; depth?: number }): Promise<string> {
  const id = crypto.randomUUID()
  await db.execute(sql`INSERT INTO taxonomy_terms (id, taxonomy, slug, name, parent_id, depth, import_id, pending, created_at)
    VALUES (${id}, ${taxonomy}, ${slug}, ${slug}, ${parentId}, ${depth}, 'import-1', true, ${new Date().toISOString()})`)
  return id
}
