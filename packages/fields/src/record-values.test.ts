import { sql } from 'drizzle-orm'
import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { isPermissionDeniedError, type Actor } from '@openprim/util/actor'
import { bothDatabases } from './d1-harness.js'
import { isFieldValidationError, isFieldValuesChangedError } from './errors.js'
import { registerFieldGroups } from './groups.js'
import { pushSchema } from './migrate.js'
import type { SimpleFieldGroup } from './model.js'
import { rowsOf } from './one-write.js'
import { queryEntities } from './query.js'
import { getValues, removeValues, setValues } from './record-values.js'
import { fieldGroups, fieldsSchema, fieldValues, type FieldGroup } from './schema.js'

const editor: Actor = { userId: 'u1', capabilities: ['fields.edit'] }
const product: SimpleFieldGroup = {
  key: 'attrs', label: 'Attributes', location: { entityType: 'product' },
  fields: [
    { type: 'text', key: 'material', label: 'Material', maxLength: 20 },
    { type: 'number', key: 'price', label: 'Price' },
    { type: 'boolean', key: 'featured', label: 'Featured' },
    { type: 'select', key: 'colors', label: 'Colors', multiple: true, options: [{ value: 'red', label: 'Red' }, { value: 'blue', label: 'Blue' }] },
    { type: 'relationship', key: 'brand', label: 'Brand', targetEntityType: 'vendor' },
  ],
}
const page: FieldGroup = {
  key: 'sections', title: 'Sections', active: true,
  location: [[{ parameter: 'entityType', operator: 'eq', value: 'content' }, { parameter: 'subType', operator: 'eq', value: 'page' }]],
  fields: [{ key: 'rows', name: 'rows', label: 'Rows', type: 'repeater', settings: { fields: [
    { key: 'text', name: 'text', label: 'Text', type: 'richText', settings: {} },
    { key: 'photo', name: 'photo', label: 'Photo', type: 'image', settings: { return: 'ref' } },
  ] } }],
}
const account: FieldGroup = {
  key: 'account', title: 'Account', active: true, location: [[{ parameter: 'entityType', operator: 'eq', value: 'site' }]],
  fields: [
    { key: 'host', name: 'host', label: 'Host', type: 'text', required: true, settings: {} },
    { key: 'secret', name: 'secret', label: 'Secret', type: 'password', settings: { hasherKey: 'app' } },
  ],
}

describe.each(await bothDatabases())('values of a record on %s', (_name, { db, teardown }) => {
  beforeAll(async () => {
    await pushSchema(db)
    await pushSchema(db) // can run again
    await registerFieldGroups(db, [product, page, account])
  })
  afterAll(() => teardown())
  const p1 = { type: 'product', id: 'p1' }

  it('has every table and column of the schema, except for the two older tables', async () => {
    for (const table of Object.values(fieldsSchema) as PgTable[]) {
      if (table === fieldValues || table === fieldGroups) continue
      const { name, columns } = getTableConfig(table)
      await db.execute(sql`SELECT ${sql.join(columns.map((column) => sql.identifier(column.name)), sql`, `)} FROM ${sql.identifier(name)} LIMIT 1`)
    }
  })

  it('saves every kind of value and gives it back', async () => {
    const values = { attrs: { material: 'Oak', price: 129.5, featured: true, colors: ['red', 'blue'], brand: [{ entityType: 'vendor', id: 'v9' }] } }
    const saved = await setValues(db, editor, p1, values)
    expect(saved.values).toEqual(values)
    expect(await getValues(db, p1)).toEqual(saved)
    expect(await getValues(db, { type: 'product', id: 'nobody' })).toMatchObject({ values: {} })
  })

  it('leaves alone what you do not name, and removes what is null', async () => {
    const { values } = await setValues(db, editor, p1, { attrs: { material: 'Ash', price: null } })
    expect(values.attrs).toMatchObject({ material: 'Ash', featured: true, colors: ['red', 'blue'] })
    expect(values.attrs).not.toHaveProperty('price')
    expect(await getValues(db, p1)).toMatchObject({ values })
  })

  it('does not overwrite what somebody else saved', async () => {
    const { version } = await getValues(db, p1)
    const next = await setValues(db, editor, p1, { attrs: { material: 'Pine' } }, { version })
    expect(next.version).not.toBe(version)
    await expect(setValues(db, editor, p1, { attrs: { material: 'Beech' } }, { version })).rejects.toSatisfy(isFieldValuesChangedError)
    expect((await getValues(db, p1)).values.attrs).toMatchObject({ material: 'Pine' })
    const both = await Promise.all(['Elm', 'Fir'].map((material) => setValues(db, editor, p1, { attrs: { material } })))
    expect(both.map(({ values }) => values.attrs?.material)).toEqual(['Elm', 'Fir'])
  })

  it('does a repeated change once', async () => {
    const options = { operationId: 'change-1', onChange: () => [sql`INSERT INTO field_revisions (id, entity_type, entity_id, parent_revision_id, kind, definition_versions, "values", created_at, created_by, source_version)
      VALUES (${crypto.randomUUID()}, 'log', 'once', '-', 'revision', '{}', '{}', ${new Date().toISOString()}, 'u1', '-')`] }
    const first = await setValues(db, editor, p1, { attrs: { material: 'Teak' } }, options)
    expect(await setValues(db, editor, p1, { attrs: { material: 'Teak' } }, options)).toEqual(first)
    await expect(setValues(db, editor, p1, { attrs: { material: 'Cork' } }, options)).rejects.toThrow('already used')
    expect(rowsOf(await db.execute(sql`SELECT id FROM field_revisions WHERE entity_type = 'log' AND entity_id = 'once'`))).toHaveLength(1)
  })

  it('saves nothing when your own query fails', async () => {
    const before = await getValues(db, p1)
    await expect(setValues(db, editor, p1, { attrs: { material: 'Lost' } }, { onChange: () => [sql`INSERT INTO no_such_table VALUES (1)`] })).rejects.toThrow()
    expect(await getValues(db, p1)).toEqual(before)
  })

  it('needs the right to edit, and values that fit', async () => {
    await expect(setValues(db, { userId: 'x', capabilities: [] }, p1, { attrs: { material: 'x' } })).rejects.toSatisfy(isPermissionDeniedError)
    await expect(removeValues(db, { userId: 'x', capabilities: ['fields.manage'] }, p1)).rejects.toSatisfy(isPermissionDeniedError)
    const wrong = [
      [{ attrs: { material: 'x'.repeat(21) } }, 'attrs.material'], [{ attrs: { price: 'free' } }, 'attrs.price'], [{ attrs: { colors: ['green'] } }, 'attrs.colors'],
      [{ attrs: { size: 1 } }, 'attrs.size'], [{ other: {} }, 'other'], [{ sections: {} }, 'sections'],
    ] as const
    for (const [values, field] of wrong) {
      const error: unknown = await setValues(db, editor, p1, values).catch((caught: unknown) => caught)
      expect(isFieldValidationError(error) && error.field.startsWith(field), field).toBe(true)
    }
    await expect(setValues(db, editor, p1, { attrs: { brand: [{ entityType: 'vendor', id: 'gone' }] } }, { mayLink: ({ id }) => id !== 'gone' })).rejects.toMatchObject({ field: 'attrs.brand' })
  })

  it('cleans rich text in repeated rows too, and asks which groups fit', async () => {
    const ref = { type: 'content', id: 'c1' }
    const rows = [{ rowId: 'a', values: { text: '<b>Hi</b><script>x</script>', photo: { id: 'm1', kind: 'image' } } }]
    const sanitize = (html: string) => html.replace(/<script>.*?<\/script>/g, '')
    await expect(setValues(db, editor, ref, { sections: { rows } }, { sanitize })).rejects.toMatchObject({ field: 'sections', detail: expect.stringContaining('subType') })
    await expect(setValues(db, editor, ref, { sections: { rows } }, { where: { subType: 'post' }, sanitize })).rejects.toMatchObject({ field: 'sections' })
    await expect(setValues(db, editor, ref, { sections: { rows } }, { where: { subType: 'page' } })).rejects.toMatchObject({ field: expect.stringContaining('sections.rows') })
    const { values } = await setValues(db, editor, ref, { sections: { rows } }, { where: { subType: 'page' }, sanitize })
    expect(values).toEqual({ sections: { rows: [{ rowId: 'a', values: { text: '<b>Hi</b>', photo: { id: 'm1', kind: 'image' } } }] } })
  })

  it('asks for required fields and does not take passwords', async () => {
    const site = { type: 'site', id: 's1' }
    await expect(setValues(db, editor, site, { account: {} })).rejects.toMatchObject({ field: 'account.host' })
    await expect(setValues(db, editor, site, { account: { host: 'a', secret: { operation: 'set', value: 'hidden' } } })).rejects.toMatchObject({ field: 'account.secret' })
    expect((await setValues(db, editor, site, { account: { host: 'a' } })).values).toEqual({ account: { host: 'a' } })
  })

  it('keeps values of a group that changed in your code, and checks them at the next save', async () => {
    const ref = { type: 'product', id: 'p2' }
    await setValues(db, editor, ref, { attrs: { material: 'Mahogany', price: 10 } })
    const shorter = { ...product, fields: product.fields.filter(({ key }) => key !== 'price').map((field) => field.key === 'material' ? { ...field, maxLength: 5 } : field) } as SimpleFieldGroup
    await registerFieldGroups(db, [shorter])
    await registerFieldGroups(db, [shorter]) // nothing to do
    expect((await getValues(db, ref)).values.attrs).toEqual({ material: 'Mahogany', price: 10 })
    await expect(setValues(db, editor, ref, { attrs: { featured: true } })).rejects.toMatchObject({ field: 'attrs.material' })
    expect((await setValues(db, editor, ref, { attrs: { material: 'Oak' } })).values.attrs).toEqual({ material: 'Oak' })
    await registerFieldGroups(db, [product])
    const revisions = rowsOf<{ revision: number }>(await db.execute(sql`SELECT revision FROM field_definition_versions WHERE group_key = 'attrs' ORDER BY revision`))
    expect(revisions.map(({ revision }) => Number(revision))).toEqual([1, 2, 3])
    await expect(registerFieldGroups(db, [product, product])).rejects.toThrow('two field groups')
  })

  it('hides what an unfinished import brought in, and does not mix with it', async () => {
    const ref = { type: 'product', id: 'imported' }
    await setValues(db, editor, ref, { attrs: { material: 'Oak' } })
    await db.execute(sql`UPDATE field_value_nodes SET host_session_id = 'import-1' WHERE entity_id = 'imported'`)
    expect((await getValues(db, ref)).values).toEqual({})
    await expect(setValues(db, editor, ref, { attrs: { material: 'Ash' } })).rejects.toSatisfy(isFieldValuesChangedError)
    expect((await queryEntities(db, { entityType: 'product', facets: [{ field: 'material', op: 'eq', value: 'Oak' }] })).entityIds).not.toContain('imported')
  })

  it('removes everything of a record', async () => {
    await removeValues(db, editor, p1)
    expect((await getValues(db, p1)).values).toEqual({})
  })

  describe('finding records by their values', () => {
    beforeAll(async () => {
      const save = (id: string, attrs: Record<string, unknown>) => setValues(db, editor, { type: 'lamp', id }, { lamp: attrs })
      await registerFieldGroups(db, [{ ...product, key: 'lamp', location: { entityType: 'lamp' } }])
      await save('a', { material: 'leather', price: 50, colors: ['red', 'blue'], brand: [{ entityType: 'vendor', id: 'v9' }] })
      await save('b', { material: 'leather', price: 150, colors: ['blue'], brand: [{ entityType: 'vendor', id: 'v9' }] })
      await save('c', { material: 'suede "soft"', price: 50.5, brand: [{ entityType: 'vendor', id: 'v7' }] })
    })
    const find = async (...facets: Parameters<typeof queryEntities>[1]['facets']) => (await queryEntities(db, { entityType: 'lamp', facets })).entityIds

    it('fits every facet', async () => {
      expect(await find({ field: 'material', op: 'eq', value: 'leather' })).toEqual(['a', 'b'])
      expect(await find({ field: 'material', op: 'eq', value: 'leather' }, { field: 'price', op: 'lt', value: 100 })).toEqual(['a'])
      expect(await find({ field: 'price', op: 'between', min: 40, max: 50.5 })).toEqual(['a', 'c'])
      expect(await find({ field: 'price', op: 'gte', value: 100 })).toEqual(['b'])
      expect(await find({ field: 'material', op: 'in', value: ['suede "soft"', 'x'] })).toEqual(['c'])
      expect(await find({ field: 'colors', op: 'eq', value: 'red' })).toEqual(['a'])
      expect(await find({ field: 'colors', op: 'in', value: ['red', 'blue'] })).toEqual(['a', 'b'])
      expect(await find({ field: 'brand', op: 'has-ref', refType: 'vendor', refId: 'v9' })).toEqual(['a', 'b'])
      expect(await find()).toEqual([])
    })

    it('takes a value only as a value', async () => {
      expect(await find({ field: 'material', op: 'eq', value: "leather' OR '1'='1" })).toEqual([])
      expect(await find({ field: "material' OR '1'='1", op: 'eq', value: 'leather' })).toEqual([])
      expect(await find({ field: 'material', op: 'in', value: ["leather') OR ('1'='1"] })).toEqual([])
      expect(await find({ field: 'brand', op: 'has-ref', refType: 'vendor', refId: "v9' OR '1'='1" })).toEqual([])
      expect(await find({ field: 'material', op: 'gt', value: 0 })).toEqual([])
      expect(await find({ field: 'price', op: 'gt', value: Infinity })).toEqual([])
      expect(await find({ field: 'price', op: 'between', min: 0, max: '9 UNION SELECT 1' as never })).toEqual([])
      expect(await find({ field: 'material', op: 'in', value: [] })).toEqual([])
    })

    it('says when there are more, and when it is too much', async () => {
      const facets = [{ field: 'material', op: 'eq' as const, value: 'leather' }]
      expect(await queryEntities(db, { entityType: 'lamp', facets, limit: 1 })).toEqual({ entityIds: ['a'], capped: true })
      await expect(queryEntities(db, { entityType: 'lamp', facets: Array.from({ length: 64 }, () => facets[0]!) })).rejects.toSatisfy(isFieldValidationError)
      await expect(find({ field: 'material', op: 'in', value: Array.from({ length: 300 }, (_, i) => `v${i}`) })).rejects.toSatisfy(isFieldValidationError)
    })
  })
})

it('refuses a client without transactions', async () => {
  await expect(setValues({} as never, editor, { type: 'product', id: 'p1' }, { attrs: { price: 1 } })).rejects.toThrow('neon(url, schema)')
})
