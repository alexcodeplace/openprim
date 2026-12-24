import { PGlite } from '@electric-sql/pglite'
import { withTransactionIdentity } from '@openprim/db'
import { getTableName, is, Table } from 'drizzle-orm'
import { Cache, type MutationOption } from 'drizzle-orm/cache/core'
import { drizzle } from 'drizzle-orm/pglite'
import { pgTable, text } from 'drizzle-orm/pg-core'
import { describe, expect, it, onTestFinished } from 'vitest'
import { createFkIsolation, tenantCacheTag } from './isolation-fk.js'

const items = pgTable('cached_items', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  label: text('label').notNull(),
})

/** Keeps every entry until its key or one of its tables is cleared. */
class MapCache extends Cache {
  readonly entries = new Map<string, { rows: unknown[]; tables: string[] }>()
  constructor(readonly mode: 'explicit' | 'all') { super() }
  override strategy() { return this.mode }
  override async get(key: string) { return this.entries.get(key)?.rows }
  override async put(key: string, rows: unknown[], tables: string[]) { this.entries.set(key, { rows, tables }) }
  override async onMutate({ tags = [], tables = [] }: MutationOption) {
    for (const tag of [tags].flat()) this.entries.delete(tag)
    const names = [tables].flat().map((table) => is(table, Table) ? getTableName(table) : table)
    for (const [key, entry] of this.entries) if (entry.tables.some((name) => names.includes(name))) this.entries.delete(key)
  }
}

type CacheConfig = false | { tag?: string; autoInvalidate?: boolean; config?: { ex: number } }
type Rows = PromiseLike<Array<{ label: string }>>
type Cached = { $withCache: (config?: CacheConfig) => Rows & Cached & { prepare: (name: string) => { execute: () => Rows } } }

async function setup(mode: 'explicit' | 'all' = 'explicit', tenants = ['acme', 'globex']) {
  const client = new PGlite()
  onTestFinished(() => client.close())
  const cache = new MapCache(mode)
  const db = withTransactionIdentity(drizzle(client, { cache }))
  await client.exec('CREATE TABLE cached_items (id text PRIMARY KEY, tenant_id text NOT NULL, label text NOT NULL)')
  await db.insert(items).values(tenants.map((tenantId) => ({ id: tenantId, tenantId, label: `of ${tenantId}` })))
  const scope = (tenantId: string) => createFkIsolation({ tables: [items] }).scopeQuerier(db, tenantId)
  const select = (tenantId: string) => scope(tenantId).select({ label: items.label }).from(items) as Cached & PromiseLike<unknown>
  // A change the cache does not hear about, so a cached answer stays the old one.
  const changeUnseen = (label: string) => client.query('UPDATE cached_items SET label = $1', [label])
  const plain = () => db.select({ label: items.label }).from(items)
  const around = (tenantId: string) => db.select().from((select(tenantId) as unknown as ReturnType<typeof plain>).as('own'))
  return { db, cache, scope, select, around, changeUnseen }
}

describe('cached queries of two tenants', () => {
  const configs: Array<[string, CacheConfig | undefined]> = [
    ['no config', undefined],
    ['false', false],
    ['a tag', { tag: 'items' }],
    ['an empty tag', { tag: '' }],
    ['a tag without autoInvalidate', { tag: 'items', autoInvalidate: false }],
    ['a tag with a config', { tag: 'items', config: { ex: 60 } }],
    ['autoInvalidate off', { autoInvalidate: false }],
    ['only a config', { config: { ex: 60 } }],
  ]
  it.each((['explicit', 'all'] as const).flatMap((mode) => configs.map(([name, config]) => [mode, name, config] as const)))(
    'stay apart with strategy %s and %s', async (mode, _name, config) => {
      const { select } = await setup(mode)
      for (let round = 0; round < 2; round++) {
        expect(await select('acme').$withCache(config)).toEqual([{ label: 'of acme' }])
        expect(await select('globex').$withCache(config)).toEqual([{ label: 'of globex' }])
      }
    },
  )

  it('stay apart when the cache takes every query', async () => {
    const { select } = await setup('all')
    for (let round = 0; round < 2; round++) {
      expect(await select('acme')).toEqual([{ label: 'of acme' }])
      expect(await select('globex')).toEqual([{ label: 'of globex' }])
    }
  })

  it('are read again with false, even when the cache takes every query', async () => {
    const { select, changeUnseen } = await setup('all')
    await select('acme')
    await changeUnseen('new')
    expect(await select('acme')).toEqual([{ label: 'of acme' }])
    expect(await select('acme').$withCache(false)).toEqual([{ label: 'new' }])
  })

  it('stay apart when tenant and tag join to the same text', async () => {
    const { select } = await setup('explicit', ['a:b', 'a'])
    expect(await select('a:b').$withCache({ tag: 'c' })).toEqual([{ label: 'of a:b' }])
    expect(await select('a').$withCache({ tag: 'b:c' })).toEqual([{ label: 'of a' }])
  })

  it('stay apart when a query with a tag is prepared', async () => {
    const { select } = await setup()
    const prepared = (tenantId: string) => select(tenantId).$withCache({ tag: 'items' }).prepare(`items_${tenantId}`)
    const [acme, globex] = [prepared('acme'), prepared('globex')]
    for (let round = 0; round < 2; round++) {
      expect(await acme.execute()).toEqual([{ label: 'of acme' }])
      expect(await globex.execute()).toEqual([{ label: 'of globex' }])
    }
  })

  it('use the last tag when a query gets two', async () => {
    const { cache, select } = await setup()
    const read = (tenantId: string) => select(tenantId).$withCache({ tag: 'first' }).$withCache({ tag: 'last' })
    expect(await read('acme')).toEqual([{ label: 'of acme' }])
    expect(await read('globex')).toEqual([{ label: 'of globex' }])
    expect([...cache.entries.keys()]).toEqual([tenantCacheTag('acme', 'last'), tenantCacheTag('globex', 'last')])
  })

  it('stay apart in a query around a scoped one that uses tenantCacheTag', async () => {
    const { db, around, changeUnseen } = await setup()
    const read = (tenantId: string) => around(tenantId).$withCache({ tag: tenantCacheTag(tenantId, 'items'), autoInvalidate: false })
    expect(await read('acme')).toEqual([{ label: 'of acme' }])
    expect(await read('globex')).toEqual([{ label: 'of globex' }])

    await changeUnseen('new')
    await db.$cache.invalidate({ tags: tenantCacheTag('acme', 'items') })
    expect(await read('acme')).toEqual([{ label: 'new' }])
    expect(await read('globex')).toEqual([{ label: 'of globex' }])
  })

  it('have keys that no other tenant and tag can produce', () => {
    expect(tenantCacheTag('a:b', 'c')).not.toBe(tenantCacheTag('a', 'b:c'))
    expect(tenantCacheTag('a","b', 'c')).not.toBe(tenantCacheTag('a', 'b","c'))
  })
})

describe('clearing the cache', () => {
  it('serves a tag from the cache until tenantCacheTag clears it, for that tenant only', async () => {
    const { db, select, changeUnseen } = await setup()
    const read = (tenantId: string) => select(tenantId).$withCache({ tag: 'items', autoInvalidate: false })
    await read('acme')
    await read('globex')
    await changeUnseen('new')
    expect(await read('acme')).toEqual([{ label: 'of acme' }])

    await db.$cache.invalidate({ tags: tenantCacheTag('acme', 'items') })
    expect(await read('acme')).toEqual([{ label: 'new' }])
    expect(await read('globex')).toEqual([{ label: 'of globex' }])
  })

  it('clears a tag when a scoped write changes the table', async () => {
    const { scope, select } = await setup()
    await select('acme').$withCache({ tag: 'items' })
    await scope('acme').update(items).set({ label: 'written' })
    expect(await select('acme').$withCache({ tag: 'items' })).toEqual([{ label: 'written' }])
  })
})
