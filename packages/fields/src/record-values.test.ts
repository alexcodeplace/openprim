import { sql } from 'drizzle-orm'
import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { isPermissionDeniedError, system, type Actor } from '@openprim/util/actor'
import { bothDatabases } from './d1-harness.js'
import { isFieldValidationError, isFieldValuesChangedError } from './errors.js'
import { registerFieldGroups } from './groups.js'
import { pushSchema } from './migrate.js'
import type { SimpleFieldGroup } from './model.js'
import { inTurn, rowsOf } from './one-write.js'
import { makePgHarness } from './pg-harness.js'
import { queryEntities } from './query.js'
import { recordOptions } from './record-options.js'
import { getValues, removeValues, setValues } from './record-values.js'
import { captureFieldsRevision, restoreFieldsRevision } from './revisions.js'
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

  it('saves the other fields when one that nobody filled in has changed', async () => {
    const ref = { type: 'note', id: 'n1' }
    const note = (label: string): FieldGroup => ({
      key: 'note', title: 'Note', active: true, location: [[{ parameter: 'entityType', operator: 'eq', value: 'note' }]],
      fields: [
        { key: 'title', name: 'title', label: 'Title', type: 'text', settings: {} },
        { key: 'mail', name: 'mail', label, type: 'email', settings: {} },
        { key: 'author', name: 'author', label, type: 'group', settings: { fields: [{ key: 'name', name: 'name', label: 'Name', type: 'text', required: true, settings: {} }] } },
        { key: 'links', name: 'links', label, type: 'repeater', settings: { min: 1, fields: [
          { key: 'url', name: 'url', label: 'URL', type: 'url', settings: { schemes: ['https'] } }, { key: 'text', name: 'text', label: 'Text', type: 'text', settings: {} },
        ] } },
      ],
    })
    await registerFieldGroups(db, [note('Before')])
    expect((await setValues(db, editor, ref, { note: { title: 'One' } })).values).toEqual({ note: { title: 'One' } })
    await registerFieldGroups(db, [note('After')])
    const { values } = await setValues(db, editor, ref, { note: { title: 'Two', links: [{ rowId: 'a', values: { url: 'https://example.com/' } }] } })
    expect(values).toEqual({ note: { title: 'Two', links: [{ rowId: 'a', values: { url: 'https://example.com/' } }] } })
    expect((await setValues(db, editor, ref, (await getValues(db, ref)).values)).values).toEqual(values)
  })

  it('keeps every digit of a number, and a version that still fits', async () => {
    const ref = { type: 'product', id: 'digits' }
    const saved = await setValues(db, editor, ref, { attrs: { price: 0.1 + 0.2 } })
    expect(await getValues(db, ref)).toEqual(saved)
    expect((await getValues(db, ref)).values.attrs).toEqual({ price: 0.1 + 0.2 })
  })

  it('takes a long text, and a required list that has something in it', async () => {
    const ref = { type: 'story', id: 's1' }, body = Array.from({ length: 500 }, () => crypto.randomUUID()).join('')
    await registerFieldGroups(db, [{
      key: 'story', title: 'Story', active: true, location: [[{ parameter: 'entityType', operator: 'eq', value: 'story' }]],
      fields: [
        { key: 'body', name: 'body', label: 'Body', type: 'textarea', settings: { newline: 'preserve' } },
        { key: 'parts', name: 'parts', label: 'Parts', type: 'repeater', required: true, settings: { fields: [{ key: 'text', name: 'text', label: 'Text', type: 'text', settings: {} }] } },
      ],
    }])
    await expect(setValues(db, editor, ref, { story: { body, parts: [] } })).rejects.toMatchObject({ field: 'story.parts' })
    const story = { body, parts: [{ rowId: 'a', values: { text: 'x' } }] }
    expect((await setValues(db, editor, ref, { story })).values).toEqual({ story })
    expect((await queryEntities(db, { entityType: 'story', facets: [{ field: 'body', op: 'eq', value: body }] })).entityIds).toEqual(['s1'])
  })

  it('reads a text that is longer than what can be saved', async () => {
    const ref = { type: 'story', id: 's2' }, body = 'é'.repeat(600_000), parts = [{ rowId: 'a', values: { text: 'x' } }]
    await expect(setValues(db, editor, ref, { story: { body, parts } })).rejects.toMatchObject({ field: 'story.body' })
    await setValues(db, editor, ref, { story: { body: 'Short', parts } })
    await db.execute(sql`UPDATE field_value_nodes SET value_text = ${body} WHERE entity_id = 's2' AND field_key = 'body'`)
    expect((await getValues(db, ref)).values).toEqual({ story: { body, parts } })
    const next = [{ rowId: 'a', values: { text: 'y' } }]
    expect((await setValues(db, editor, ref, { story: { body, parts: next } })).values).toEqual({ story: { body, parts: next } })
    expect((await setValues(db, editor, ref, { story: { parts } })).values).toEqual({ story: { body, parts } })
  })

  it('changes and shortens a record that is larger than what D1 takes in one go', async () => {
    const ref = { type: 'story', id: 's3' }, long = (letter: string) => letter.repeat(700_000)
    const parts = ['a', 'b', 'c'].map((rowId) => ({ rowId, values: { text: long(rowId) } }))
    const first = await setValues(db, editor, ref, { story: { body: long('x'), parts } })
    const second = await setValues(db, editor, ref, { story: { body: 'Short' } }, { version: first.version })
    expect((await getValues(db, ref)).values).toEqual({ story: { body: 'Short', parts } })
    await expect(setValues(db, editor, ref, { story: { body: 'Late' } }, { version: first.version })).rejects.toSatisfy(isFieldValuesChangedError)
    await Promise.all([setValues(db, editor, ref, { story: { body: 'Both' } }), setValues(db, editor, ref, { story: { parts: parts.slice(0, 1) } })])
    expect((await getValues(db, ref)).values).toEqual({ story: { body: 'Both', parts: parts.slice(0, 1) } })
    expect((await getValues(db, ref)).version).not.toBe(second.version)
  }, 60_000)

  it('changes a read-only field only for your own code', async () => {
    const ref = { type: 'order', id: 'o1' }
    const price = { key: 'price', name: 'price', label: 'Price', type: 'number', readOnly: true, settings: {} } as const
    await registerFieldGroups(db, [{
      key: 'sale', title: 'Sale', active: true, location: [[{ parameter: 'entityType', operator: 'eq', value: 'order' }]],
      fields: [price, { key: 'lines', name: 'lines', label: 'Lines', type: 'repeater', settings: { fields: [price, { key: 'note', name: 'note', label: 'Note', type: 'text', settings: {} }] } }],
    }])
    const sale = { price: 5, lines: [{ rowId: 'a', values: { price: 5, note: 'x' } }] }
    await expect(setValues(db, editor, ref, { sale: { price: 1 } })).rejects.toMatchObject({ field: 'sale.price' })
    await setValues(db, system, ref, { sale })
    await expect(setValues(db, editor, ref, { sale: { price: null } })).rejects.toMatchObject({ field: 'sale.price' })
    await expect(setValues(db, editor, ref, { sale: { lines: [{ rowId: 'a', values: { price: 1 } }] } })).rejects.toMatchObject({ field: 'sale.lines.0.price' })
    const next = { ...sale, lines: [{ rowId: 'a', values: { price: 5, note: 'y' } }] }
    expect((await setValues(db, editor, ref, { sale: next })).values).toEqual({ sale: next })
  })

  it('needs a cloneResolver to save a clone field, and finds the read-only fields in it', async () => {
    const ref = { type: 'bundle', id: 'c1' }, price = { key: 'price', name: 'price', label: 'Price', type: 'number', readOnly: true, settings: {} } as const
    const note = { key: 'note', name: 'note', label: 'Note', type: 'text', settings: {} } as const, cloneResolver = { resolve: () => [price, note] }
    await registerFieldGroups(db, [{
      key: 'bundle', title: 'Bundle', active: true, location: [[{ parameter: 'entityType', operator: 'eq', value: 'bundle' }]],
      fields: [{ key: 'copy', name: 'copy', label: 'Copy', type: 'clone', settings: { sourceGroupKeys: ['sale'] } }],
    }])
    await expect(setValues(db, editor, ref, { bundle: { copy: { price: 5 } } })).rejects.toMatchObject({ code: 'capability-unavailable', field: 'bundle.copy' })
    await setValues(db, system, ref, { bundle: { copy: { price: 5 } } }, { cloneResolver })
    await expect(setValues(db, editor, ref, { bundle: { copy: { price: 6 } } }, { cloneResolver })).rejects.toMatchObject({ field: 'bundle.copy.price', detail: 'is read-only' })
    const { values } = await setValues(db, editor, ref, { bundle: { copy: { price: 5, note: 'x' } } }, { cloneResolver })
    expect(values).toEqual({ bundle: { copy: { price: 5, note: 'x' } } })
  })

  it('goes back to a version with the read-only values of today', async () => {
    const ref = { type: 'order', id: 'o2' }, next = async () => ({ ref, expectedVersion: (await getValues(db, ref)).version, operationId: crypto.randomUUID(), parentRevisionId: 'p' })
    const keep = async () => (await captureFieldsRevision(db, editor, await next(), recordOptions())).id
    const back = async (revisionId: string, actor = editor) => restoreFieldsRevision(db, actor, { ...await next(), revisionId }, recordOptions())
    const line = (values: object) => ({ lines: [{ rowId: 'a', values }] }), values = async () => (await getValues(db, ref)).values
    const nothing = await keep()
    await setValues(db, editor, ref, { sale: line({ note: 'x' }) })
    const unpriced = await keep()
    await setValues(db, system, ref, { sale: { price: 5, ...line({ note: 'x', price: 5 }) } })
    const priced = await keep()

    await setValues(db, editor, ref, { sale: line({ note: 'y', price: 5 }) })
    expect(await back(priced)).toMatchObject({ kept: [] })
    expect(await values()).toEqual({ sale: { price: 5, ...line({ note: 'x', price: 5 }) } })
    await setValues(db, system, ref, { sale: { price: 7, ...line({ note: 'y', price: 8 }) } })
    const command = { ...await next(), revisionId: priced }, restored = await restoreFieldsRevision(db, editor, command, recordOptions())
    expect(restored).toMatchObject({ kept: ['sale.price', 'sale.lines.0.price'] })
    expect(await restoreFieldsRevision(db, editor, command, recordOptions())).toEqual(restored)
    expect(await values()).toEqual({ sale: { price: 7, ...line({ note: 'x', price: 8 }) } })
    expect(await back(priced, system)).toMatchObject({ kept: [] })
    expect(await values()).toEqual({ sale: { price: 5, ...line({ note: 'x', price: 5 }) } })
    await setValues(db, editor, ref, { sale: line({ note: 'z', price: 5 }) })
    expect(await back(unpriced)).toMatchObject({ kept: ['sale.price', 'sale.lines.0.price'] })
    expect(await values()).toEqual({ sale: { price: 5, ...line({ note: 'x', price: 5 }) } })
    expect(await back(nothing)).toMatchObject({ kept: ['sale.price'] })
    expect(await values()).toEqual({ sale: { price: 5 } })
    // The row is gone, and its price has no default.
    expect(await back(priced)).toMatchObject({ kept: ['sale.lines.0.price'] })
    expect(await values()).toEqual({ sale: { price: 5, ...line({ note: 'x' }) } })
    await back(nothing, system)
    expect(await values()).toEqual({})
    expect(await back(priced)).toMatchObject({ kept: ['sale.price', 'sale.lines.0.price'] })
    expect(await values()).toEqual({ sale: line({ note: 'x' }) })
  })

  it('names the values that have no place any more, and leaves out a read-only field that is required and empty', async () => {
    const ref = { type: 'crate', id: 'k1' }, next = async () => ({ ref, expectedVersion: (await getValues(db, ref)).version, operationId: crypto.randomUUID(), parentRevisionId: 'p' })
    const field = (key: string, type: 'text' | 'number', more: object = {}) => ({ key, name: key, label: key, type, settings: {}, ...more })
    const crate = (...fields: object[]) => ({ key: 'crate', title: 'Crate', active: true, location: [[{ parameter: 'entityType', operator: 'eq', value: 'crate' }]], fields }) as unknown as FieldGroup
    await registerFieldGroups(db, [crate(field('note', 'text'), field('size', 'text'), field('gone', 'text'))])
    await setValues(db, editor, ref, { crate: { note: 'Old', size: 'wide', gone: 'Away' } })
    const { id: revisionId } = await captureFieldsRevision(db, editor, await next(), recordOptions())
    await registerFieldGroups(db, [crate(field('note', 'text'), field('size', 'number'), field('seal', 'text', { readOnly: true, required: true }))])
    await expect(setValues(db, editor, ref, { crate: { note: 'New', size: 3 } })).resolves.toMatchObject({ values: { crate: { note: 'New', size: 3 } } })
    await setValues(db, system, ref, { crate: { seal: 'A1' } })

    expect(await restoreFieldsRevision(db, editor, { ...await next(), revisionId }, recordOptions())).toMatchObject({ kept: expect.arrayContaining(['crate.seal', 'crate.gone', 'crate.size']) })
    expect((await getValues(db, ref)).values).toEqual({ crate: { note: 'Old', seal: 'A1' } })
    // A new record needs it.
    await expect(setValues(db, editor, { ...ref, id: 'k2' }, { crate: { note: 'New' } })).rejects.toMatchObject({ field: 'crate.seal' })
  })

  it('can save a row that came back without a required read-only field', async () => {
    const ref = { type: 'pallet', id: 'p1' }, next = async () => ({ ref, expectedVersion: (await getValues(db, ref)).version, operationId: crypto.randomUUID(), parentRevisionId: 'p' })
    const text = (key: string, more: object = {}) => ({ key, name: key, label: key, type: 'text' as const, settings: {}, ...more })
    await registerFieldGroups(db, [{
      key: 'pallet', title: 'Pallet', active: true, location: [[{ parameter: 'entityType', operator: 'eq', value: 'pallet' }]],
      fields: [{ key: 'rows', name: 'rows', label: 'Rows', type: 'repeater', settings: { fields: [text('code', { readOnly: true, required: true }), text('note')] } }],
    }])
    const row = (rowId: string, values: object) => ({ rowId, values: { ...values } })
    await setValues(db, system, ref, { pallet: { rows: [row('a', { code: 'A1', note: 'One' })] } })
    const { id: revisionId } = await captureFieldsRevision(db, editor, await next(), recordOptions())
    await setValues(db, system, ref, { pallet: { rows: [] } })
    expect(await restoreFieldsRevision(db, editor, { ...await next(), revisionId }, recordOptions())).toMatchObject({ kept: ['pallet.rows.0.code'] })
    const rows = [row('a', { note: 'Two' })]
    expect((await setValues(db, editor, ref, { pallet: { rows } })).values).toEqual({ pallet: { rows } })
    await expect(setValues(db, editor, ref, { pallet: { rows: [...rows, row('b', { note: 'New' })] } })).rejects.toMatchObject({ field: 'pallet.rows.1.code', detail: 'is required' })
  })

  it('takes nothing as the value of a required read-only field in a row, when it is said', async () => {
    const owner = { key: 'owner', name: 'owner', label: 'Owner', type: 'entity', readOnly: true, required: true, settings: { entityTypes: ['person'], return: 'ref' } } as const
    await registerFieldGroups(db, [{
      key: 'dock', title: 'Dock', active: true, location: [[{ parameter: 'entityType', operator: 'eq', value: 'dock' }]],
      fields: [{ key: 'rows', name: 'rows', label: 'Rows', type: 'repeater', settings: { fields: [owner] } }],
    }])
    const save = (values: object) => setValues(db, system, { type: 'dock', id: 'd1' }, { dock: { rows: [{ rowId: 'a', values }] } })
    await expect(save({})).rejects.toMatchObject({ field: 'dock.rows.0.owner', detail: 'is required' })
    expect((await save({ owner: null })).values.dock).toMatchObject({ rows: [{ rowId: 'a' }] })
  })

  it('goes back to a version from before a read-only field was there, and keeps that field', async () => {
    const ref = { type: 'shelf', id: 'b1' }, next = async () => ({ ref, expectedVersion: (await getValues(db, ref)).version, operationId: crypto.randomUUID(), parentRevisionId: 'p' })
    const text = (key: string, more: object = {}) => ({ key, name: key, label: key, type: 'text' as const, settings: {}, ...more })
    const shelf = (...fields: FieldGroup['fields']): FieldGroup =>
      ({ key: 'shelf', title: 'Shelf', active: true, location: [[{ parameter: 'entityType', operator: 'eq', value: 'shelf' }]], fields })
    await registerFieldGroups(db, [shelf(text('note'))])
    await setValues(db, editor, ref, { shelf: { note: 'Old' } })
    const { id: revisionId } = await captureFieldsRevision(db, editor, await next(), recordOptions())
    await registerFieldGroups(db, [shelf(text('note'), text('place', { readOnly: true }))])
    await setValues(db, system, ref, { shelf: { note: 'New', place: 'A1' } })

    expect(await restoreFieldsRevision(db, editor, { ...await next(), revisionId }, recordOptions())).toMatchObject({ kept: ['shelf.place'] })
    expect((await getValues(db, ref)).values).toEqual({ shelf: { note: 'Old', place: 'A1' } })
    expect(await restoreFieldsRevision(db, system, { ...await next(), revisionId }, recordOptions())).toMatchObject({ kept: [] })
    expect((await getValues(db, ref)).values).toEqual({ shelf: { note: 'Old' } })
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

describe('several people on PostgreSQL', () => {
  let pg: Awaited<ReturnType<typeof makePgHarness>>
  beforeAll(async () => {
    pg = await makePgHarness(4)
    await pushSchema(pg.db)
    await registerFieldGroups(pg.db, [product])
  }, 60_000)
  afterAll(() => pg.teardown())
  const save = (id: string, price: number) => setValues(pg.db, editor, { type: 'product', id }, { attrs: { price } })

  it('says that something else is running, instead of waiting for an import until it is ready', async () => {
    let finish!: () => void, begin!: () => void
    const finished = new Promise<void>((resolve) => { finish = resolve }), begun = new Promise<void>((resolve) => { begin = resolve })
    const importing = pg.db.transaction(async (tx) => {
      await inTurn(tx, 'definitions')
      begin()
      await finished
    })
    await begun
    const impatient = pg.db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL lock_timeout = '200ms'`)
      await setValues(tx, editor, { type: 'product', id: 'p1' }, { attrs: { price: 1 } })
    })
    await expect(impatient).rejects.toMatchObject({ code: 'busy', publicError: { code: 'FIELDS_BUSY', status: 503 } })
    const patient = save('p1', 2)
    finish()
    await importing
    expect((await patient).values).toEqual({ attrs: { price: 2 } })
  }, 30_000)

  it('leaves the lock_timeout of the app as it was', async () => {
    for (const waits of ['0', '3s']) {
      const after = await pg.db.transaction(async (tx) => {
        await tx.execute(sql`SELECT set_config('lock_timeout', ${waits}, true)`)
        await setValues(tx, editor, { type: 'product', id: 'p2' }, { attrs: { price: 1 } })
        return rowsOf<{ waits: string }>(await tx.execute(sql`SELECT current_setting('lock_timeout') AS waits`))
      })
      expect(after).toEqual([{ waits }])
    }
  }, 30_000)

  it('lets saves and changes of definitions go on next to each other', async () => {
    const definitions = () => pg.db.transaction((tx) => inTurn(tx, 'definitions'))
    const both = (price: number) => pg.db.transaction(async (tx) => {
      for (const id of ['p1', 'p2']) await setValues(tx, editor, { type: 'product', id }, { attrs: { price } })
    })
    await Promise.all([both(1), definitions(), save('p1', 3), both(2), save('p2', 3), definitions(), both(4)])
    expect((await save('p1', 5)).values).toEqual({ attrs: { price: 5 } })
  }, 30_000)
})

it('refuses a client without transactions', async () => {
  await expect(setValues({} as never, editor, { type: 'product', id: 'p1' }, { attrs: { price: 1 } })).rejects.toThrow('neon(url, schema)')
})
