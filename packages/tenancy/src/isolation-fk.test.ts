import { PGlite } from '@electric-sql/pglite'
import { withTransactionIdentity } from '@openprim/db'
import { eq, sql, type SQL, type Table } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/pglite'
import {
  except,
  exceptAll,
  intersect,
  intersectAll,
  pgTable,
  text,
  union,
  unionAll,
  uuid,
} from 'drizzle-orm/pg-core'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, onTestFinished } from 'vitest'
import { ScopeViolationError, type ScopedQuerier } from './index.js'
import { createFkIsolation } from './isolation-fk.js'

const itemsTable = pgTable('isolation_items', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  label: text('label').notNull(),
})

const orgIdTable = pgTable('isolation_org_items', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  label: text('label').notNull(),
})

const unregisteredTable = pgTable('isolation_public_items', {
  id: uuid('id').primaryKey().defaultRandom(),
  label: text('label').notNull(),
})

const missingColumnTable = pgTable('isolation_no_tenant', {
  id: uuid('id').primaryKey().defaultRandom(),
  label: text('label').notNull(),
})

/** Its column keys are names of refused methods. */
const messagesTable = pgTable('isolation_messages', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  from: text('sender').notNull(),
  union: text('trade_union').notNull(),
})

const schema = {
  items: itemsTable,
  messages: messagesTable,
  orgItems: orgIdTable,
  publicItems: unregisteredTable,
  noTenant: missingColumnTable,
}
type Schema = typeof schema

const TENANT_A = '00000000-0000-4000-8000-000000000001'
const TENANT_B = '00000000-0000-4000-8000-000000000002'

async function createFixture() {
  const client = new PGlite()
  onTestFinished(() => client.close())
  const db = withTransactionIdentity(drizzle(client, { schema }))
  await client.exec(`
    CREATE TABLE isolation_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id uuid NOT NULL,
      label text NOT NULL
    );
    CREATE TABLE isolation_org_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      org_id uuid NOT NULL,
      label text NOT NULL
    );
    CREATE TABLE isolation_public_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      label text NOT NULL
    );
    CREATE TABLE isolation_messages (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id uuid NOT NULL,
      sender text NOT NULL,
      trade_union text NOT NULL
    );
    CREATE TABLE isolation_no_tenant (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      label text NOT NULL
    );
  `)
  await db.insert(itemsTable).values([
    { tenantId: TENANT_A, label: 'a-only' },
    { tenantId: TENANT_B, label: 'b-only' },
  ])
  return db
}

function fk(tables: readonly Table[] = [itemsTable]) {
  return createFkIsolation<Schema>({ tables })
}

/** Raw SQL with a top-level `or`. The branch after it matches the other tenant's row. */
function eitherLabel(): SQL {
  return sql`${itemsTable.label} = 'a-only' or ${itemsTable.label} = 'b-only'`
}

type Rows = PromiseLike<Array<{ label: string }>>
type Filterable = { where: (condition: SQL) => Rows }
type Upsert = {
  onConflictDoUpdate: (config: object) => PromiseLike<unknown> & { returning: () => PromiseLike<unknown[]> }
}

describe('a raw condition with a top-level or', () => {
  it.each([
    ['select', (q: ScopedQuerier) => q.select({ label: itemsTable.label })],
    ['selectDistinct', (q: ScopedQuerier) => q.selectDistinct({ label: itemsTable.label })],
    ['selectDistinctOn', (q: ScopedQuerier) => q.selectDistinctOn([itemsTable.label], { label: itemsTable.label })],
  ])('%s returns only the active tenant rows', async (_method, start) => {
    const db = await createFixture()
    const scoped = fk().scopeQuerier(db, TENANT_A) as unknown as ScopedQuerier
    const query = start(scoped).from(itemsTable) as Filterable
    expect(await query.where(eitherLabel())).toEqual([{ label: 'a-only' }])
  })

  it('update changes only the active tenant rows', async () => {
    const db = await createFixture()
    const update = fk().scopeQuerier(db, TENANT_A).update(itemsTable).set({ label: 'changed' }) as Filterable
    await update.where(eitherLabel())
    const rows = await db.select({ tenantId: itemsTable.tenantId, label: itemsTable.label }).from(itemsTable)
    expect(rows).toHaveLength(2)
    expect(rows).toContainEqual({ tenantId: TENANT_A, label: 'changed' })
    expect(rows).toContainEqual({ tenantId: TENANT_B, label: 'b-only' })
  })

  it('delete removes only the active tenant rows', async () => {
    const db = await createFixture()
    await fk().scopeQuerier(db, TENANT_A).delete(itemsTable).where(eitherLabel())
    const rows = await db.select({ label: itemsTable.label }).from(itemsTable)
    expect(rows).toEqual([{ label: 'b-only' }])
  })
})

describe('an upsert that conflicts with a row', () => {
  async function upsertOver(owner: string, config: object) {
    const db = await createFixture()
    const [existing] = await db.select().from(itemsTable).where(eq(itemsTable.tenantId, owner))
    const insert = fk().scopeQuerier(db, TENANT_A).insert(itemsTable).values({ id: existing!.id, label: 'new' }) as Upsert
    const written = await insert.onConflictDoUpdate({ target: itemsTable.id, set: { label: 'upserted' }, ...config }).returning()
    const [after] = await db.select().from(itemsTable).where(eq(itemsTable.id, existing!.id))
    return { written: written.length, tenantId: after?.tenantId, label: after?.label }
  }

  it.each([
    ['no condition', {}],
    ['a raw setWhere', { setWhere: sql`false or true` }],
    ['a raw deprecated where', { where: sql`false or true` }],
  ])('leaves another tenant row alone with %s', async (_name, config) => {
    expect(await upsertOver(TENANT_B, config)).toEqual({ written: 0, tenantId: TENANT_B, label: 'b-only' })
  })

  it('updates a row of the active tenant and honours setWhere', async () => {
    expect(await upsertOver(TENANT_A, {})).toEqual({ written: 1, tenantId: TENANT_A, label: 'upserted' })
    expect(await upsertOver(TENANT_A, { setWhere: sql`false` })).toEqual({ written: 0, tenantId: TENANT_A, label: 'a-only' })
  })

  it('throws ScopeViolation when the update would reassign the tenant column', async () => {
    const db = await createFixture()
    const insert = fk().scopeQuerier(db, TENANT_A).insert(itemsTable).values({ label: 'new' }) as Upsert
    expect(() => insert.onConflictDoUpdate({ target: itemsTable.id, set: { tenantId: TENANT_B } })).toThrow(ScopeViolationError)
  })

  it('puts brackets round the conditions that choose the index', async () => {
    const db = await createFixture()
    type Conflict = Record<string, (config: object) => PromiseLike<unknown> & { toSQL: () => { sql: string } }>
    const insert = () => fk().scopeQuerier(db, TENANT_A).insert(itemsTable).values({ label: 'new' }) as Conflict
    const either = sql`true or false`
    const nothing = insert().onConflictDoNothing!({ target: itemsTable.id, where: either })
    const update = insert().onConflictDoUpdate!({ target: itemsTable.id, targetWhere: either, set: { label: 'new' } })
    expect(nothing.toSQL().sql).toContain('("id") where (true or false) do nothing')
    expect(update.toSQL().sql).toContain('("id") where (true or false) do update')
    await nothing
    await update
    expect(await db.select().from(itemsTable).where(eq(itemsTable.label, 'new'))).toHaveLength(2)
  })
})

describe('shapes that bring in rows outside the tenant condition', () => {
  it.each(['crossJoinLateral', 'innerJoinLateral', 'leftJoinLateral', 'intersectAll', 'exceptAll', 'addSetOperators'])(
    'throws ScopeViolation for select %s', async (method) => {
      const db = await createFixture()
      const everyone = db.select({ label: itemsTable.label }).from(itemsTable).as('everyone')
      const query = fk().scopeQuerier(db, TENANT_A).select({ label: everyone.label }).from(itemsTable) as
        Record<string, (source: unknown, on: SQL) => unknown>
      expect(() => query[method]!(everyone, sql`true`)).toThrow(ScopeViolationError)
    },
  )

  it.each(Object.entries({ union, unionAll, intersect, intersectAll, except, exceptAll }))(
    'throws ScopeViolation for the standalone %s', async (_name, operator) => {
      const db = await createFixture()
      const scoped = fk().scopeQuerier(db, TENANT_A).select({ label: itemsTable.label }).from(itemsTable)
      const everyone = db.select({ label: itemsTable.label }).from(itemsTable)
      const combine = operator as unknown as (left: unknown, right: unknown) => unknown
      expect(() => combine(scoped, everyone)).toThrow(ScopeViolationError)
    },
  )

  it('still reads columns named like a refused method, from a subquery and a CTE', async () => {
    const db = await createFixture()
    await db.insert(messagesTable).values([
      { tenantId: TENANT_A, from: 'a', union: 'u' },
      { tenantId: TENANT_B, from: 'b', union: 'u' },
    ])
    const all = () => db.select().from(messagesTable)
    const own = fk([messagesTable]).scopeQuerier(db, TENANT_A).select().from(messagesTable) as unknown as ReturnType<typeof all>
    const sub = own.as('sub')
    expect(await db.select({ from: sub.from, union: sub.union }).from(sub)).toEqual([{ from: 'a', union: 'u' }])
    const cte = db.$with('cte').as(own)
    expect(await db.with(cte).select({ from: cte.from, union: cte.union }).from(cte)).toEqual([{ from: 'a', union: 'u' }])
  })

  it('throws ScopeViolation for update from', async () => {
    const db = await createFixture()
    const update = fk().scopeQuerier(db, TENANT_A).update(itemsTable).set({ label: 'changed' }) as
      { from: (table: unknown) => unknown }
    expect(() => update.from(unregisteredTable)).toThrow(ScopeViolationError)
  })
})

describe('createFkIsolation', () => {
  it('SELECT through scopeQuerier returns only the active tenant rows', async () => {
    const db = await createFixture()
    const { scopeQuerier } = fk()
    const scoped = scopeQuerier(db, TENANT_A)
    const rows = (await scoped.select({ label: itemsTable.label }).from(itemsTable)) as Array<{
      label: string
    }>
    expect(rows.map((r) => r.label)).toEqual(['a-only'])
  })

  it('INSERT without tenantId stamps the active tenant and typechecks', async () => {
    const db = await createFixture()
    const { scopeQuerier } = fk()
    const scoped = scopeQuerier(db, TENANT_A)
    await scoped.insert(itemsTable).values({ label: 'stamped' })
    const raw = await db.select().from(itemsTable).where(eq(itemsTable.label, 'stamped'))
    expect(raw).toHaveLength(1)
    expect(raw[0]?.tenantId).toBe(TENANT_A)
  })

  it('UPDATE is tenant-constrained and cannot mutate another tenant row', async () => {
    const db = await createFixture()
    const { scopeQuerier } = fk()
    const scoped = scopeQuerier(db, TENANT_A)
    const updateBuilder = scoped.update(itemsTable).set({ label: 'hijacked' }) as {
      where: (condition: ReturnType<typeof eq>) => Promise<unknown>
    }
    await updateBuilder.where(eq(itemsTable.label, 'b-only'))
    const victim = await db
      .select()
      .from(itemsTable)
      .where(eq(itemsTable.label, 'b-only'))
    expect(victim[0]?.label).toBe('b-only')
  })

  it('DELETE is tenant-constrained and cannot remove another tenant row', async () => {
    const db = await createFixture()
    const { scopeQuerier } = fk()
    const scoped = scopeQuerier(db, TENANT_A)
    await scoped.delete(itemsTable).where(eq(itemsTable.label, 'b-only'))
    const remaining = await db.select().from(itemsTable)
    expect(remaining).toHaveLength(2)
  })

  it('throws ScopeViolation when an UPDATE tries to reassign the tenant column', async () => {
    const db = await createFixture()
    const { scopeQuerier } = fk()
    const scoped = scopeQuerier(db, TENANT_A)
    expect(() =>
      scoped.update(itemsTable).set({ tenantId: TENANT_B } as never),
    ).toThrow(ScopeViolationError)
    // the would-be victim row is untouched (no silent cross-tenant reassignment)
    const aRow = await db.select().from(itemsTable).where(eq(itemsTable.label, 'a-only'))
    expect(aRow[0]?.tenantId).toBe(TENANT_A)
  })

  it('throws ScopeViolation for an unregistered table', async () => {
    const db = await createFixture()
    const { scopeQuerier } = fk()
    const scoped = scopeQuerier(db, TENANT_A)
    expect(() => scoped.select().from(unregisteredTable)).toThrow(ScopeViolationError)
  })

  it('throws ScopeViolation for a registered table missing the tenant column', async () => {
    const db = await createFixture()
    const { scopeQuerier } = createFkIsolation<Schema>({
      tables: [missingColumnTable],
    })
    const scoped = scopeQuerier(db, TENANT_A)
    expect(() => scoped.select().from(missingColumnTable)).toThrow(ScopeViolationError)
  })

  it('throws ScopeViolation on raw execute escape attempt', () => {
    const db = {} as never
    const { scopeQuerier } = fk()
    const scoped = scopeQuerier(db, TENANT_A) as ScopedQuerier & {
      execute: unknown
    }
    expect(() => scoped.execute).toThrow(ScopeViolationError)
  })

  it('throws ScopeViolation on $client escape attempt', () => {
    const db = {} as never
    const { scopeQuerier } = fk()
    const scoped = scopeQuerier(db, TENANT_A) as ScopedQuerier & {
      $client: unknown
    }
    expect(() => scoped.$client).toThrow(ScopeViolationError)
  })

  it('honours a configurable tenant column name', async () => {
    const client = new PGlite()
    onTestFinished(() => client.close())
    const db = withTransactionIdentity(drizzle(client, { schema }))
    await client.exec(`
      CREATE TABLE isolation_org_items (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        org_id uuid NOT NULL,
        label text NOT NULL
      );
    `)
    await db.insert(orgIdTable).values({ orgId: TENANT_A, label: 'scoped' })
    const { scopeQuerier } = createFkIsolation<Schema, 'org_id'>({
      column: 'org_id',
      tables: [orgIdTable],
    })
    const scoped = scopeQuerier(db, TENANT_A)
    const rows = (await scoped.select().from(orgIdTable)) as Array<{ label: string }>
    expect(rows).toHaveLength(1)
    expect(rows[0]?.label).toBe('scoped')
  })

  it('built package subpath throws the same ScopeViolationError class exported by the barrel', () => {
    const output = execFileSync(process.execPath, [
      fileURLToPath(new URL('../tests/check-built-isolation.mjs', import.meta.url)),
    ], { timeout: 20_000, killSignal: 'SIGKILL', maxBuffer: 16 * 1024, encoding: 'utf8' })

    expect(output.trim()).toBe('built tenancy constructor identity passed')
  })
})
