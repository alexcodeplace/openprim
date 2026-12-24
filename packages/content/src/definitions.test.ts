import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Actor } from '@openprim/util/actor'
import { bothDatabases } from './d1-harness.js'
import type { ContentDefinitionAuthorization, ContentDefinitionEvent } from './definition-lifecycle.js'
import * as definitions from './definitions.js'
import { bookType } from './lifecycle.test-helpers.js'
import { registerContentTypes } from './register.js'
import { resolveContentType, resolveContentTypes, defineContentType } from './registry.js'
import { readRows } from './rows.js'
import { defineContentStatus, resolveContentStatus, resolveContentStatuses, type ContentStatusDefinition } from './status.js'
import { pushSchema } from './tables.js'

const actor: Actor = { userId: 'admin', capabilities: ['definitions'] }
const status = (key: string): ContentStatusDefinition => ({
  key, label: key, published: false, internal: false, excludeFromSearch: true, publiclyQueryable: false,
  showInAdminAll: true, showInAdminStatusFilter: true, dateLabel: 'lastModified', transitionInput: 'none',
})
const book = { ...bookType(), statusKeys: ['draft'] }

describe.each(await bothDatabases())('changes of types and statuses on %s', (_name, { db, stop }) => {
  beforeAll(async () => {
    await pushSchema(db)
    for (const table of ['definition_log', 'definition_rights']) await db.execute(sql.raw(`CREATE TABLE ${table} (what TEXT NOT NULL)`))
    await db.execute(sql`INSERT INTO definition_rights (what) VALUES ('admin')`)
  })
  afterAll(() => stop())

  const authorization: ContentDefinitionAuthorization = {
    async assert(tx, { userId }) {
      if ((await readRows(tx, sql`SELECT what FROM definition_rights WHERE what = ${userId}`)).length === 0) throw new Error('not allowed')
      return { policyVersion: 'v1' }
    },
  }
  const events: ContentDefinitionEvent[] = []
  const options = {
    authorization,
    onChange: (event: ContentDefinitionEvent) => {
      events.push(event)
      return [sql`INSERT INTO definition_log (what) VALUES (${event.kind})`]
    },
  }

  it('creates, changes and deletes with the same calls', async () => {
    await definitions.createContentStatus(db, actor, { definition: status('draft'), operationId: 'draft' }, options)
    const type = await definitions.createContentType(db, actor, { definition: book, operationId: 'book' }, options)
    expect(await definitions.createContentType(db, actor, { definition: book, operationId: 'book' }, options)).toEqual(type)
    expect(await resolveContentType(db, 'book')).toMatchObject({ key: 'book', origin: 'db', revision: 1 })

    const strategies = [{ kind: 'reject' }] as const
    const { token } = await definitions.previewContentTypeChange(db, actor, { key: 'book', expectedVersion: 1, patch: { description: 'Paper' }, strategies }, options)
    const change = { impactToken: token, operationId: 'book-2', strategies }
    expect(await definitions.applyContentTypeChange(db, actor, change, options)).toMatchObject({ revision: 2, description: 'Paper' })
    expect(await definitions.applyContentTypeChange(db, actor, change, options)).toMatchObject({ revision: 2 })

    await definitions.createContentStatus(db, actor, { definition: status('review'), operationId: 'review' }, options)
    const strategy = { kind: 'reject' } as const
    const impact = await definitions.previewContentStatusChange(db, actor, { key: 'review', expectedVersion: 1, patch: { label: 'Look at it' }, strategy }, options)
    expect(await definitions.applyContentStatusChange(db, actor, { impactToken: impact.token, operationId: 'review-2', strategy }, options)).toMatchObject({ label: 'Look at it' })

    const kinds = ['dbDefinitionCreated', 'dbDefinitionCreated', 'dbDefinitionChanged', 'dbDefinitionCreated', 'dbDefinitionChanged']
    expect(events.map(({ kind }) => kind)).toEqual(kinds)
    expect(await readRows(db, sql`SELECT what FROM definition_log`)).toHaveLength(kinds.length)
  })

  it('saves nothing when a query of yours fails, or without the right', async () => {
    const input = { definition: status('broken'), operationId: 'broken' }
    await expect(definitions.createContentStatus(db, actor, input, { authorization, onChange: () => [sql`INSERT INTO definition_log (what) VALUES (NULL)`] })).rejects.toThrow()
    await expect(definitions.createContentStatus(db, { ...actor, userId: 'other' }, input, options)).rejects.toThrow('not allowed')
    await expect(resolveContentStatus(db, 'broken')).rejects.toMatchObject({ code: 'definition-not-found' })
  })

  it('brings in the types and statuses of your code', async () => {
    const plan = {
      next: { version: 'v1', types: [defineContentType({ ...book, key: 'page', rest: false })], statuses: [defineContentStatus(status('draft'))] },
      typeStrategies: {}, statusStrategies: {},
    }
    const expectedCurrentVersion = await definitions.readContentCodeRegistryVersion(db, actor, options)
    const notThisType: ContentDefinitionAuthorization = { assert: async (_db, _actor, _action, key) => {
      if (key === 'page') throw new Error('not this type')
      return { policyVersion: 'v1' }
    } }
    await expect(definitions.previewContentCodeReconciliation(db, actor, { ...plan, expectedCurrentVersion }, { authorization: notThisType })).rejects.toThrow('not this type')
    const { token } = await definitions.previewContentCodeReconciliation(db, actor, { ...plan, expectedCurrentVersion }, options)
    await definitions.applyContentCodeReconciliation(db, actor, { ...plan, planToken: token, operationId: 'code-v1' }, options)
    expect(await resolveContentType(db, 'page')).toMatchObject({ origin: 'code', active: true })
    expect(events.at(-1)).toMatchObject({ kind: 'codeRegistryReconciled', toVersion: 'v1' })
    expect(await definitions.readContentCodeRegistryVersion(db, actor, options)).not.toBe(expectedCurrentVersion)
  })

  it('leaves out what an unfinished import brought in', async () => {
    for (const kind of ['type', 'status']) await db.execute(sql`UPDATE ${sql.identifier(`content_${kind}_definitions`)} SET host_session_id = 'unfinished' WHERE key IN ('book', 'review')`)
    expect((await resolveContentTypes(db)).map(({ key }) => key)).toEqual(['page'])
    expect((await resolveContentStatuses(db)).map(({ key }) => key)).toEqual(['draft'])
    await expect(resolveContentType(db, 'book')).rejects.toMatchObject({ code: 'definition-not-found' })
  })

  it('lets a type come back that was deleted', async () => {
    const short = defineContentType({ key: 'short', name: 'Short', public: false })
    const { origin: _origin, ...definition } = short
    await definitions.createContentType(db, actor, { definition, operationId: 'short' }, options)
    const strategies = [{ kind: 'reject' }] as const
    const { token } = await definitions.previewContentTypeChange(db, actor, { key: 'short', expectedVersion: 1, delete: true, strategies }, options)
    expect(await definitions.applyContentTypeChange(db, actor, { impactToken: token, operationId: 'short-gone', strategies }, options)).toBeNull()
    await registerContentTypes(db, [short], { statuses: [] })
    expect(await resolveContentType(db, 'short')).toMatchObject({ origin: 'code', version: 1, revision: 3 })
  })
})
