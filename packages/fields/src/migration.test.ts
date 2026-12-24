import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bothDatabases } from './d1-harness.js'
import { moveOldFields, pushSchema } from './migrate.js'
import { oldFieldsTablesSql } from './migrations/old-tables.js'
import { escapeFieldPathSegment, planFieldsRecursiveEavMigration } from './migrations/recursive-eav.js'
import type { SimpleFieldGroup } from './model.js'
import { rowsOf } from './one-write.js'
import { queryEntities } from './query.js'
import { getValues, setValues } from './record-values.js'
import type { FlatFieldValue } from './schema.js'

const IDS = {
  title: '11111111-1111-4111-8111-111111111111',
  count: '22222222-2222-4222-8222-222222222222',
  related: '33333333-3333-4333-8333-333333333333',
  size40: '44444444-4444-4444-8444-444444444444',
  size41: '55555555-5555-4555-8555-555555555555',
} as const
const CREATED = new Date('2026-08-01T12:00:00.000Z')
const UPDATED = new Date('2026-08-07T12:00:00.000Z')

const group = {
  key: 'legacy_group', label: 'Legacy group', location: { entityType: 'content' },
  fields: [
    { type: 'text', key: 'title', label: 'Title' },
    { type: 'number', key: 'count', label: 'Count' },
    { type: 'relationship', key: 'related', label: 'Related', targetEntityType: 'content' },
    { type: 'select', key: 'sizes', label: 'Sizes', multiple: true, options: [
      { value: '40', label: '40' }, { value: '41', label: '41' },
    ] },
  ],
} satisfies SimpleFieldGroup

const corpus: readonly FlatFieldValue[] = Object.freeze([
  Object.freeze({ id: IDS.title, entityType: 'content', entityId: 'entry-1', groupId: 'legacy_group', fieldKey: 'title', ordinal: 0, valueText: 'Preserved', valueNum: null, valueBool: null, valueDate: null, refType: null, refId: null, refMeta: null, createdAt: CREATED, updatedAt: UPDATED }),
  Object.freeze({ id: IDS.count, entityType: 'content', entityId: 'entry-1', groupId: 'legacy_group', fieldKey: 'count', ordinal: 0, valueText: null, valueNum: '42.50', valueBool: null, valueDate: null, refType: null, refId: null, refMeta: null, createdAt: CREATED, updatedAt: UPDATED }),
  Object.freeze({ id: IDS.related, entityType: 'content', entityId: 'entry-1', groupId: 'legacy_group', fieldKey: 'related', ordinal: 0, valueText: null, valueNum: null, valueBool: null, valueDate: null, refType: 'content', refId: 'entry-2', refMeta: { label: 'Related entry' }, createdAt: CREATED, updatedAt: UPDATED }),
  Object.freeze({ id: IDS.size40, entityType: 'content', entityId: 'entry-1', groupId: 'legacy_group', fieldKey: 'sizes', ordinal: 0, valueText: '40', valueNum: null, valueBool: null, valueDate: null, refType: null, refId: null, refMeta: null, createdAt: CREATED, updatedAt: UPDATED }),
  Object.freeze({ id: IDS.size41, entityType: 'content', entityId: 'entry-1', groupId: 'legacy_group', fieldKey: 'sizes', ordinal: 1, valueText: '41', valueNum: null, valueBool: null, valueDate: null, refType: null, refId: null, refMeta: null, createdAt: CREATED, updatedAt: UPDATED }),
])

describe('the plan for older values', () => {
  it('makes one node of each field', async () => {
    expect(escapeFieldPathSegment('a~/b')).toBe('a~0~1b')
    const plan = await planFieldsRecursiveEavMigration(corpus, [group])
    expect([plan.source.count, plan.target.count]).toEqual([5, 4])
    expect(plan.nodes.find((node) => node.fieldKey === 'sizes')).toMatchObject({ path: '/f:sizes', ordinal: 3, legacySourceIds: [IDS.size40, IDS.size41] })
    expect(plan.nodes.find((node) => node.fieldKey === 'count')).toMatchObject({ valueNumber: 42.5 })
  })

  it('needs the group and the field of every value', async () => {
    await expect(planFieldsRecursiveEavMigration(corpus, [])).rejects.toThrow('references missing group')
    const incomplete = { ...group, fields: group.fields.filter((field) => field.key !== 'title') }
    await expect(planFieldsRecursiveEavMigration(corpus, [incomplete])).rejects.toThrow('references missing historical field')
  })
})

const D1_OLD_TABLES = [
  `CREATE TABLE field_values (id TEXT PRIMARY KEY, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL, group_id TEXT NOT NULL, field_key TEXT NOT NULL,
    ordinal INTEGER NOT NULL DEFAULT 0, value_text TEXT, value_num TEXT, value_bool INTEGER, value_date TEXT, ref_type TEXT, ref_id TEXT, ref_meta TEXT,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE TABLE field_groups (id TEXT PRIMARY KEY, entity_type TEXT NOT NULL, sub_type TEXT, key TEXT NOT NULL, label TEXT NOT NULL, fields TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
]
const GROUP_ID = '99999999-9999-4999-8999-999999999999'
const files = {
  key: 'files', label: 'Files', location: { entityType: 'content' },
  fields: [
    { type: 'media', key: 'manual', label: 'Manual' }, { type: 'media', key: 'photos', label: 'Photos', multiple: true },
    { type: 'relationship', key: 'tags', label: 'Tags', targetEntityType: 'tag', multiple: true }, { type: 'date', key: 'day', label: 'Day' },
    { type: 'boolean', key: 'open', label: 'Open' },
  ],
} satisfies SimpleFieldGroup

describe.each(await bothDatabases())('moving older fields on %s', (name, { db, teardown }) => {
  let next = 0
  async function save(entityId: string, groupId: string, fieldKey: string, value: Partial<FlatFieldValue>, ordinal = 0) {
    const now = CREATED.toISOString(), id = `88888888-8888-4888-8888-${String(++next).padStart(12, '0')}`
    await db.execute(sql`INSERT INTO field_values (id, entity_type, entity_id, group_id, field_key, ordinal, value_text, value_num, value_bool, value_date,
      ref_type, ref_id, ref_meta, created_at, updated_at) VALUES (${id}, 'content', ${entityId}, ${groupId}, ${fieldKey}, ${ordinal}, ${value.valueText ?? null},
      ${value.valueNum ?? null}, ${value.valueBool ?? null}, ${value.valueDate?.toISOString() ?? null}, ${value.refType ?? null}, ${value.refId ?? null},
      ${value.refMeta ? JSON.stringify(value.refMeta) : null}, ${now}, ${now})`)
  }

  beforeAll(async () => {
    await pushSchema(db)
    expect(await moveOldFields(db)).toEqual({ done: true, moved: 0, skipped: [] })
    for (const statement of name === 'D1' ? D1_OLD_TABLES : oldFieldsTablesSql().split(';').filter((each) => each.trim())) await db.execute(sql.raw(statement))
    await db.execute(sql`INSERT INTO field_groups (id, entity_type, key, label, fields, position, created_at, updated_at)
      VALUES (${GROUP_ID}, 'content', 'files', 'Files', ${JSON.stringify(files.fields)}, 2, ${CREATED.toISOString()}, ${CREATED.toISOString()})`)
    for (const { entityId, groupId, fieldKey, ordinal, ...value } of corpus) await save(entityId, groupId, fieldKey, value, ordinal)
    await save('entry-1', 'files', 'manual', { refType: 'media', refId: 'm1.pdf', refMeta: { url: '/m1.pdf', mime: 'application/pdf' } })
    await save('entry-1', GROUP_ID, 'photos', { refType: 'media', refId: 'a.jpg' }, 0)
    await save('entry-1', GROUP_ID, 'photos', { refType: 'media', refId: 'b.jpg' }, 1)
    await save('entry-1', 'files', 'tags', { refType: 'tag', refId: 't1' })
    await save('entry-1', 'files', 'day', { valueDate: new Date('2026-05-04T00:00:00Z') })
    await save('entry-1', 'files', 'open', { valueBool: false })
    await save('entry-2', 'gone_group', 'title', { valueText: 'Nobody knows my group' })
    await save('entry-3', 'legacy_group', 'title', { valueText: 'Older text' })
  })
  afterAll(() => teardown())

  it('copies the values in the shape that fields have now, once', async () => {
    expect(await moveOldFields(db, { groups: [group] })).toEqual({ done: true, moved: 10, skipped: ['gone_group.title'] })
    expect((await getValues(db, { type: 'content', id: 'entry-1' })).values).toEqual({
      legacy_group: { title: 'Preserved', count: 42.5, related: [{ entityType: 'content', id: 'entry-2' }], sizes: ['40', '41'] },
      files: {
        manual: { id: 'm1.pdf', kind: 'file', mimeType: 'application/pdf' }, photos: [{ id: 'a.jpg', kind: 'image' }, { id: 'b.jpg', kind: 'image' }],
        tags: [{ entityType: 'tag', id: 't1' }], day: '2026-05-04', open: false,
      },
    })
    expect(rowsOf(await db.execute(sql`SELECT id FROM field_values`))).toHaveLength(13)

    const editor = { userId: 'u1', capabilities: ['fields.edit'] }
    await setValues(db, editor, { type: 'content', id: 'entry-3' }, { legacy_group: { title: null } })
    await db.execute(sql`DELETE FROM fields_migration_checkpoints WHERE phase = 'copying'`)
    expect(await moveOldFields(db, { groups: [group] })).toEqual({ done: true, moved: 0, skipped: [] })
    expect((await getValues(db, { type: 'content', id: 'entry-3' })).values).toEqual({})
  })

  it('finds moved values, and keeps groups from the database editable', async () => {
    const find = async (facet: Parameters<typeof queryEntities>[1]['facets'][number]) => (await queryEntities(db, { entityType: 'content', facets: [facet] })).entityIds
    expect(await find({ field: 'sizes', op: 'eq', value: '41' })).toEqual(['entry-1'])
    expect(await find({ field: 'sizes', op: 'eq', value: 'text' })).toEqual([])
    expect(await find({ field: 'related', op: 'has-ref', refType: 'content', refId: 'entry-2' })).toEqual(['entry-1'])
    expect(await find({ field: 'tags', op: 'has-ref', refType: 'tag', refId: 't1' })).toEqual(['entry-1'])
    const groups = rowsOf<{ key: string; origin: string }>(await db.execute(sql`SELECT key, origin FROM field_group_definitions ORDER BY key`))
    expect(groups.map(({ key, origin }) => [key, origin])).toEqual([['files', 'db'], ['legacy_group', 'code']])
  })
})
