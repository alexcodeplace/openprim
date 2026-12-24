import { d1, type D1Client } from '@openprim/db/d1'
import { sql } from 'drizzle-orm'
import { Miniflare } from 'miniflare'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineFieldGroup } from './index.js'
import { prepareCreateFieldGroupD1 } from './definition-lifecycle.js'
import { fieldsRecursiveEavForwardMigrationSql } from './migrations/recursive-eav.js'
import { fieldsRuntimeMigrationSql } from './revisions.js'
import type { FieldGroup } from './schema.js'
import type { FieldsContext } from './types.js'

const group: FieldGroup = {
  key: 'profile',
  title: 'Profile',
  active: true,
  location: [[{ parameter: 'entityType', operator: 'eq', value: 'content' }]],
  fields: [{ key: 'title', name: 'title', label: 'Title', type: 'text', settings: { maxLength: 100 } }],
}
const admin: FieldsContext = {
  actor: { userId: 'editorial-admin', capabilities: ['fields.manage'] },
  authorization: {
    assert: () => undefined,
    assertDefinitionMigration: () => ({ policyVersion: 'fixture-policy' }),
  },
}
const input = {
  operationId: 'create:profile',
  prepareAuthority: (db: Pick<D1Client, 'prepare'>) => [db.prepare(sql`SELECT CASE WHEN EXISTS (
    SELECT 1 FROM fixture_authority WHERE allowed = 1
  ) THEN 1 ELSE json_extract('fixture authority removed', '$') END`)],
}

describe('native D1 field group creation', () => {
  let runtime: Miniflare
  let db: D1Client

  beforeAll(async () => {
    runtime = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok") } }',
      d1Databases: { DB: 'field-group-creation' },
    })
    db = d1(await runtime.getD1Database('DB'))
    await db.execute(sql`CREATE TABLE field_values (id TEXT PRIMARY KEY, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL,
      group_id TEXT NOT NULL, field_key TEXT NOT NULL, ordinal INTEGER NOT NULL, value_text TEXT, value_num REAL,
      value_bool INTEGER, value_date TEXT, ref_type TEXT, ref_id TEXT, ref_meta TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`)
    await db.execute(sql`CREATE TABLE field_groups (id TEXT PRIMARY KEY, key TEXT NOT NULL, definition TEXT, created_at TEXT, updated_at TEXT)`)
    for (const statement of [...fieldsRecursiveEavForwardMigrationSql('d1'), ...fieldsRuntimeMigrationSql('d1')]) {
      await db.execute(sql.raw(statement))
    }
    await db.execute(sql`CREATE TABLE fixture_authority (allowed INTEGER NOT NULL)`)
    await db.execute(sql`INSERT INTO fixture_authority VALUES (1)`)
  })

  beforeEach(async () => {
    await db.execute(sql`DELETE FROM fields_operation_receipts`)
    await db.execute(sql`DELETE FROM field_definition_versions`)
    await db.execute(sql`DELETE FROM field_group_definitions`)
    await db.execute(sql`UPDATE fixture_authority SET allowed = 1`)
  })

  afterAll(async () => { await runtime?.dispose() })

  it('commits one current row, immutable definition, and scoped receipt under concurrent exact input', async () => {
    const first = await prepareCreateFieldGroupD1(db, group, admin, input)
    const concurrent = await prepareCreateFieldGroupD1(db, group, admin, input)
    expect(await db.execute(sql`SELECT key FROM field_group_definitions`)).toEqual([])
    await db.batch(first.items)
    await expect(db.batch(concurrent.items)).rejects.toThrow()
    const replay = await prepareCreateFieldGroupD1(db, group, admin, input)
    await db.batch(replay.items)
    expect(replay.result).toEqual(first.result)
    expect(first.result).toMatchObject({ key: 'profile', revision: 1, version: 1 })
    expect(await db.execute(sql`SELECT key FROM field_group_definitions`)).toEqual([{ key: 'profile' }])
    expect(await db.execute(sql`SELECT group_key, revision FROM field_definition_versions`))
      .toEqual([{ group_key: 'profile', revision: 1 }])
    expect(await db.execute(sql`SELECT principal_scope FROM fields_operation_receipts`))
      .toEqual([{ principal_scope: 'principal:editorial-admin' }])
    await expect(prepareCreateFieldGroupD1(db, { ...group, title: 'Changed' }, admin, input))
      .rejects.toMatchObject({ code: 'operation-conflict' })
  })

  it('takes many checks of the app into the same batch', async () => {
    const many: typeof input = { ...input, operationId: 'create-with-many-checks', prepareAuthority: (client) => Array.from({ length: 120 }, () => client.prepare(sql`SELECT 1 AS ok`)) }
    const created = await prepareCreateFieldGroupD1(db, group, admin, many)
    await db.batch(created.items)
    expect(await db.execute(sql`SELECT key FROM field_group_definitions`)).toEqual([{ key: 'profile' }])
  })

  it('denies before accessing definition or receipt evidence and refuses code collisions', async () => {
    const execute = vi.fn()
    const client: Pick<D1Client, 'prepare' | 'execute'> = {
      prepare: db.prepare.bind(db),
      execute: (query) => {
        execute(query)
        return db.execute(query)
      },
    }
    const denied: FieldsContext = {
      ...admin,
      authorization: {
        assert: () => { throw new Error('denied') },
        assertDefinitionMigration: () => ({ policyVersion: 'fixture-policy' }),
      },
    }
    await expect(prepareCreateFieldGroupD1(client, group, denied, input)).rejects.toMatchObject({ code: 'access-denied' })
    await expect(prepareCreateFieldGroupD1(client, group, admin, { ...input, codeGroups: [defineFieldGroup(group)] }))
      .rejects.toMatchObject({ code: 'validation' })
    await expect(prepareCreateFieldGroupD1(client, group, admin, { ...input, prepareAuthority: () => [] }))
      .rejects.toMatchObject({ code: 'capability-unavailable' })
    await expect(prepareCreateFieldGroupD1(client, { ...group, key: 'invalid-key' }, admin, input))
      .rejects.toMatchObject({ code: 'validation', field: 'definition.key' })
    expect(execute).not.toHaveBeenCalled()
  })

  it('rolls back the group, revision, and receipt when current authority changes or a late effect fails', async () => {
    const first = await prepareCreateFieldGroupD1(db, group, admin, input)
    await db.execute(sql`UPDATE fixture_authority SET allowed = 0`)
    await expect(db.batch(first.items)).rejects.toThrow()
    await db.execute(sql`UPDATE fixture_authority SET allowed = 1`)
    const second = await prepareCreateFieldGroupD1(db, group, admin, input)
    const fail = db.prepare(sql`SELECT json_extract('host effect failed', '$')`)
    await expect(db.batch([...second.items, fail])).rejects.toThrow()
    expect(await db.execute(sql`SELECT key FROM field_group_definitions`)).toEqual([])
    expect(await db.execute(sql`SELECT group_key FROM field_definition_versions`)).toEqual([])
    expect(await db.execute(sql`SELECT operation_id FROM fields_operation_receipts`)).toEqual([])
  })

  it('reproves the current definition and the creation receipt on replay', async () => {
    const first = await prepareCreateFieldGroupD1(db, group, admin, input)
    await db.batch(first.items)
    const replay = await prepareCreateFieldGroupD1(db, group, admin, input)
    await db.execute(sql`UPDATE field_group_definitions SET active = 0 WHERE key = 'profile'`)
    await expect(db.batch(replay.items)).rejects.toThrow()
    await db.execute(sql`UPDATE field_group_definitions SET active = 1 WHERE key = 'profile'`)
    const historyReplay = await prepareCreateFieldGroupD1(db, group, admin, input)
    await db.execute(sql`UPDATE field_definition_versions SET canonical_hash = 'changed-fixture'`)
    await expect(db.batch(historyReplay.items)).rejects.toThrow()
    await db.execute(sql`UPDATE field_definition_versions SET canonical_hash =
      (SELECT canonical_hash FROM field_group_definitions WHERE key = 'profile')`)
    const receiptReplay = await prepareCreateFieldGroupD1(db, group, admin, input)
    await db.execute(sql`DELETE FROM fields_operation_receipts`)
    await expect(db.batch(receiptReplay.items)).rejects.toThrow()
  })
})
