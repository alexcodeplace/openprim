import { PGlite } from '@electric-sql/pglite'
import { withTransactionIdentity, type TransactionalDatabase } from '@openprim/db'
import { asc, exists, inArray, sql, type SQLWrapper } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/pglite'
import { pgTable, text } from 'drizzle-orm/pg-core'
import { describe, expect, it, onTestFinished } from 'vitest'
import { ScopeViolationError } from './index.js'
import { createFkIsolation } from './isolation-fk.js'

/** Its column keys are names of methods and properties of a query. */
const notes = pgTable('scoped_notes', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  config: text('config_text').notNull(),
  session: text('session_text').notNull(),
  where: text('where_text').notNull(),
  prepare: text('prepare_text').notNull(),
})
const copies = pgTable('note_copies', { id: text('id').primaryKey(), config: text('config_text').notNull() })
const schema = { notes, copies }

async function setup() {
  const client = new PGlite()
  onTestFinished(() => client.close())
  const db = withTransactionIdentity(drizzle(client, { schema }))
  await client.exec(`
    CREATE TABLE scoped_notes (
      id text PRIMARY KEY, tenant_id text NOT NULL, config_text text NOT NULL,
      session_text text NOT NULL, where_text text NOT NULL, prepare_text text NOT NULL
    );
    CREATE TABLE note_copies (id text PRIMARY KEY, config_text text NOT NULL);
  `)
  const row = (id: string, tenantId: string) => ({ id, tenantId, config: 'c', session: 's', where: 'w', prepare: 'p' })
  await db.insert(notes).values([row('a1', 'acme'), row('a2', 'acme'), row('g1', 'globex')])
  const scoped = createFkIsolation<typeof schema>({ tables: [notes] }).scopeQuerier(db, 'acme')
  const all = () => db.select().from(notes).$dynamic()
  const ids = () => db.select({ id: notes.id }).from(notes).$dynamic()
  return {
    db,
    scoped,
    own: () => scoped.select().from(notes) as unknown as ReturnType<typeof all>,
    ownIds: () => scoped.select({ id: notes.id }).from(notes) as unknown as ReturnType<typeof ids>,
  }
}
const mine = [{ id: 'a1' }, { id: 'a2' }]

describe('what a scoped query refuses', () => {
  const running = ['_prepare', 'catch', 'execute', 'finally', 'getSQL', 'getSelectedFields', 'prepare', 'then', 'toSQL']
  const row = { id: 'n', config: 'c', session: 's', where: 'w', prepare: 'p' }
  it.each([
    ['select', [...running, '$dynamic', '$withCache', '_', 'as', 'for', 'groupBy', 'having', 'limit', 'offset', 'orderBy', 'where']],
    ['insert', [...running, '$dynamic', 'onConflictDoNothing', 'onConflictDoUpdate', 'returning']],
    ['update', [...running, '$dynamic', 'returning', 'where']],
    ['delete', [...running, '$dynamic', 'returning', 'where']],
    ['prepared', ['execute', 'getQuery', 'isResponseInArrayMode', 'mapResult']],
  ])('throws ScopeViolation for every other name of %s', async (kind, allowed) => {
    const { db, scoped, own } = await setup()
    const [plain, query] = {
      select: () => [db.select().from(notes), own()],
      insert: () => [db.insert(notes).values({ ...row, tenantId: 'acme' }), scoped.insert(notes).values(row)],
      update: () => [db.update(notes).set({ config: 'x' }), scoped.update(notes).set({ config: 'x' })],
      delete: () => [db.delete(notes), scoped.delete(notes)],
      prepared: () => [db.select().from(notes).prepare('plain'), own().prepare('own')],
    }[kind]!() as [Record<string, unknown>, Record<string, unknown>]
    const names = new Set<string>()
    for (let level: object = plain; level !== Object.prototype; level = Object.getPrototypeOf(level) as object) {
      for (const name of Object.getOwnPropertyNames(level)) if (plain[name] !== undefined) names.add(name)
    }
    const refused = [...names].filter((name) => {
      try { return void query[name] } catch (error) { return error instanceof ScopeViolationError }
    })
    expect([...names].filter((name) => !refused.includes(name)).sort()).toEqual([...allowed].sort())
  })

  it('throws ScopeViolation for a method Drizzle adds later', async () => {
    const { db } = await setup()
    const select = db.select.bind(db)
    const later = new Proxy(db, {
      get: (target, prop, receiver) => prop === 'select'
        ? () => ({ from: () => ({ where: () => ({ everything: () => select().from(notes) }) }) })
        : Reflect.get(target, prop, receiver) as unknown,
    })
    const query = createFkIsolation<typeof schema>({ tables: [notes] }).scopeQuerier(later, 'acme').select().from(notes) as { everything: unknown }
    expect(() => query.everything).toThrow(ScopeViolationError)
  })

  it('cannot be written to or listed', async () => {
    const { ownIds } = await setup()
    const query = ownIds()
    expect(Reflect.set(query, 'config', {})).toBe(false)
    expect(Object.keys(query)).toEqual([])
    expect(Object.getOwnPropertyDescriptor(query, 'session')).toBeUndefined()
    expect(await query.orderBy(asc(notes.id))).toEqual(mine)
  })

  it('hands out only the selected fields and a copy of the prepared query', async () => {
    const { ownIds } = await setup()
    expect(Object.keys((ownIds() as unknown as { _: object })._)).toEqual(['selectedFields'])
    const prepared = ownIds().orderBy(asc(notes.id)).prepare('own_ids')
    prepared.getQuery().params[0] = 'globex'
    expect(await prepared.execute()).toEqual(mine)
    expect(() => (prepared as unknown as { client: unknown }).client).toThrow(ScopeViolationError)
  })
})

describe('what a scoped query keeps', () => {
  it('runs when awaited, executed, chained and prepared', async () => {
    const { ownIds } = await setup()
    const query = () => ownIds().orderBy(asc(notes.id))
    expect(await query()).toEqual(mine)
    expect(await query().execute()).toEqual(mine)
    expect(await query().then((rows) => rows.length)).toBe(2)
    expect(await query().catch(() => []).finally(() => undefined)).toEqual(mine)
    expect(await Promise.all([query()])).toEqual([mine])
    const byId = ownIds().where(sql`${notes.id} = ${sql.placeholder('id')}`).prepare('by_id')
    expect(await byId.execute({ id: 'a2' })).toEqual([{ id: 'a2' }])
    expect(await byId.execute({ id: 'g1' })).toEqual([])
  })

  it('shapes the result', async () => {
    const { ownIds, scoped } = await setup()
    expect(await ownIds().orderBy(asc(notes.id)).limit(1).offset(1).for('update')).toEqual([{ id: 'a2' }])
    const counted = scoped.select({ config: notes.config, n: sql<number>`count(*)::int` }).from(notes) as ReturnType<typeof ownIds>
    expect(await counted.groupBy(notes.config).having(sql`count(*) > 1`)).toEqual([{ config: 'c', n: 2 }])
    expect(await ownIds().$dynamic().where(inArray(notes.id, ['a1', 'g1']))).toEqual([{ id: 'a1' }])
    expect(ownIds().toSQL()).toEqual({
      sql: 'select "id" from "scoped_notes" where "scoped_notes"."tenant_id" = $1', params: ['acme'],
    })
  })

  it('returns what a write changed', async () => {
    const { scoped } = await setup()
    type Returning = { returning: (fields: object) => PromiseLike<unknown[]> }
    const id = { id: notes.id }
    const added = scoped.insert(notes).values({ id: 'a3', config: 'c', session: 's', where: 'w', prepare: 'p' }) as Returning
    expect(await added.returning(id)).toEqual([{ id: 'a3' }])
    expect(await (scoped.update(notes).set({ config: 'x' }) as Returning).returning(id)).toHaveLength(3)
    expect(await (scoped.delete(notes) as unknown as Returning).returning(id)).toHaveLength(3)
  })

  it('works inside another query', async () => {
    const { db, own, ownIds } = await setup()
    const ids = ownIds()
    expect(await db.select({ id: notes.id }).from(notes).where(inArray(notes.id, ids)).orderBy(asc(notes.id))).toEqual(mine)
    expect(await db.select({ id: notes.id }).from(notes).where(exists(ownIds()))).toHaveLength(3)
    expect(await db.$count(ownIds() as unknown as SQLWrapper as never)).toBe(2)

    const columns = { config: 'c', session: 's', where: 'w', prepare: 'p' }
    const sub = own().as('sub')
    expect(await db.select({ config: sub.config, session: sub.session, where: sub.where, prepare: sub.prepare }).from(sub))
      .toEqual([columns, columns])
    const cte = db.$with('cte').as(own())
    expect(await db.with(cte).select({ config: cte.config, session: cte.session, where: cte.where, prepare: cte.prepare }).from(cte))
      .toEqual([columns, columns])
  })

  it('fills another table with insert select', async () => {
    const { db, scoped } = await setup()
    const source = () => db.select({ id: notes.id, config: notes.config }).from(notes)
    await db.insert(copies).select(scoped.select({ id: notes.id, config: notes.config }).from(notes) as unknown as ReturnType<typeof source>)
    expect(await db.select().from(copies).orderBy(asc(copies.id))).toEqual([{ id: 'a1', config: 'c' }, { id: 'a2', config: 'c' }])
  })

  it('gives a Neon batch its two calls', async () => {
    const { ownIds } = await setup()
    const item = ownIds() as unknown as { _prepare: () => { getQuery: () => { sql: string; params: unknown[] }; mapResult: unknown } }
    expect(item._prepare().getQuery()).toMatchObject({ params: ['acme'] })
    expect(item._prepare().mapResult).toBeTypeOf('function')
  })

  it('works on a transaction of @openprim/db', async () => {
    const { db } = await setup()
    const transactional = db as unknown as TransactionalDatabase<typeof schema>
    const rows = await transactional.transaction(async (tx) => {
      const scoped = createFkIsolation<typeof schema>({ tables: [notes] }).scopeQuerier(tx, 'acme')
      await scoped.update(notes).set({ config: 'from tx' })
      const query = scoped.select({ id: notes.id, config: notes.config }).from(notes) as { orderBy: (by: unknown) => PromiseLike<unknown[]> }
      return await query.orderBy(asc(notes.id))
    })
    expect(rows).toEqual([{ id: 'a1', config: 'from tx' }, { id: 'a2', config: 'from tx' }])
  })
})
